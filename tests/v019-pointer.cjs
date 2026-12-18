'use strict';
const E=require('playwright')._electron, fs=require('node:fs'), path=require('node:path'), A=require('node:assert/strict'), {execFileSync}=require('node:child_process');
// From the repository root: ELECTRON_EXECUTABLE=/absolute/path/to/electron node tests/v019-pointer.cjs [app-root]
// Requires Node.js, Playwright (require('playwright')), FFmpeg with libx264,
// and the Linux Electron binary matching the app runtime. No external footage or network.
const electronExecutable=process.env.ELECTRON_EXECUTABLE;
if (!electronExecutable || !path.isAbsolute(electronExecutable)) throw new Error('Set ELECTRON_EXECUTABLE to the absolute path of the matching Linux Electron binary.');
const V=path.resolve(process.argv[2]||'.'), T=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'vfp-pointer-'));
const fixture=path.join(T,'合成 测试素材'), startup=path.join(T,'app.cjs');
fs.mkdirSync(fixture);
execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc2=size=160x90:rate=30','-t','440','-pix_fmt','yuv420p','-c:v','libx264','-preset','ultrafast','-g','30','-threads','2',path.join(fixture,'01.mp4')]);
fs.copyFileSync(path.join(fixture,'01.mp4'),path.join(fixture,'02.mp4'));
fs.writeFileSync(startup,'const e=require("electron");e.app.requestSingleInstanceLock=()=>true;require('+JSON.stringify(path.join(V,'desktop/main.cjs'))+');');
const sleep=(p,n=300)=>p.waitForTimeout(n), pos=p=>p.locator('#mainVideo').evaluate(v=>v.currentTime);
async function launch(profile,size){
 const app=await E.launch({executablePath:electronExecutable,args:['--no-sandbox','--ozone-platform=headless','--disable-gpu','--ozone-override-screen-size='+size.join(','),'--user-data-dir='+path.join(T,profile),startup]});
 const p=await app.firstWindow();await p.setViewportSize({width:size[0],height:size[1]});p.setDefaultTimeout(5000);
 await app.evaluate(({dialog},f)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[f]});dialog.showMessageBox=async()=>({response:1});},fixture);
 await p.locator('#choose').click();await p.waitForFunction(()=>document.querySelector('#mainVideo').readyState>=2);
 return {app,p};
}
const focus=p=>p.locator('#playerPanel').evaluate(el=>el.focus({preventScroll:true}));
async function full(p){await focus(p);await p.keyboard.press('f');await p.waitForFunction(()=>!!document.fullscreenElement);}
const rect=p=>p.locator('#mainVideo').evaluate(v=>{const r=v.getBoundingClientRect(),s=Math.min(r.width/v.videoWidth,r.height/v.videoHeight),w=s*v.videoWidth,h=s*v.videoHeight;return [r.x+(r.width-w)/2,r.y+(r.height-h)/2,w,h];});
async function seek(p,t){
 await p.locator('#mainVideo').evaluate((v,t)=>new Promise(r=>{if(Math.abs(v.currentTime-t)<.0001&&!v.seeking)return r();v.addEventListener('seeked',r,{once:true});v.currentTime=t;}),t);
 await sleep(p,90);
}
async function capture(p,t,boxed=false){
 await seek(p,t);await focus(p);await p.keyboard.press('s');
 const can=p.locator('#annotationCanvas');await can.waitFor();
 if(boxed){const b=await can.boundingBox();await p.mouse.move(b.x+b.width*.2,b.y+b.height*.2);await p.mouse.down();await p.mouse.move(b.x+b.width*.45,b.y+b.height*.45,{steps:6});await p.mouse.up();await p.locator('#annotationBoxes rect').waitFor();}
 await can.focus();await p.keyboard.press('w');await p.locator('#annotator').waitFor({state:'hidden'});
}

const snap=p=>p.locator('#mainVideo').evaluate(v=>{
 const c=document.createElement('canvas'); c.width=v.videoWidth;c.height=v.videoHeight;
 c.getContext('2d').drawImage(v,0,0); return c.toDataURL();
});
(async()=>{
 const {app,p}=await launch('release',[1366,768]);
 const failures=[];
 try{
 const targets=[401.509,402.009,403.676,416.409];
 for(const t of targets)await capture(p,t);
 A.equal(await p.locator('#list li').count(),4);
 await seek(p,20);
 await full(p);
 const cluster=p.locator('#fullMarkers .frame-cluster');
 const choices=p.locator('.frame-cluster-choice');
 for(let i=0;i<targets.length;i++){
   try{
     await focus(p);
     const start=await pos(p), before=await snap(p);
     await cluster.click();A.equal(await choices.count(),4);
     await choices.nth(i).click({timeout:1800});
     await p.waitForFunction(t=>{const v=document.querySelector('#mainVideo');return !v.seeking&&Math.abs(v.currentTime-t)<.055;},targets[i],{timeout:1600});
     await sleep(p,200);
     A.notEqual(await snap(p),before,'decoded video frame unchanged');
     console.log('CLICK PASS',i,start,'→',await pos(p));
   }catch(e){
     failures.push('pointer choice '+i+' '+e.message);
     console.log('CLICK FAILED',i,await pos(p), await p.locator('#immersiveTimeline').evaluate(e=>[e.className,document.activeElement.id,document.activeElement.className]),e.message);
     await p.keyboard.press('Escape');
     if(!await p.evaluate(()=>!!document.fullscreenElement))await full(p);
   }
 }
 await focus(p);await p.mouse.move(2,310);
 await p.locator('#leftPin').click();
 await focus(p);await p.mouse.move(680,470);await sleep(p,400);
 const seekbar=p.locator('#immersiveSeek'), b=await seekbar.boundingBox();
 await p.mouse.move(b.x+b.width*.45,b.y+b.height/2);await p.mouse.down();
 await p.mouse.move(b.x+b.width*.65,b.y-90,{steps:12});await p.mouse.up();
 await p.mouse.move(715,390);await sleep(p,450);
 A(await p.locator('#immersiveTimeline').isVisible(),'paused rail disappeared');
 await p.keyboard.press('Space');
 try{
   await p.waitForFunction(()=>!document.querySelector('#mainVideo').paused,{},{timeout:1600});
   await p.waitForFunction(()=>document.querySelector('#immersiveTimeline').inert,{},{timeout:2800});
   console.log('DRAG + SPACE PASS',await pos(p));
 }catch(e){
   const st=await p.evaluate(()=>({video:document.querySelector('#mainVideo').paused,bar:document.querySelector('#immersiveTimeline').className,focus:document.activeElement.id}));
   failures.push('drag + Space '+JSON.stringify(st));console.log('DRAG + SPACE FAILED',st);
 }
 A.equal(failures.length,0,failures.join('\n'));
 // The same group is usable while playing, without toggling pause.
 await p.mouse.move(700,767);await p.locator('#immersiveTimeline').waitFor();
 await cluster.click();const initial=await pos(p);await choices.last().click();
 await p.waitForFunction(t=>{const v=document.querySelector('#mainVideo');return !v.paused&&!v.seeking&&v.readyState>=2&&v.currentTime>=t-.055&&v.currentTime<t+2;},targets.at(-1));
 A(Math.abs(await pos(p)-initial)>20);console.log('PLAYING CLICK PASS',initial,'→',await pos(p));
 // Ordinary-window standalone markers retain their native click action.
 await focus(p);await p.keyboard.press('f');await p.waitForFunction(()=>!document.fullscreenElement);
 await focus(p);await p.keyboard.press('Space');await p.waitForFunction(()=>document.querySelector('#mainVideo').paused);
 await seek(p,20);await p.locator('#markers .frame-mark').last().click();
 await p.waitForFunction(t=>{const v=document.querySelector('#mainVideo');return v.paused&&!v.seeking&&Math.abs(v.currentTime-t)<.055;},targets.at(-1));
 console.log('WINDOW CLICK PASS',await pos(p));
 }finally{await app.close();}
})().catch(e=>{console.error(e.stack);process.exitCode=1;}).finally(()=>{
 if(process.env.VFP_KEEP_QA_DIR)console.log('QA files:',T);
 else fs.rmSync(T,{recursive:true,force:true});
});
