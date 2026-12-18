'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {randomBytes} = require('node:crypto');
const {isDeepStrictEqual} = require('node:util');
const {DatabaseSync} = require('node:sqlite');

const PROJECT_DIR = 'video-frame-picker-project', PROJECT_FILE = 'project.sqlite3';
const APP_ID = 0x56465031, MAX = Number.MAX_SAFE_INTEGER;
const STATE = 10*1024*1024, IMAGE = 100*1024*1024, TOTAL = 256*1024*1024, MAX_DB = 650n*1024n*1024n;
const SCHEMA = Object.freeze({
  project_state: 'CREATE TABLE project_state (singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL, commit_id TEXT NOT NULL, document TEXT NOT NULL) STRICT',
  project_png: 'CREATE TABLE project_png (id TEXT PRIMARY KEY, width INTEGER NOT NULL, height INTEGER NOT NULL, body BLOB NOT NULL) STRICT',
});
const MEDIA = new Map([
  ['mp4','video/mp4'], ['m4v','video/mp4'], ['mov','video/quicktime'], ['webm','video/webm'],
  ['mkv','video/x-matroska'], ['avi','video/x-msvideo'], ['mpg','video/mpeg'], ['mpeg','video/mpeg'],
  ['ogv','video/ogg'], ['ogg','video/ogg'], ['3gp','video/3gpp'], ['wmv','video/x-ms-wmv'],
  ['flv','video/x-flv'], ['mts','video/mp2t'], ['m2ts','video/mp2t'], ['ts','video/mp2t'], ['vob','video/mpeg'],
]);
const WIN = process.platform==='win32';
const eqPath=(a,b)=>WIN?a.toLowerCase()===b.toLowerCase():a===b;
const stat=p=>fs.lstatSync(p,{bigint:true}), real=p=>fs.realpathSync.native(p);
const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino;
const matchMedia=(a,b)=>same(a,b)&&a.size===b.size&&a.mtimeNs===b.mtimeNs;
const id=x=>typeof x==='string'&&x.length===32&&/^[a-f0-9]{32}$/.test(x);
const int=(x,a,b)=>Number.isSafeInteger(x)&&x>=a&&x<=b;
const num=(x,a,b)=>Number.isFinite(x)&&x>=a&&x<=b;
const text=(x,max)=>typeof x==='string'&&x.length<=max*2&&Array.from(x).length<=max;
const exact=(x,...keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const part=x=>x&&x!=='.'&&x!=='..'&&!/[\\/:\x00-\x1f]/.test(x);
const diskPart=x=>part(x)&&(!WIN||(!/[ .]$/.test(x)&&!/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(x)));

class WorkspaceError extends Error {
  constructor(message,code=422){super(message);this.code=code;}
}
const refused=()=>new WorkspaceError('文件或目录已变更、不可访问或包含链接。请重新打开素材目录。',404);
const fail=m=>new WorkspaceError(m);
const failure=()=>new WorkspaceError('项目无法打开或写入；已保留原文件。可手动导出本次工作。',503);
const conflict=()=>new WorkspaceError('另一个页面已保存更新。本页未覆盖项目。',409);
function checked(fn,fallback=refused){try{return fn();}catch(e){throw e instanceof WorkspaceError?e:fallback();}}
function source(s){
  return exact(s,'p','z','m','h')&&text(s.p,2400)&&s.p.split('/').every(part)
    &&int(s.z,1,MAX)&&int(s.m,-MAX,MAX)&&typeof s.h==='string'
    &&/^(?:[a-f0-9]{64}|[0-9]{1,10})$/.test(s.h)&&!s.h.includes('\n');
}
function validate(d){
  const bad=()=>{throw fail('项目格式不受支持或内容不完整，未修改原项目。');};
  const keys=['version','prefix','newLabel','active','frames'];
  if(d&&Object.hasOwn(d,'annotationPresets'))keys.push('annotationPresets');
  if(!exact(d,...keys)||d.version!==1||!text(d.prefix,80)
    ||!text(d.newLabel,80)||!Array.isArray(d.frames)||d.frames.length>240)bad();
  if(Object.hasOwn(d,'annotationPresets')){
    const presets=d.annotationPresets;
    if(!Array.isArray(presets)||presets.length>40
      ||presets.some(tag=>!text(tag,80)||!tag||tag!==tag.trim()||/[\r\n]/.test(tag))
      ||new Set(presets).size!==presets.length)bad();
  }
  const a=d.active;
  if(a!==null&&(!exact(a,'src','time')||!source(a.src)||!num(a.time,0,1e10)))bad();
  const seen=new Set();
  for(const f of d.frames){
    if(!exact(f,'id','src','t','exact','w','h','label','kind','boxes')||!id(f.id)||seen.has(f.id)
      ||!source(f.src)||!num(f.t,0,1e10)||typeof f.exact!=='boolean'||!int(f.w,1,16384)
      ||!int(f.h,1,16384)||f.w*f.h>24_000_000||!text(f.label,80)
      ||(f.kind!=='manual'&&f.kind!=='batch')||!Array.isArray(f.boxes)||f.boxes.length>100)bad();
    seen.add(f.id);
    for(const b of f.boxes){
      if(!exact(b,'x1','y1','x2','y2','label')||!num(b.x1,0,f.w)||!num(b.x2,b.x1,f.w)
        ||!num(b.y1,0,f.h)||!num(b.y2,b.y1,f.h)||!text(b.label,80)||!b.label)bad();
    }
  }
  return d;
}
function png(data){
  if(!(data instanceof Uint8Array)||data.byteLength<45||data.byteLength>IMAGE)
    throw fail('截图不是可保存的 PNG。');
  const b=Buffer.from(data.buffer,data.byteOffset,data.byteLength);
  if(b.subarray(0,16).toString('hex')!=='89504e470d0a1a0a0000000d49484452'||
    b.subarray(-12).toString('hex')!=='0000000049454e44ae426082')throw fail('截图不是可保存的 PNG。');
  const w=b.readUInt32BE(16),h=b.readUInt32BE(20);
  if(!int(w,1,16384)||!int(h,1,16384)||w*h>24_000_000)throw fail('截图超过允许的像素范围。');
  return [w,h,b];
}
function blank(){return {version:1,prefix:'',newLabel:'object',active:null,frames:[]};}
function images(db,d){
  const sql=db.prepare('SELECT width,height,length(body) bytes FROM project_png WHERE id=?');
  let size=0;
  for(const f of d.frames){
    const p=sql.get(f.id);
    if(!p||p.width!==f.w||p.height!==f.h||!int(p.bytes,45,IMAGE))throw fail('项目截图不完整；未替换原进度。');
    size+=p.bytes;
  }
  if(size>TOTAL)throw fail('已超过项目截图总大小上限。');
}
function read(db,check=false){
  if(db.prepare('PRAGMA application_id').get().application_id!==APP_ID||
    db.prepare('PRAGMA user_version').get().user_version!==1)
    throw fail('发现同名文件夹，但不是支持的项目版本；不会覆盖。');
  const rows=db.prepare('SELECT name,type,tbl_name,sql FROM sqlite_schema LIMIT 4').all();
  if(rows.length!==3||!rows.every(o=>o.name==='sqlite_autoindex_project_png_1'?
    o.type==='index'&&o.tbl_name==='project_png'&&o.sql===null:
    o.type==='table'&&o.name===o.tbl_name&&Object.hasOwn(SCHEMA,o.name)&&SCHEMA[o.name]===o.sql))
    throw fail('项目结构异常；不会覆盖。');
  const row=db.prepare('SELECT revision,commit_id,document FROM project_state WHERE singleton=1 AND length(CAST(document AS BLOB))<=?').get(STATE);
  if(!row||!int(row.revision,0,MAX-1)||(row.revision===0?row.commit_id!=='':!id(row.commit_id)))
    throw fail('项目版本记录损坏；不会覆盖。');
  const state=validate(JSON.parse(row.document));
  if(check)images(db,state);
  return {revision:row.revision,key:row.commit_id,state};
}
function createProject(root,checkDir,guard){
  const folder=path.join(root,PROJECT_DIR),file=path.join(folder,PROJECT_FILE);
  let disabled='',readonly=false,folderTag,fileTag;
  function checkPaths(){
    checkDir(folder);
    if(!same(stat(folder),folderTag))throw fail('项目目录已变更；为保护原文件已停写。');
    for(const suffix of ['','-journal','-wal','-shm']){
      const f=file+suffix;
      let s;
      try{s=stat(f);}catch(e){
        if(e.code!=='ENOENT')throw e;
        if(!suffix)throw fail('发现同名项目文件夹，但找不到可识别的项目；不会覆盖。');
        continue;
      }
      guard(f,'file');
      if(!s.isFile()||s.nlink!==1n||!eqPath(real(f),f))throw fail('项目含链接或非普通文件，未修改原文件。');
      if(suffix==='-wal'||suffix==='-shm')throw fail('项目日志格式不受支持，未修改原文件。');
      if(s.size>MAX_DB)throw fail('项目文件超过读取上限，未修改原文件。');
      if(!suffix&&fileTag&&!same(fileTag,s))throw fail('项目文件已被替换；为保护原文件已停写。');
    }
  }
  function open(write,fn){
    if(disabled)throw fail(disabled);
    if(write&&readonly)throw fail('项目目录为只读。本次修改请先导出，原项目未被覆盖。');
    return checked(()=>{
      checkPaths();
      const uri=pathToFileURL(file).href+(readonly?'?mode=ro':'?mode=rw');
      const db=new DatabaseSync(uri,{readOnly:readonly,allowExtension:false,timeout:3000});
      try{
        db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000');
        if(db.prepare('PRAGMA journal_mode').get().journal_mode!=='delete')throw fail('项目日志格式不受支持，未修改原文件。');
        db.exec(write?'BEGIN IMMEDIATE':'BEGIN');
        const value=fn(db);
        db.exec('COMMIT');
        return value;
      }finally{db.close();}
    },failure);
  }
  try{
    if(path.basename(root).toLowerCase()===PROJECT_DIR)throw fail('请打开素材目录，不要直接选项目子文件夹。');
    checkDir(root);
    let created;
    try{fs.mkdirSync(folder,{mode:0o700});created=true;}catch(e){if(e.code!=='EEXIST')throw e;created=false;}
    checkDir(folder);folderTag=stat(folder);
    if(created)fs.closeSync(fs.openSync(file,'wx',0o600));
    checkPaths();fileTag=stat(file);
    if(!created){
      // Check the V0.15 SQLite header before SQLite can recover a foreign hot journal.
      const handle=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));
      try{
        const opened=fs.fstatSync(handle,{bigint:true}), header=Buffer.alloc(100);
        if(!opened.isFile()||!same(opened,fileTag)||fs.readSync(handle,header,0,100,0)!==100||
          header.subarray(0,16).toString('hex')!=='53514c69746520666f726d6174203300'||
          header.readUInt32BE(60)!==1||header.readUInt32BE(68)!==APP_ID)
          throw fail('发现同名文件夹，但不是支持的项目版本；不会覆盖。');
      }finally{fs.closeSync(handle);}
      try{fs.accessSync(file,fs.constants.W_OK);fs.accessSync(folder,fs.constants.W_OK);}catch{readonly=true;}
    }
    open(created,db=>{
      if(created){
        db.exec('PRAGMA application_id='+APP_ID+'; PRAGMA user_version=1;');
        for(const sql of Object.values(SCHEMA))db.exec(sql);
        db.prepare('INSERT INTO project_state VALUES (1,0,?,?)').run('',JSON.stringify(blank()));
      }
      read(db,true);
    });
  }catch(e){disabled=e instanceof WorkspaceError?e.message:failure().message;}
  return Object.freeze({
    get disabled(){return disabled;},
    load(){try{return open(false,db=>{const {revision,state}=read(db,true);return {available:true,readonly,revision,state};});}
      catch(e){return {available:false,message:e.message};}},
    frame(i){
      if(!id(i))throw refused();
      return open(false,db=>{
        const f=read(db).state.frames.find(x=>x.id===i);
        if(!f)return null;
        const p=db.prepare('SELECT body FROM project_png WHERE id=? AND length(body) BETWEEN 45 AND ?').get(i,IMAGE);
        if(!p)throw fail('项目截图损坏；未覆盖原项目。');
        const [w,h,b]=png(p.body);
        if(w!==f.w||h!==f.h)throw fail('项目截图损坏；未覆盖原项目。');
        return b;
      });
    },
    put(i,revision,bytes){
      if(!id(i)||!int(revision,0,MAX-1))throw fail('保存请求格式不正确。');
      const [w,h,data]=png(bytes);
      return open(true,db=>{
        if(read(db,true).revision!==revision)throw conflict();
        const found=db.prepare('SELECT length(body) bytes FROM project_png WHERE id=?').get(i);
        if(found){
          if(found.bytes!==data.length||db.prepare('SELECT body=? matches FROM project_png WHERE id=?').get(data,i).matches!==1)
            throw fail('截图标识已存在但内容不同；不会覆盖。');
        }else{
          const usage=db.prepare('SELECT count(*) count,coalesce(sum(length(body)),0) bytes FROM project_png').get();
          if(usage.count>=480||usage.bytes+data.length>TOTAL*2)
            throw fail('项目临时截图达到上限。请导出未保存的工作，再重新打开。');
          db.prepare('INSERT INTO project_png VALUES (?,?,?,?)').run(i,w,h,data);
        }
      });
    },
    commit(env){
      if(!exact(env,'revision','commitId','state')||!int(env.revision,0,MAX-1)||!id(env.commitId))
        throw fail('保存请求格式不正确。');
      const next=validate(env.state),raw=JSON.stringify(next);
      if(Buffer.byteLength(raw)>STATE)throw fail('项目标注数据超过上限。');
      return open(true,db=>{
        const old=read(db,true);
        if(old.revision===env.revision+1&&old.key===env.commitId){
          if(!isDeepStrictEqual(old.state,next))throw fail('保存请求与已确认的版本不同。');
          return old.revision;
        }
        if(old.revision!==env.revision)throw conflict();
        if(old.revision>=MAX-1)throw fail('项目版本已达上限。');
        images(db,next);
        db.prepare('UPDATE project_state SET revision=?,commit_id=?,document=? WHERE singleton=1').run(old.revision+1,env.commitId,raw);
        if(next.frames.length){
          const ids=next.frames.map(x=>x.id);
          db.prepare('DELETE FROM project_png WHERE id NOT IN ('+ids.map(()=>'?').join(',')+')').run(...ids);
        }else db.exec('DELETE FROM project_png');
        return old.revision+1;
      });
    },
  });
}
function openWorkspace(root,{verifyNativePath}={}){
  return checked(()=>{
    if(typeof root!=='string'||!root||!path.isAbsolute(root)||
      (WIN&&!/^[a-z]:[\\/]/i.test(root))||root.split(WIN?/[\\/]/:/\//).includes('..'))throw refused();
    const pick=path.resolve(root),volume=path.parse(pick).root;
    if(eqPath(volume,pick))throw new WorkspaceError('请选择本机磁盘中的素材子目录。',400);
    const guard=(f,kind)=>{if(verifyNativePath&&verifyNativePath(f,kind)!==true)throw refused();};
    let canonical,rootStat;
    function checkDir(dir){
      const relative=path.relative(canonical||pick,dir),segments=relative?relative.split(path.sep):[];
      if(path.isAbsolute(relative)||!segments.every(diskPart))throw refused();
      const chain=path.relative(volume,dir).split(path.sep);
      if(!chain.every(diskPart))throw refused();
      let current=volume;
      guard(current,'directory');
      if(!stat(current).isDirectory())throw refused();
      for(const item of chain){
        current=path.join(current,item);guard(current,'directory');
        const s=stat(current);
        if(!s.isDirectory()||(rootStat&&eqPath(current,canonical)&&!same(s,rootStat)))throw refused();
      }
      if(!eqPath(real(dir),dir))throw refused();
    }
    checkDir(pick);canonical=real(pick);rootStat=stat(canonical);
    const files=new Map(), pending=[[canonical,[]]];
    let inspected=0,truncated=false;
    while(pending.length&&!truncated){
      const [dir,prefix]=pending.pop();
      try{
        checkDir(dir);
        const stream=fs.opendirSync(dir);
        try{
          let ent;
          while((ent=stream.readSync())){
            if(++inspected>100_000||files.size>=5000){truncated=true;break;}
            if(!diskPart(ent.name)||ent.name.toLowerCase()===PROJECT_DIR||ent.isSymbolicLink())continue;
            const f=path.join(dir,ent.name),rel=prefix.concat(ent.name);
            if(ent.isDirectory()){
              if(rel.length<40)pending.push([f,rel]);else {truncated=true;break;}
            }else if(ent.isFile()){
              const mime=MEDIA.get(path.extname(ent.name).slice(1).toLowerCase());
              if(!mime)continue;
              try{
                guard(f,'file');const info=stat(f);
                if(info.isFile()&&info.size>0n&&info.size<=BigInt(MAX)&&eqPath(real(f),f))
                  files.set(randomBytes(16).toString('hex'),{f,rel:rel.join('/'),mime,info});
              }catch{/* inaccessible or changed */}
            }
          }
        }finally{stream.closeSync();}
      }catch(e){if(eqPath(dir,canonical))throw e;}
    }
    function video(i){
      if(!id(i)||!files.has(i))throw refused();
      const item=files.get(i);
      checkDir(path.dirname(item.f));guard(item.f,'file');
      const s=stat(item.f);
      if(!s.isFile()||!matchMedia(item.info,s)||!eqPath(real(item.f),item.f))throw refused();
      return item;
    }
    return Object.freeze({
      manifest:()=>({folder:path.basename(canonical),truncated,files:Array.from(files,([i,m])=>({
        id:i,relative:m.rel,type:m.mime,size:Number(m.info.size),
        modified:Number(m.info.mtimeNs>=0n?m.info.mtimeNs/1_000_000n:(m.info.mtimeNs-999_999n)/1_000_000n),
      }))}),
      project:createProject(canonical,checkDir,guard),
      resolveVideo:i=>checked(()=>video(i).f),
      async openVideo(i){
        let file;
        try{
          const m=video(i);
          file=await fs.promises.open(m.f,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));
          const s=await file.stat({bigint:true});
          if(!s.isFile()||!matchMedia(m.info,s))throw refused();
          video(i);
          return {file,size:Number(m.info.size),type:m.mime};
        }catch(e){if(file)await file.close().catch(()=>{});throw e instanceof WorkspaceError?e:refused();}
      },
    });
  });
}
module.exports=Object.freeze({openWorkspace,PROJECT_DIR,PROJECT_FILE,WorkspaceError});
