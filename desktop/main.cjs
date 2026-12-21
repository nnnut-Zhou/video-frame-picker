'use strict';

const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { randomUUID } = require('node:crypto');
const { openWorkspace } = require('./backend.cjs');
const { createZipExport } = require('./zip-export.cjs');

const SCHEME = 'vfp';
const APP_URL = 'vfp://app/';
const MEDIA = /^\/video\/([a-f0-9]{32})\/([a-f0-9]{32})$/;
const ID = /^[a-f0-9]{32}$/;
const PNG_CAP = 100 * 1024 * 1024;
const META_CAP = 10 * 1024 * 1024;

protocol.registerSchemesAsPrivileged([{
  scheme: SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
}]);
app.commandLine.appendSwitch('disable-background-networking');

let win = null, resourceSession = null, workspace = null, workspaceId = '', previousFolder = '';
let choosing = false, dirty = false, closePrompt = false, closing = false, annotationMenu = null;
const pageHeaders = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; media-src blob: 'self'; img-src blob: data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
};
const mediaHeaders = {
  'Cache-Control': 'no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
  'Accept-Ranges': 'bytes'
};
const projectReady = (sessionId) => {
  if (!workspace || !ID.test(sessionId) || sessionId !== workspaceId)
    throw Object.assign(new Error('当前目录已更换，请重新打开项目。'), { code: 409, expose: true });
  return workspace;
};
function appOrigin(u) {
  try {
    const value = new URL(u);
    return value.protocol === 'vfp:' && value.hostname === 'app' &&
      !value.port && !value.username && !value.password;
  } catch { return false; }
}
function cleanError(error) {
  const code = Number(error?.status ?? error?.code);
  if ((code === 409 || code === 422 || code === 404 || error?.expose === true) &&
      typeof error?.message === 'string' &&
      /^[\u3000-\u9fffA-Za-z0-9，。！？：；：、（） /%-]{1,200}$/.test(error.message))
    return { code: code || 422, message: error.message };
  if (code === 409) return { code: 409, message: '其他窗口已保存新版。本次未覆盖项目。' };
  if (code === 404 || error?.code === 'ENOENT') return { code: 404, message: '原视频或截图已变动或找不到。' };
  return { code: 503, message: '本次本机文件操作未完成；请重试，或先导出当前工作。' };
}
function send(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!win || event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame || event.senderFrame.url !== APP_URL)
      return { ok: false, code: 403, message: '此页面不能访问本机项目。' };
    try { return { ok: true, value: await fn(...args) }; }
    catch (error) { return { ok: false, ...cleanError(error) }; }
  });
}
function requestedRange(value, size) {
  if (value === null) return [0, size - 1, false];
  const m = /^bytes=(\d{0,16})-(\d{0,16})$/.exec(value);
  if (!m || (!m[1] && !m[2])) return null;
  if (!m[1]) {
    const n = Number(m[2]);
    return Number.isSafeInteger(n) && n > 0 ? [Math.max(0, size - n), size - 1, true] : null;
  }
  const start = Number(m[1]), requestedEnd = m[2] ? Number(m[2]) : size - 1;
  return Number.isSafeInteger(start) && Number.isSafeInteger(requestedEnd) && start < size && requestedEnd >= start
    ? [start, Math.min(size - 1, requestedEnd), true] : null;
}
function installProtocol(ses) {
  const diskHtml = fs.readFileSync(path.join(__dirname, '..', 'video-frame-picker.html'), 'utf8');
  const html = diskHtml.replace('<html lang="zh-CN">', '<html lang="zh-CN" data-desktop-app="1">')
    .replace("media-src blob:;", "media-src blob: 'self';");
  ses.protocol.handle('vfp', async request => {
    const url = new URL(request.url);
    if (!appOrigin(url) || url.search || url.hash || !['GET', 'HEAD'].includes(request.method))
      return new Response(null, { status: 404 });
    if (url.pathname === '/')
      return new Response(request.method === 'HEAD' ? null : html, { headers: pageHeaders });
    const match = MEDIA.exec(url.pathname);
    if (!match || !workspace || match[1] !== workspaceId) return new Response(null, { status: 404 });
    if (request.headers.get('origin') && !appOrigin(request.headers.get('origin')))
      return new Response(null, { status: 403 });

    let handle;
    try {
      const record = await workspace.openVideo(match[2]);
      handle = record.file;
      const size = record.size;
      const range = requestedRange(request.headers.get('range'), size);
      if (!range) {
        await handle.close();
        return new Response(null, { status: 416, headers: { ...mediaHeaders, 'Content-Range': 'bytes */'+size } });
      }
      const [start, end, partial] = range;
      const headers = { ...mediaHeaders, 'Content-Type': record.type, 'Content-Length': String(end-start+1) };
      if (partial) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
      if (request.method === 'HEAD') {
        await handle.close();
        return new Response(null, { status: partial ? 206 : 200, headers });
      }
      const stream = handle.createReadStream({ start, end, autoClose: true });
      if (request.signal.aborted) stream.destroy();
      else request.signal.addEventListener('abort', () => stream.destroy(), { once: true });
      return new Response(Readable.toWeb(stream), { status: partial ? 206 : 200, headers });
    } catch {
      if (handle) await handle.close().catch(()=>{});
      return new Response(null, { status: 404 });
    }
  });
}
const zipExport = createZipExport({ choose: async (name) => {
  const owner = win;
  const result = await dialog.showSaveDialog(owner,{
    title:'保存导出 ZIP', buttonLabel:'保存', defaultPath:name, filters:[{name:'ZIP 压缩包',extensions:['zip']}]
  });
  return result.canceled || owner!==win || owner.isDestroyed() ? null : (result.filePath||null);
}});
function installIPC() {
  send('vfp:zip-start', (name,size) => zipExport.start(name,size));
  send('vfp:zip-append', (token,chunk) => zipExport.append(token,chunk));
  send('vfp:zip-finish', token => zipExport.finish(token));
  send('vfp:zip-abort', token => zipExport.abort(token));
  send('vfp:choose', async () => {
    if (choosing) return null;
    choosing = true;
    try {
      const result = await dialog.showOpenDialog(win, {
        title: '打开素材目录',
        buttonLabel: '打开目录',
        defaultPath: previousFolder || undefined,
        properties: ['openDirectory','dontAddToRecent']
      });
      if (result.canceled || result.filePaths.length !== 1) return null;
      const selected = result.filePaths[0];
      const next = await openWorkspace(selected);
      const library = next.manifest();
      const project = next.project.load();
      workspace = next;
      workspaceId = randomUUID().replaceAll('-', '');
      previousFolder = selected;
      dirty = false;
      return { workspaceId, library, project };
    } finally { choosing = false; }
  });
  send('vfp:sample', async (sid,id,start,end) => {
    const selected = projectReady(sid);
    if (!ID.test(id) || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        start < 0 || end <= start || end-start > 65536)
      throw Object.assign(new Error('无效的视频读取范围。'), { code: 422, expose: true });
    const record = await selected.openVideo(id);
    try {
      if (end > record.size) throw Object.assign(new Error('文件已变动或读取不完整。'), { code: 422, expose: true });
      const data = Buffer.alloc(end-start);
      let done = 0;
      while (done<data.length) {
        const part = await record.file.read(data,done,data.length-done,start+done);
        if (!part.bytesRead) throw Object.assign(new Error('文件已变动或读取不完整。'), { code: 422, expose: true });
        done += part.bytesRead;
      }
      return data;
    } finally { await record.file.close(); }
  });
  send('vfp:reveal', async (sid,id) => {
    const selected = projectReady(sid);
    if (!ID.test(id)) throw new Error('invalid file id');
    const resolved = await selected.resolveVideo(id);
    if (!resolved) throw Object.assign(new Error('原视频已移动或不可读取。'), { code:404, expose:true });
    shell.showItemInFolder(resolved);
    return true;
  });
  send('vfp:project-frame', (sid,id) => {
    const selected = projectReady(sid);
    if (!ID.test(id)) throw new Error('invalid frame id');
    const body = selected.project.frame(id);
    if (!body) throw Object.assign(new Error('未找到已经保存的截图。'), { code:404, expose:true });
    return body;
  });
  send('vfp:project-put', (sid,id,revision,bytes) => {
    const selected = projectReady(sid);
    if (!ID.test(id) || !Number.isSafeInteger(revision) || revision < 0 ||
        !ArrayBuffer.isView(bytes) || bytes.byteLength <= 0 || bytes.byteLength > PNG_CAP)
      throw Object.assign(new Error('截图超出项目允许的大小。'), { code:422, expose:true });
    selected.project.put(id, revision, Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength));
    return true;
  });
  send('vfp:project-commit', (sid,envelope) => {
    const selected = projectReady(sid);
    if (Buffer.byteLength(JSON.stringify(envelope)) > META_CAP)
      throw Object.assign(new Error('项目标注数据超过上限。'), { code:422, expose:true });
    return { revision: selected.project.commit(envelope) };
  });
  send('vfp:status', (sid,value) => {
    if (sid === workspaceId && typeof value === 'boolean') dirty=value;
    return true;
  });
  send('vfp:annotation-menu', (sid) => {
    projectReady(sid);
    if (annotationMenu || !win) return null;
    return new Promise(resolve=>{
      let action=null;
      annotationMenu=Menu.buildFromTemplate([{label:'删除此标注', click:()=>{action='delete';}}]);
      annotationMenu.popup({window:win,callback:()=>{annotationMenu=null;resolve(action);}});
    });
  });
}
function newWindow() {
  const winInstance = new BrowserWindow({
    width:1280,height:920,minWidth:760,minHeight:540,show:false,
    backgroundColor:'#111821',title:'视频挑帧',
    icon:path.join(__dirname,'icon.png'),autoHideMenuBar:false,
    webPreferences:{
      session:resourceSession,preload:path.join(__dirname,'preload.cjs'),
      contextIsolation:true,nodeIntegration:false,sandbox:true,
      webSecurity:true,allowRunningInsecureContent:false,spellcheck:false,
      devTools:false
    }
  });
  win=winInstance;
  winInstance.removeMenu();
  winInstance.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  winInstance.webContents.on('will-navigate',(event,url)=>{if(url!==APP_URL)event.preventDefault();});
  winInstance.webContents.on('will-redirect',(event)=>event.preventDefault());
  winInstance.on('ready-to-show',()=>winInstance.show());
  winInstance.on('close',event=>{
    if (closing||!dirty) return;
    event.preventDefault();
    if(closePrompt)return;
    closePrompt=true;
    dialog.showMessageBox(winInstance,{
      type:'warning',title:'还有没有确认保存的改动',
      message:'当前项目还有未保存的截图、标注或播放位置。',
      detail:'返回窗口，等到「项目：已保存」后再关闭；也可以先导出 ZIP。',
      buttons:['返回','仍然关闭'],defaultId:0,cancelId:0,noLink:true
    }).then(({response})=>{
      if(response===1){closing=true;winInstance.destroy();}
    }).finally(()=>{closePrompt=false;});
  });
  winInstance.on('closed',()=>{if(win===winInstance){void zipExport.abort();win=null;dirty=false;workspace=null;workspaceId='';}});
  winInstance.loadURL(APP_URL);
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance',()=>{if(win){if(win.isMinimized())win.restore();win.focus();}});
  app.whenReady().then(()=>{
    Menu.setApplicationMenu(null);
    resourceSession=session.fromPartition('persist:vfp-desktop');
    resourceSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_details,done)=>done({cancel:true}));
    resourceSession.setPermissionRequestHandler((contents,permission,answer,details)=>
      answer(permission==='fullscreen'&&contents===win?.webContents&&appOrigin(details.requestingUrl??contents.getURL())));
    resourceSession.setPermissionCheckHandler((contents,permission,origin)=>
      permission==='fullscreen'&&contents===win?.webContents&&appOrigin(origin??contents.getURL()));
    resourceSession.on('will-download',(_event,item,contents)=>{
      if(contents!==win?.webContents||contents.getURL()!==APP_URL||!item.getURL().startsWith('blob:')){item.cancel();return;}
      item.setSaveDialogOptions({title:'保存导出文件',buttonLabel:'保存'});
    });
    installProtocol(resourceSession);
    installIPC();
    newWindow();
  });
  app.on('window-all-closed',()=>app.quit());
}
