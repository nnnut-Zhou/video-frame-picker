'use strict';

const fsp = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {isUint8Array} = require('node:util').types;

const CHUNK = 4 * 1024 * 1024;
// The application caps frame bytes below this; the allowance covers LabelMe JSON.
const LIMIT = 768 * 1024 * 1024;

function createZipExport({choose}) {
  let current = null;
  let selecting = false;

  async function start(name, size) {
    if (current || selecting) throw new Error('export already in progress');
    if (typeof name !== 'string' || name.length > 180 || /[\\/:*?"<>|\x00-\x1f]/.test(name)
        || !name.toLowerCase().endsWith('.zip') || !Number.isSafeInteger(size) || size < 22 || size > LIMIT)
      throw new Error('invalid export');
    selecting = true;
    try {
      const target = await choose(name);
      if (!target) return null;
      if (!path.isAbsolute(target)) throw new Error('invalid destination');
      const token = randomUUID();
      const temp = path.join(path.dirname(target), '.vfp-export-' + token + '.part');
      const handle = await fsp.open(temp, 'wx', 0o600);
      current = { token, temp, target, handle, size, bytes: 0, busy: false, cancelled: false };
      return token;
    } finally {
      selecting = false;
    }
  }
  function selected(token) {
    const job = current;
    if (!job || job.token !== token || job.cancelled || job.busy) throw new Error('invalid export session');
    return job;
  }
  async function append(token, data) {
    const job = selected(token);
    if (!isUint8Array(data) || !data.byteLength || data.byteLength > CHUNK
        || job.bytes + data.byteLength > job.size) throw new Error('invalid export chunk');
    job.busy = true;
    try {
      let offset = 0;
      while (offset < data.byteLength) {
        const part = await job.handle.write(data, offset, data.byteLength - offset, job.bytes + offset);
        if (!part.bytesWritten) throw new Error('incomplete export write');
        offset += part.bytesWritten;
      }
      job.bytes += offset;
      return true;
    } finally {
      job.busy = false;
    }
  }
  async function finish(token) {
    const job = selected(token);
    if (job.bytes !== job.size) throw new Error('incomplete export');
    job.busy = true;
    try {
      await job.handle.sync();
      await job.handle.close();
      if (job.cancelled) throw new Error('cancelled export');
      await fsp.rename(job.temp, job.target);
      return path.basename(job.target);
    } finally {
      if (current === job) current = null;
      await job.handle.close().catch(() => {});
      await fsp.unlink(job.temp).catch(() => {});
    }
  }
  async function abort(token) {
    const job = current;
    if (!job || (token !== undefined && job.token !== token)) return;
    job.cancelled = true;
    try {
      await job.handle.close().catch(() => {});
      await fsp.unlink(job.temp).catch(() => {});
    } finally {
      if (current === job) current = null;
    }
  }

  return { start, append, finish, abort };
}

module.exports = {createZipExport, CHUNK};
