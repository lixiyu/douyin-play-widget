'use strict';
const {app, BrowserWindow, ipcMain}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'dw-delta-ui-'));
app.setPath('userData',profile);
const id='1234567890123456789',otherId='1234567890123456790';
const now=Date.now()-10000;
const base={accountUid:'A',worksAccountRevision:1,videoId:id,videoUrl:'https://www.douyin.com/video/'+id, title:'测试',publishedAt:new Date(now-86400000).toISOString(), playCount:104,diggCount:12, ownerType:'self',sessionStart:0,webAcctReady:true,webLoggedIn:true,auto:false,status:{kind:'ok'},history:[],historyCount:0};
ipcMain.handle('get-state',()=>base);
ipcMain.handle('resize',()=>true);
const delay=ms=>new Promise(r=>setTimeout(r,ms));
app.whenReady().then(async()=>{
 let w;
 try {
  w=new BrowserWindow({show:false,frame:false,width:320,height:222,webPreferences:{preload:path.join(__dirname,'../preload.js'),contextIsolation:true,sandbox:true}});
  await w.loadFile(path.join(__dirname,'../renderer/index.html'));
  const read=()=>w.webContents.executeJavaScript("document.getElementById('delta').textContent");
  const point=(t,v,vid=id,key='play')=>({t,vid,[key]:v});
  const verify=async(history,expected,extra={})=>{
   w.webContents.send('state',{...base,...extra,history,historyCount:history.length});
   for(let i=0;i<40;i++){if(await read()===expected)break;await delay(25);}
   assert.equal(await read(),expected);
   const layout=await w.webContents.executeJavaScript("(()=>{let d=document.getElementById('delta').getBoundingClientRect(),p=document.getElementById('delta').parentElement.getBoundingClientRect(),s=document.getElementById('since').getBoundingClientRect();return {fits:d.right<=p.right+1&&d.left>=s.right-1,width:d.width,span:document.getElementById('delta').title}})()");
   assert.ok(layout.fits,JSON.stringify(layout));
  };
  await verify([point(now-600000,100),point(now,104)],'较上次 +4 · 10分');
  await verify([point(now-3660000,100),point(now,104)],'较上次 +4 · 1小时1分');
  await verify([point(now-1000,100),point(now,104)],'较上次 +4 · 1秒');
  await verify([point(now-500,100),point(now,104)],'较上次 +4 · <1秒');
  await verify([point(now-86400000,100),point(now,104)],'较上次 +4 · 1天');
  await verify([point(now-600000,100),{t:now-300000,vid:id,comment:8},point(now,104)],'较上次 +4 · 10分');
  await verify([point(now-600000,100),point(now-300000,999,otherId),point(now,104)],'较上次 +4 · 10分');
  await verify([point(now,100),point(now,104)],'较上次 +4');
  await verify([point(now+1000,100),point(now,104)],'较上次 +4');
  await verify([point(now,100),point(Date.now()+60000,104)],'较上次 +4');
  await verify([point(0,100),point(now,104)],'较上次 +4');
  await verify([point(now-100000,104),point(now,104)],'');
  await verify([point(now-100000,110),point(now,104)],'');
  await verify([point(now,104)],'');
  await verify([point(now-600000,100),point(now,104)],'',{focusMode:true});
  await verify([point(now-600000,100),point(now,104)],'',{sessionStart:now-1000});
  await verify([point(now-600000,10,id,'digg'),point(now,12,id,'digg')],'较上次 +2 · 10分',{ownerType:'other'});
  await verify([point(now-600000,100),point(now,104)],'',{videoId:otherId});
  console.log('PASS compact delta duration: 18 real renderer cases at 320px');
  w.destroy(); app.exit(0);
 } catch(e){console.error(e);if(w)w.destroy();app.exit(1);}
});
app.on('will-quit',()=>{try{fs.rmSync(profile,{recursive:true,force:true});}catch{}});
