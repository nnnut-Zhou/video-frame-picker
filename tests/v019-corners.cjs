'use strict';
const { _electron: electron }=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path');
const {spawnSync}=require('node:child_process');
const electronExecutable=process.env.ELECTRON_EXECUTABLE;
if (!electronExecutable || !path.isAbsolute(electronExecutable)) throw new Error('Set ELECTRON_EXECUTABLE to the absolute path of the matching Linux Electron binary.');
const T=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'vfp-corners-')), appPath=path.resolve(process.argv[2]||'.'), out=path.join(T,'screenshots');
const source=path.join(T,'synthetic.mp4');
const root=path.join(T,'中文 视频测试'), left=path.join(root,'clip2.mp4'), right=path.join(root,'z 分组 有空格','clip10 第二个 & 测试.mp4'), zip=path.join(T,'导出.zip'), wrapper=path.join(T,'test-main.cjs');
function save(n){return path.join(out,n);}
function setup(){
 fs.mkdirSync(path.dirname(right),{recursive:true}); fs.mkdirSync(out,{recursive:true});
 const generated=spawnSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc2=size=1440x1080:rate=15','-t','8','-pix_fmt','yuv420p','-c:v','libx264','-preset','ultrafast','-threads','2',source],{encoding:'utf8'});
 assert.equal(generated.status,0,generated.error?.message||generated.stderr);
 for (const p of [left,right]) fs.copyFileSync(source,p);
 fs.writeFileSync(wrapper,
 'const e=require("electron"); e.app.requestSingleInstanceLock=()=>true;require('+JSON.stringify(path.join(appPath,'desktop/main.cjs'))+');');
}
async function open(i) {
 const app=await electron.launch({executablePath:electronExecutable,args:['--no-sandbox','--ozone-platform=headless','--disable-gpu','--user-data-dir='+path.join(T,'profile'+i),wrapper],timeout:12000});
 const page=await app.firstWindow();page.setDefaultTimeout(8000);
 const errors=[], net=[], ranges=[];
 page.on('pageerror',e=>{console.warn('renderer failure',e);errors.push(e.message);});
 page.on('request', r=>{if (/^https?:/.test(r.url()))net.push(r.url());});
 page.on('response', s=>{if(s.url().includes('/video/'))ranges.push(s.status());});
 await app.evaluate(({dialog,shell,Menu,BrowserWindow},{root,zip})=>{
  const list=global.vfpTest={pickers:[],reveals:[],menus:[],click:false,downloadURL:null};
  dialog.showOpenDialog=async(win,opts)=>{list.pickers.push({count:BrowserWindow.getAllWindows().length,props:opts.properties});return{canceled:false,filePaths:[root]};};
  dialog.showMessageBox=async()=>{console.warn("mock confirms dirty close");return{response:1};};
  shell.showItemInFolder=p=>{list.reveals.push(p);};
  const original=Menu.buildFromTemplate;
  Menu.buildFromTemplate=templates=>{
   if(templates.some(t=>t.label==='删除此标注')){
    return {popup:({callback})=>{list.menus.push(templates.map(t=>t.label)); if(list.click)templates[0].click();setTimeout(callback,80);}};
   } return original.call(Menu,templates);
  };
  BrowserWindow.getAllWindows()[0].webContents.session.on('will-download',(_e,item)=>{
   list.downloadURL=item.getURL();item.setSavePath(zip);
  });
 },{root,zip});
 const logger=()=>app.evaluate(()=>global.vfpTest);
 const select=async(useShortcut)=> {
  if(useShortcut)await page.keyboard.press('Control+o');else await page.locator('#choose').click();
  await page.waitForFunction(()=>document.querySelector('#mainVideo').readyState>=2&&!document.querySelector('#capture').disabled);
  assert.equal((await logger()).pickers[0].count,1);
  assert.deepEqual((await logger()).pickers[0].props,['openDirectory','dontAddToRecent']);
  assert.equal(await page.locator('#videoList .clip-option').count(),2);
  assert.equal(await page.locator('#mainVideo').evaluate(v=>v.currentSrc.startsWith('vfp://app/video/')),true);
  assert(ranges.includes(206));
 };
 return {app,page,select,logger,errors,net};
}
async function waitSaved(page){await page.waitForFunction(()=>document.querySelector('#projectStatus').textContent==='项目：已保存',null,{timeout:12000});}
const visible=(page,id)=>page.locator(id).waitFor({state:'visible'});
const hidden=(page,id)=>page.locator(id).waitFor({state:'hidden'});
const count=(page,q,n)=>page.waitForFunction(([q,n])=>document.querySelectorAll(q).length===n,[q,n]);
const point=(page,p)=>page.locator('#annotationCanvas').evaluate((e,p)=>{const a=new DOMPoint(...p).matrixTransform(e.getScreenCTM());return[a.x,a.y];},p);
async function draw(page,a,b,pixels=true){if(pixels){a=await point(page,a);b=await point(page,b);}await page.mouse.move(...a);await page.mouse.down();await page.mouse.move(...b,{steps:7});await page.mouse.up();}
async function clickBox(page,a){await page.mouse.click(...await point(page,a),{button:'right'});}
async function rect(page,q){return page.locator(q).boundingBox();}
async function actualVideoRect(page){return page.locator('#mainVideo').evaluate(v=>{const r=v.getBoundingClientRect(),s=Math.min(r.width/v.videoWidth,r.height/v.videoHeight),w=s*v.videoWidth,h=s*v.videoHeight;return{x:r.x+(r.width-w)/2,y:r.y+(r.height-h)/2,width:w,height:h};});}
function near(a,b,tol=3){assert(a.every((v,i)=>Math.abs(v-b[i])<=tol),JSON.stringify([a,b]));}
(async()=>{
 setup();
 {
 const x=await open(1),{app:a,page:p,select,logger,errors,net}=x;
 try{
  assert.equal(p.url(),'vfp://app/');
  await p.locator('#projectStatus').getByText('未打开项目',{exact:true}).waitFor();
  await p.screenshot({path:save('01-真实桌面窗口-初始.png')});
  await select(false);
  await p.waitForFunction(()=>document.querySelector('#fileInfo').textContent.startsWith('clip2.mp4'));
  const btn=p.getByRole('button',{name:/在文件资源管理器中定位：.*第二个/});
  await btn.evaluate(e=>e.click());
  assert.equal((await logger()).reveals.length,0);
  await btn.click();assert.deepEqual((await logger()).reveals,[right]);assert((await p.locator('#fileInfo').textContent()).startsWith('clip2.mp4'));
  await p.screenshot({path:save('02-真实桌面窗口-列表.png')});
  await p.locator('#fullscreen').click();
  await p.waitForFunction(()=>document.fullscreenElement?.id==='playerPanel');
  await visible(p,'#immersiveTimeline');
  await p.mouse.move(1,270);await visible(p,'#optionsDrawer');await btn.click();
  assert.deepEqual((await logger()).reveals,[right,right]);
  await p.locator("#playerPanel").evaluate(e=>e.focus({preventScroll:true}));
  await p.locator("#leftClose").click(); await p.mouse.move(Math.round((await p.locator("#playerPanel").boundingBox()).width*.58),260);
  await p.locator('#playerPanel').evaluate(e=>e.focus({preventScroll:true}));
  const before=await actualVideoRect(p);
  await p.keyboard.press('s');await visible(p,'#annotator.frame-cover');await hidden(p,'#immersiveTimeline');
  const after=await rect(p,'#annotationCanvas');near(Object.values(before),Object.values(after),1);
  const [canvasW,canvasH]=await p.locator('#mainVideo').evaluate(v=>[v.videoWidth,v.videoHeight]);
  const a0=[canvasW*.18,canvasH*.30],b0=[canvasW*.36,canvasH*.52],a1=[canvasW*.46,canvasH*.31],b1=[canvasW*.60,canvasH*.54];
  const middle=(x,y)=>x.map((v,i)=>(v+y[i])/2);
  await draw(p,a0,b0);await draw(p,a1,b1);await count(p,'#annotationBoxes rect',2);
  await clickBox(p,middle(a0,b0));
  assert.deepEqual((await logger()).menus,[['删除此标注']]);
  await p.waitForTimeout(150);
  await count(p,'#annotationBoxes rect',2);
  await a.evaluate(()=>{global.vfpTest.click=true;});
  await clickBox(p,middle(a0,b0));await count(p,'#annotationBoxes rect',1);
  async function boxCoords(){return p.locator('#annotationBoxes rect').evaluate(e=>['x','y','width','height'].map(k=>Number(e.getAttribute(k))));}
  near(await boxCoords(),[...a1,b1[0]-a1[0],b1[1]-a1[1]]);
  await p.locator('#annZoomIn').click();await p.locator('#annZoomIn').click();
  const grab=await point(p,middle(a1,b1));
  await p.locator('#annotationCanvas').focus();await p.keyboard.down('Alt');await draw(p,grab,[grab[0]+18,grab[1]+16],false);await p.keyboard.up('Alt');
  near(await boxCoords(),[...a1,b1[0]-a1[0],b1[1]-a1[1]]);
  await p.locator('#annFit').click();
  await p.locator('#annotationList input').count(); // ensure exact fit mode before checking targets
  await draw(p,middle(a1,b1),middle(a1,b1));
  await count(p,'.ann-corner',4);
  const grip=await p.locator('#annGrip').boundingBox();
  await draw(p,[grip.x+grip.width/2,grip.y+grip.height/2],[38,(await p.locator('#annViewport').boundingBox()).height-20],false);
  const sourceCoords=async()=>{const [x,y,w,h]=await boxCoords();return [x,y,x+w,y+h];};
  const dragCorner=async(c,dx,dy)=>{
    const at=await sourceCoords(),i=c[1]==='w'?0:2,j=c[0]==='n'?1:3;
    const [x,y]=await point(p,[at[i],at[j]]);
    assert.equal(await p.evaluate(([x,y])=>document.elementFromPoint(x,y)?.dataset.corner,[x,y]),c,JSON.stringify({c,x,y,at,hit:await p.evaluate(([x,y])=>document.elementFromPoint(x,y)?.outerHTML.slice(0,250),[x,y])}));
    await draw(p,[at[i],at[j]],[at[i]+dx,at[j]+dy]);
    const expected=at.slice();expected[i]+=dx;expected[j]+=dy;
    near(await sourceCoords(),expected);
  };
  await dragCorner('nw',-38,-25);
  await dragCorner('ne',40,18);
  await p.locator('#annZoomIn').click();
  await p.locator('#annZoomIn').click();
  await dragCorner('sw',15,34);
  await dragCorner('se',32,20);
  await p.locator('#annFit').click();
  let [x0,y0,x1,y1]=await sourceCoords();
  await draw(p,[(x0+x1)/2,(y0+y1)/2],[(x0+x1)/2+27,(y0+y1)/2+18]);
  near(await sourceCoords(),[x0+27,y0+18,x1+27,y1+18]);
  const expectedCorners=await sourceCoords();
  // Resize toward the opposite anchor; geometry stays ordered.
  [x0,y0,x1,y1]=expectedCorners;
  await draw(p,[x0,y0],[x1+36,y1+30]);
  near(await sourceCoords(),[x1-2,y1-2,x1,y1],.05);
  // Keep the original expected export layout meaningful; restore by enlarging the same box.
  await p.locator('#annZoomIn').click();
  const old=await sourceCoords();
  const inset=await point(p,[old[0]+.2,old[1]+.2]);
  await draw(p,inset,await point(p,[expectedCorners[0]+.2,expectedCorners[1]+.2]),false);
  near(await sourceCoords(),expectedCorners);
  await p.locator('#annFit').click();
  await p.screenshot({path:save('03-真实桌面窗口-全屏框选.png')});
  await p.locator('#annotationCanvas').focus();await p.keyboard.press('w');await visible(p,'#immersiveTimeline');await hidden(p,'#annotator');
  await p.keyboard.press('d');await p.waitForFunction(()=>{const v=document.querySelector('#mainVideo');return !v.seeking&&v.currentTime>.92;});
  await p.keyboard.press('a');await p.waitForFunction(()=>{const v=document.querySelector('#mainVideo');return !v.seeking&&v.currentTime<.09;});
  await p.keyboard.press('s');await visible(p,'#annotator.frame-cover');await p.keyboard.press('w');
  await count(p,'#list li',1);
  await p.keyboard.press('d');await p.waitForFunction(()=>{const v=document.querySelector('#mainVideo');return !v.seeking&&v.currentTime>.92;});
  await p.keyboard.press('s');await visible(p,'#annotator.frame-cover');await p.keyboard.press('w');await count(p,'#list li',2);
  await p.waitForFunction(()=>document.querySelectorAll('#fullMarkers .is-annotated').length===1);
  await p.locator('#playerPanel').evaluate(e=>e.focus({preventScroll:true}));
  await p.evaluate(()=>document.exitFullscreen());await p.waitForFunction(()=>!document.fullscreenElement);
  await p.locator('#prefix').fill('自定义输出');
  await p.locator('#download').click();
  await p.waitForFunction(()=>!document.querySelector('#download').disabled);
  for(let n=0;n<60&&!fs.existsSync(zip);n++)await p.waitForTimeout(80);
  assert(fs.existsSync(zip),JSON.stringify(await logger())); assert((await logger()).downloadURL.startsWith('blob:vfp://app/'));
  const z=spawnSync('python3',['-c','import sys,zipfile,json; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; names=z.namelist(); data=[json.loads(z.read(f)) for f in names if f.endswith(".json")]; assert len(names)==3 and len(data)==1 and data[0]["imagePath"] in names and data[0]["imageData"] is None; print(json.dumps(data[0]))',zip],{encoding:'utf8'});
  assert.equal(z.status,0,z.stderr);const j=JSON.parse(z.stdout);assert.equal(j.shapes[0].shape_type,'rectangle');near(j.shapes[0].points.flat(),expectedCorners); console.log("CORNER PASS all four handles, fitted and zoomed rendering, opposite anchor, min and body move, matching LabelMe", expectedCorners);
  await waitSaved(p);
  assert.equal(errors.length+net.length,0,JSON.stringify([errors,net]));
  console.log('PASS desktop UI actual Electron fullscreen, exact geometry',before,after,'A/D, S dedup, W, Alt; exact mocked modern chooser/reveal second Chinese+spaces video, clicked polygon native-menu IPC, real desktop ZIP and LabelMe coordinates, no HTTP(S) requests.');
 }finally{await a.close();}
 }
 {
  const {app:a,page:p,select,errors,net}=await open(2);
  try{
   await select(true);
   await count(p,'#list li',2);
   await p.waitForFunction(()=>document.querySelector('#prefix').value==='自定义输出'&&document.querySelectorAll('#markers .is-annotated').length===1);
   assert.equal(await p.locator('#mainVideo').evaluate(v=>v.paused&&v.currentTime>.92),true);
   await p.screenshot({path:save('04-真实桌面窗口-重启恢复.png')});
   assert.equal(errors.length+net.length,0,JSON.stringify([errors,net]));
   console.log('PASS desktop app quit/restart, control+O, same selected folder restores paused position, captured PNGs, LabelMe annotation and prefix.');
  }finally{await a.close();}
 }
 assert.equal(fs.existsSync(path.join(root,'video-frame-picker-project')),true);
 for (const p of [left,right])assert(Buffer.compare(fs.readFileSync(p),fs.readFileSync(source))===0);
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{
 if(process.env.VFP_KEEP_QA_DIR)console.log('QA files:',T);
 else fs.rmSync(T,{recursive:true,force:true});
});
