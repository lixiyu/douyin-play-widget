'use strict';
// Real renderer and preload against mock IPC; no real login data, network, or installed app.
const { app, BrowserWindow, ipcMain } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-works-ui-'));
app.setPath('userData', profile);
const idA='1234567890123456789', idB='1234567890123456790', idC='1234567890123456791';
const work=(id,title)=>({videoId:id,videoUrl:'https://www.douyin.com/video/'+id,title,publishedAt:'2026-12-29T00:00:00.000Z'});
const initial = {accountUid:'A', worksAccountRevision:1, worksAccountBusy:false, videoId:idA,videoUrl:work(idA,'A').videoUrl,
  title:'A newest',publishedAt:'2026-12-29T00:00:00.000Z',playCount:4009, history:[],historyCount:0,auto:true,refreshMinutes:10,
  webAcctReady:true,webLoggedIn:true,status:{kind:'ok'},ownerType:'self',analysisBrowser:'default',analysisBrowsers:[{id:'default',label:'系统默认浏览器'},{id:'chrome',label:'Google Chrome'}]};
let current={...initial}, calls=0, saveCalls=0, submitted=null, deferred=null, delayNext=false, holdSave=false, releaseSave=null, metricsCalls=0, analysisCalls=0;
ipcMain.handle('get-state',()=>current);
ipcMain.handle('open-creator-analysis',()=>{analysisCalls++;return {ok:true}});
ipcMain.handle('set-analysis-browser',(_e,id)=>{current={...current,analysisBrowser:id};return current});
ipcMain.handle('resize',()=>true);
ipcMain.handle('list-videos',()=> {
  calls++;
  if(delayNext){delayNext=false;return new Promise(r=>{deferred=r})}
  return {ok:true,complete:true,works:current.accountUid==='A'?[work(idA,'A newest'),work(idB,'A older')]:[work(idC,'B newest')]};
});
ipcMain.handle('set-metrics',(_e,payload)=>{metricsCalls++;current={...current,...payload};return current});
ipcMain.handle('save-video',async(_e,payload)=>{
  saveCalls++;
  submitted=payload;
  current={...current,videoUrl:payload.videoUrl,videoId:payload.videoUrl.split('/').pop(),playCount:null,history:[],historyCount:0};
  if (holdSave) { holdSave=false; await new Promise(r=>{releaseSave=r}); }
  return {ok:true,saved:true,state:current};
});
const sleep = ms => new Promise(r=>setTimeout(r,ms));
app.whenReady().then(async()=>{
  const w=new BrowserWindow({show:false,width:320,height:720,webPreferences:{preload:path.join(__dirname,'../preload.js'),contextIsolation:true,sandbox:true}});
  const js=code=>w.webContents.executeJavaScript(code);
  async function until(fn){for(let i=0;i<60;i++){if(await fn())return;await sleep(25)}throw new Error('timed out')}
  try{
    await w.loadFile(path.join(__dirname,'../renderer/index.html'));
    await until(()=>js("document.getElementById('play').textContent.includes('4,009')"));
    await js("document.getElementById('btn-analysis').click()");
    await until(()=>analysisCalls===1);
    await until(()=>js("!document.getElementById('btn-analysis').disabled"));
    assert.equal(await js("document.getElementById('current-title').textContent"),'A newest');
    assert.ok(await js("document.getElementById('btn-analysis').title.includes('默认浏览器')"));
    await js("document.getElementById('btn-settings').click()");
    await until(()=>js("document.getElementById('my-work-select').options.length===3"));
    assert.equal(calls,1);
    await js("{const sel=document.getElementById('f-analysis-browser');sel.value='chrome';sel.dispatchEvent(new Event('change'))}");
    await until(()=>current.analysisBrowser==='chrome');
    assert.ok(await js("document.getElementById('btn-analysis').title.includes('Google Chrome')"));
    assert.ok(await js("document.getElementById('my-work-status').textContent.includes('共 2 条')"));
    // Refresh keeps the current account list and selection during network wait or failure.
    delayNext=true;
    await js("document.getElementById('btn-reload-works').click()");
    await until(()=>!!deferred);
    assert.equal(await js("document.getElementById('my-work-select').options.length"),3);
    assert.equal(await js("document.getElementById('my-work-select').value"),work(idA,'').videoUrl);
    deferred({ok:false,complete:false,error:'request_failed',works:[]}); deferred=null;
    await until(()=>js("document.getElementById('my-work-status').textContent.includes('保留上次列表')"));
    assert.equal(await js("document.getElementById('my-work-select').options.length"),3);
    delayNext=true;
    await js("document.getElementById('btn-reload-works').click()");
    await until(()=>!!deferred);
    deferred({ok:false,complete:false,error:'access_denied',works:[]}); deferred=null;
    await until(()=>js("document.getElementById('my-work-status').textContent.includes('保留上次列表')"));
    assert.equal(await js("document.getElementById('my-work-select').options.length"),3);
    delayNext=true;
    await js("document.getElementById('btn-reload-works').click()");
    await until(()=>!!deferred);
    assert.equal(await js("document.getElementById('my-work-select').options.length"),3);
    deferred({ok:true,complete:true,works:[work(idA,'A newest'),work(idB,'A older'),work(idC,'A other')]}); deferred=null;
    await until(()=>js("document.getElementById('my-work-select').options.length===4"));
    assert.equal(await js("document.getElementById('my-work-select').value"),work(idA,'').videoUrl);

    await js("let q=document.getElementById('my-work-search');q.value='older';q.dispatchEvent(new Event('input'))");
    assert.equal(await js("document.getElementById('my-work-select').options.length"),2);
    holdSave=true;
    await js("let s=document.getElementById('my-work-select');s.selectedIndex=1;s.dispatchEvent(new Event('change'))");
    assert.equal(await js("document.getElementById('f-url').value"),work(idB,'').videoUrl);
    await until(()=>!!releaseSave);
    // Keep settings open during the fetch and allow unrelated display settings.
    assert.ok(await js("document.getElementById('settings').classList.contains('open')"));
    assert.ok(await js("document.getElementById('my-work-select').disabled"));
    await js("let c=document.getElementById('f-show-comment');c.checked=false;c.dispatchEvent(new Event('change'))");
    await until(()=>metricsCalls===1);
    assert.equal(current.showComment,false);
    // The dropdown commits once, even if an obsolete click or repeated change arrives.
    await js("document.getElementById('my-work-select').dispatchEvent(new Event('change'));document.getElementById('btn-save').click()");
    assert.equal(saveCalls,1);
    assert.equal(submitted.worksSelectionRevision,1);
    assert.equal(submitted.videoUrl,work(idB,'').videoUrl);
    // User explicitly types the previous video URL while the new one is being fetched.
    await js("let f=document.getElementById('f-url');f.value='"+work(idA,'').videoUrl+"';f.dispatchEvent(new Event('input'))");
    releaseSave();
    await until(()=>js("!document.getElementById('btn-save').disabled"));
    assert.ok(await js("document.getElementById('settings').classList.contains('open')"));
    assert.ok(await js("!document.getElementById('f-show-comment').checked"));
    assert.equal(await js("document.getElementById('f-url').value"),work(idA,'').videoUrl);
    await js("document.getElementById('btn-close-settings').click()");
    await until(()=>js("!document.getElementById('settings').classList.contains('open')"));
    delayNext=true;
    await js("document.getElementById('btn-settings').click()");
    await until(()=>!!deferred);
    // Same account: reopen settings displays cached works before the network response.
    assert.equal(await js("document.getElementById('my-work-select').options.length"),4);
    assert.equal(await js("document.getElementById('my-work-select').value"),work(idB,'').videoUrl);
    assert.equal(await js("document.getElementById('my-work-search').value"),'');
    current={...current,worksAccountRevision:2,worksAccountBusy:true};
    w.webContents.send('state',current);
    await until(()=>js("document.getElementById('my-work-status').textContent.includes('切换账号')"));
    current={...current,accountUid:'B',worksAccountRevision:3,worksAccountBusy:false,videoId:idC,videoUrl:work(idC,'').videoUrl};
    w.webContents.send('state',current);
    await until(()=>js("document.getElementById('my-work-select').options.length===2"));
    deferred({ok:true,complete:true,works:[work(idA,'A late stale')]});
    await sleep(200);
    assert.equal(await js("document.getElementById('my-work-select').options[1].value"),work(idC,'').videoUrl);
    assert.equal(await js("document.getElementById('f-url').value"),work(idC,'').videoUrl);
    assert.equal(calls,6);
    // A switch while the settings pane is closed cannot expose the old account's cache.
    await js("document.getElementById('btn-close-settings').click()");
    current={...current,accountUid:'A',worksAccountRevision:4,videoId:idA,videoUrl:work(idA,'').videoUrl};
    w.webContents.send('state',current);
    await until(()=>js("document.getElementById('my-work-select').options.length===1"));
    delayNext=true;
    deferred=null;
    await js("document.getElementById('btn-settings').click()");
    await until(()=>!!deferred);
    assert.equal(await js("document.getElementById('my-work-select').options.length"),1);
    deferred({ok:true,complete:true,works:[work(idA,'A recovered')]});
    await until(()=>js("document.getElementById('my-work-select').options.length===2"));
    assert.equal(await js("document.getElementById('my-work-select').options[1].value"),work(idA,'').videoUrl);
    await js("{const f=document.getElementById('f-url');f.value='https://www.douyin.com/video/1234567890123456788';f.dispatchEvent(new Event('input'))}");
    await sleep(100);
    assert.equal(saveCalls,1); // manual typing alone never commits
    await js("document.getElementById('btn-save').click()");
    await until(()=>saveCalls===2);
    assert.equal(submitted.videoUrl,'https://www.douyin.com/video/1234567890123456788');
    assert.equal(submitted.worksSelectionRevision,undefined);
    // Auth uncertainty is not a falsely declared login, or a guest switch.
    current={...current,accountUid:'A',webAuthState:'unknown',webLoggedIn:true,webNickname:'A'};
    w.webContents.send('state',current);
    await until(()=>js("document.getElementById('web-acct-text').textContent.includes('登录状态待确认')"));
    assert.ok(await js("!document.getElementById('web-acct-text').textContent.includes('已登录')"));
    current={...current,webAuthState:'required',webLoggedIn:false};
    w.webContents.send('state',current);
    await until(()=>js("document.getElementById('web-acct-text').textContent.includes('创作者中心需登录')"));
    assert.ok(await js("!document.getElementById('btn-logout').disabled"));

    console.log('PASS: actual Electron renderer + preload, cache across settings reopen, refresh success/failure, one-click work selection, manual explicit save, account isolation');
  } finally {w.destroy()}
  app.exit(0);
}).catch(e=>{console.error(e);app.exit(1)});
process.on('exit',()=>{try{fs.rmSync(profile,{recursive:true,force:true})}catch{}});
