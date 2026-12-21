'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const {createZipExport, CHUNK} = require('../desktop/zip-export.cjs');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jG1sAAAAASUVORK5CYII=','base64');

async function invoke(method, ...args) {
  try { return {ok:true,value:await method(...args)}; }
  catch (e) { return {ok:false,message:e.message}; }
}
async function fixture(target, count, options={}) {
  const html = await fs.readFile(path.join(__dirname,'..','video-frame-picker.html'),'utf8');
  const source = html.slice(html.indexOf('const table=new Uint32Array(256);'),html.indexOf('const editor=$("annotator")'));
  assert.ok(source.includes('async function exportAll'));
  const native = createZipExport({choose: async () => target});
  const blobs = Array.from({length:count},(_,i)=> ({
    // Larger distinct fixtures force more than one IPC write without relying on compression.
    blob:new Blob([png, options.large ? Buffer.alloc(60000,i) : Buffer.alloc(0)]),
    boxes:options.annotated&&i===0?[{}]:[], sourcePath:'合成.mov', stem:'合成'
  }));
  let hint='',writes=0,error=false;
  const ctx = {
    Blob, TextEncoder, rows:blobs, exporting:false, el:{download:{disabled:false},prefix:{value:''}},
    filenames:()=>blobs.map((_,i)=>'截图_'+i+'.png'),labelme:(_row,n)=>({imagePath:n,shapes:[{label:'test'}]}),
    normalizeZipName:n=>n+'_frames.zip',waitPaint:async()=>{},ui:()=>{},
    doDownload:()=>assert.fail('desktop must not use browser anchor'),
    desktop:{
      startZipExport:(...a)=>invoke(native.start,...a),
      appendZipExport:(...a)=>{writes++;return invoke(native.append,...a);},
      finishZipExport:(...a)=> options.fail ? {ok:false,message:'模拟落盘失败'} : invoke(native.finish,...a),
      abortZipExport:(...a)=>invoke(native.abort,...a)
    },
    message:(text,failed=false)=>{hint=text;error=failed;}
  };
  await vm.runInNewContext(source+'\nexportAll();',ctx);
  return {hint,writes,error};
}
function readZip(bytes) {
  const end = bytes.length - 22;
  assert.equal(bytes.readUInt32LE(end),0x06054b50);
  let offset=bytes.readUInt32LE(end+16);
  const entries=new Map();
  for(let i=0;i<bytes.readUInt16LE(end+10);i++){
    assert.equal(bytes.readUInt32LE(offset),0x02014b50);
    const keyLength=bytes.readUInt16LE(offset+28), length=bytes.readUInt32LE(offset+24);
    const local=bytes.readUInt32LE(offset+42);
    assert.equal(bytes.readUInt32LE(local),0x04034b50);
    const name=bytes.subarray(offset+46,offset+46+keyLength).toString('utf8');
    assert.equal(bytes.subarray(local+30,local+30+keyLength).toString('utf8'),name);
    assert.equal(bytes.readUInt16LE(offset+10),0); // stored
    assert.ok(!entries.has(name));
    entries.set(name,bytes.subarray(local+30+keyLength,local+30+keyLength+length));
    offset+=46+keyLength;
  }
  assert.equal(offset,end);
  return entries;
}
test('desktop ZIP actually saves 120 unannotated Unicode entries over multiple chunks', async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'vfp-zip-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const output=path.join(dir,'多帧 导出.zip');
  const r=await fixture(output,120,{large:true});
  assert.equal(r.hint,'已保存 ZIP：多帧 导出.zip');
  assert.ok(r.writes>1);
  const raw=await fs.readFile(output);
  assert.ok(raw.length>CHUNK);
  const entries=readZip(raw);
  assert.equal(entries.size,120);
  for(let i=0;i<120;i++){
    const data=entries.get('截图_'+i+'.png');
    assert.ok(data);
    assert.deepEqual(data.subarray(0,png.length),png);
    assert.equal(data.at(-1),i);
  }
  assert.deepEqual(await fs.readdir(dir),['多帧 导出.zip']);
});
test('ZIP keeps JSON only for a marked frame, and cancel/error do not claim success or replace a file', async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'vfp-zip-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const output=path.join(dir,'result.zip');
  const r=await fixture(output,2,{annotated:true});
  assert.ok(r.hint.startsWith('已保存 ZIP'));
  const previous=await fs.readFile(output);
  const entries=readZip(previous);
  assert.deepEqual([...entries.keys()],['截图_0.png','截图_0.json','截图_1.png']);
  assert.equal(JSON.parse(entries.get('截图_0.json')).imagePath,'截图_0.png');
  assert.equal((await fixture(null,4)).hint,'已取消保存 ZIP。');
  const fail=await fixture(output,4,{fail:true});
  assert.equal(fail.error,true);
  assert.match(fail.hint,/未能保存 ZIP/);
  assert.deepEqual(await fs.readFile(output),previous);
  assert.deepEqual(await fs.readdir(dir),['result.zip']);
});
