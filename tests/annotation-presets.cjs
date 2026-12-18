'use strict';
const { _electron: electron }=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');

const appPath=path.resolve(process.argv[2]||'.');
const executablePath=process.env.ELECTRON_EXECUTABLE;
const output=process.env.VFP_PRESET_SCREENSHOT;
const T=fs.mkdtempSync(path.join(os.tmpdir(),'vfp-presets-'));
const project=path.join(T,'模拟航拍项目');
const another=path.join(T,'另一个项目');
const videoName='01 合成航拍.mp4';
const startup=path.join(T,'app.cjs');
const zip=path.join(T,'labels.zip');
const keys=['大棚','施工建设','垃圾堆放'];
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let target=project;

function setup(){
  fs.mkdirSync(project);
  fs.mkdirSync(another);
  const video=path.join(project,videoName);
  if(process.env.VFP_TEST_SYNTHETIC_VIDEO)fs.copyFileSync(process.env.VFP_TEST_SYNTHETIC_VIDEO,video);
  else execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=1280x720:rate=15','-t','8','-pix_fmt','yuv420p','-c:v','libx264','-preset','ultrafast','-threads','2',video]);
  fs.copyFileSync(video,path.join(another,videoName));
  fs.writeFileSync(startup,'const e=require("electron");e.app.requestSingleInstanceLock=()=>true;require('+JSON.stringify(path.join(appPath,'desktop/main.cjs'))+');');
}
async function launch(index){
  const app=await electron.launch({executablePath,args:['--no-sandbox','--ozone-platform=headless','--disable-gpu','--ozone-override-screen-size=1366,768','--user-data-dir='+path.join(T,'profile'+index),startup],timeout:15000});
  await app.evaluate(({dialog,BrowserWindow},{dir,zip})=>{
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[global.presetTestDir]});
    global.presetTestDir=dir;
    dialog.showMessageBox=async()=>({response:1});
    BrowserWindow.getAllWindows()[0].webContents.session.on('will-download',(_ev,item)=>item.setSavePath(zip));
  },{dir:target,zip});
  const page=await app.firstWindow();
  await page.setViewportSize({width:1366,height:768});
  page.setDefaultTimeout(9000);
  const errs=[];
  page.on('pageerror',e=>errs.push(e.message));
  return {app,page,errs};
}
async function choose(page){
  await page.locator('#choose').click();
  await page.waitForFunction(()=>document.querySelector('#mainVideo').readyState>=2&&!document.querySelector('#capture').disabled);
}
async function saved(page){
  await page.waitForFunction(()=>document.querySelector('#projectStatus').textContent==='项目：已保存',null,{timeout:15000});
}
async function mark(page,time){
  if(time!==undefined){
    await page.locator('#mainVideo').evaluate((v,t)=>new Promise(resolve=>{
      if(!v.seeking&&Math.abs(v.currentTime-t)<0.001){resolve();return;}
      v.addEventListener('seeked',resolve,{once:true});
      v.currentTime=t;
    }),time);
  }
  await page.locator('#playerPanel').evaluate(el=>el.focus({preventScroll:true}));
  await page.keyboard.press('s');
  await page.locator("#annotator.frame-cover:not([hidden])").waitFor();
  await page.waitForTimeout(120);
}
async function box(page,region){
  const coords=await page.locator('#annotationCanvas').evaluate((el,r)=>{
    const v=el.viewBox.baseVal,m=el.getScreenCTM();
    return [new DOMPoint(r[0]*v.width,r[1]*v.height).matrixTransform(m),new DOMPoint(r[2]*v.width,r[3]*v.height).matrixTransform(m)].map(p=>[p.x,p.y]);
  },region);
  const [a,b]=coords;
  await page.mouse.move(...a);await page.mouse.down();
  await page.mouse.move(...b,{steps:8});await page.mouse.up();
}
async function exitAnnotation(page){
  await page.locator('#annotationCanvas').focus();
  await page.keyboard.press('w');
  await page.locator('#annotator').waitFor({state:'hidden'});
}
async function labels(page){
  return page.locator('#annotationList input').evaluateAll(elements=>elements.map(e=>e.value));
}
async function edit(page,text){
  await page.locator('#annPresetEdit').click();
  await page.locator('#annPresetInput').fill(text);
  await page.locator('#annPresetSave').click();
}
async function enabled(page,tag){
  assert.equal(await page.locator('#annPresetList').getByRole('button',{name:tag,exact:true}).getAttribute('aria-pressed'),'true');
}
async function jsonLabels(){
  const txt=execFileSync('python',['-c','import json,sys,zipfile; f=zipfile.ZipFile(sys.argv[1]); print(json.dumps([json.loads(f.read(n)) for n in f.namelist() if n.endswith(".json")]))',zip],{encoding:'utf8'});
  const data=JSON.parse(txt);
  assert(data.every(d=>d.version==='5.7.0'&&d.shapes.every(s=>s.shape_type==='rectangle')));
  return data.flatMap(d=>d.shapes.map(s=>s.label));
}
(async()=>{
  setup();
  {
    const {app,page:p,errs}=await launch(1);
    try{
      await choose(p);
      await mark(p,0);
      assert(await p.locator('#newLabel').isVisible(),'legacy manual label must remain when presets are empty');
      await p.locator('#newLabel').fill('自定义');
      await box(p,[.12,.26,.23,.39]);
      assert.deepEqual(await labels(p),['自定义']);
      await exitAnnotation(p);await saved(p);
      await p.locator('#fullscreen').click();
      await p.waitForFunction(()=>!!document.fullscreenElement);
      await mark(p,1.2);
      await edit(p,'  大棚  \n施工建设\n\n垃圾堆放\n大棚');
      assert.deepEqual(await p.locator('#annPresetList button').allTextContents(),keys);
      assert(!await p.locator('#newLabel').isVisible());
      await enabled(p,keys[0]);
      await box(p,[.13,.28,.30,.45]);
      await box(p,[.35,.31,.49,.48]);
      await p.locator('#annPresetList').getByRole('button',{name:keys[1],exact:true}).click();
      await box(p,[.22,.58,.43,.77]);
      await enabled(p,keys[1]);
      assert.deepEqual(await labels(p),[keys[0],keys[0],keys[1]]);
      await p.locator('#annDetails summary').click();
      await saved(p);
      assert.equal(await p.locator('#annPresetTitle,#annKeys').count(),0,'always-visible guide text removed');
      const cursorAt=(x,y)=>p.evaluate(([x,y])=>{
        const node=document.elementFromPoint(x,y);
        return [node?.dataset.corner,getComputedStyle(node).cursor,node.matches(':hover')];
      },[x,y]);
      for(const [corner,cursor] of Object.entries({nw:'nwse-resize',ne:'nesw-resize',sw:'nesw-resize',se:'nwse-resize'})){
        const handle=p.locator('.ann-corner[data-corner="'+corner+'"]');
        const b=await handle.boundingBox(), x=b.x+b.width/2, y=b.y+b.height/2;
        const original=await handle.evaluate(node=>getComputedStyle(node.nextElementSibling).fill);
        await p.mouse.move(x,y);
        assert.deepEqual(await cursorAt(x,y),[corner,cursor,true]);
        assert.notEqual(await handle.evaluate(node=>getComputedStyle(node.nextElementSibling).fill),original,'hover highlights '+corner);
        await p.keyboard.down('Shift');assert.equal((await cursorAt(x,y))[1],'crosshair');
        await p.keyboard.up('Shift');assert.equal((await cursorAt(x,y))[1],cursor);
        await p.keyboard.down('Alt');assert.equal((await cursorAt(x,y))[1],'grab');
        await p.keyboard.up('Alt');assert.equal((await cursorAt(x,y))[1],cursor);
      }
      assert.deepEqual(await labels(p),[keys[0],keys[0],keys[1]]);
      if(output)await p.screenshot({path:output});
      await exitAnnotation(p);
      await p.keyboard.press('Escape');
      await p.waitForFunction(()=>!document.fullscreenElement);
      await p.locator('#download').click();
      for(let i=0;i<60&&!fs.existsSync(zip);i++)await pause(100);
      let exported;
      for(let i=0;i<30&&!exported;i++){try{exported=await jsonLabels();}catch(e){if(i===29)throw e;await pause(100);}}
      assert.deepEqual(exported,['自定义',keys[0],keys[0],keys[1]],'LabelMe retains the assigned labels');
      assert.deepEqual(errs,[]);
    } finally {await app.close();}
  }
  {
    const {app,page:p,errs}=await launch(2);
    try{
      await choose(p);
      await mark(p,1.2);
      assert.deepEqual(await p.locator('#annPresetList button').allTextContents(),keys);
      await enabled(p,keys[1]);
      assert.deepEqual(await labels(p),[keys[0],keys[0],keys[1]]);
      await p.locator('#annPresetEdit').click();
      await p.locator('#annPresetInput').fill('不保存');
      await p.keyboard.press('Escape');
      assert(await p.locator('#annotator').isVisible());
      await enabled(p,keys[1]);
      await edit(p,'');
      assert(await p.locator('#newLabel').isVisible());
      assert.deepEqual(await labels(p),[keys[0],keys[0],keys[1]]);
      await exitAnnotation(p);await saved(p);
      assert.deepEqual(errs,[]);
    } finally {await app.close();}
  }
  console.log('PASS: manual fallback, first tag, repeated draw, tag switching, no relabel, fullscreen, LabelMe, SQLite reload, cancel and clear, four resize cursors and highlight, Shift and Alt');
})().catch(err=>{console.error(err);process.exitCode=1;}).finally(()=>{
  if(!process.env.VFP_KEEP_QA_DIR)fs.rmSync(T,{recursive:true,force:true});
});

