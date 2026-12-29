'use strict';
// Real Electron executeJavaScript and real same-origin HTTP/fetch, isolated from actual creator account.
const { app, BrowserWindow } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { buildOwnWorksPageScript, executeOwnWorksPage } = require('../lib/own-works');
const profile = fs.mkdtempSync(path.join(os.tmpdir(),'dw-works-page-'));
app.setPath('userData', profile);
const cursors = [];
const id1='1234567890123456789',id2='1234567890123456790';
const item=(id,title,ct)=>({aweme_id:id,desc:title,create_time:ct,private_data:'test-secret-not-for-output'});
let mode = 'normal';
const server=http.createServer((req,res)=>{
  const u=new URL(req.url,'http://127.0.0.1');
  if(u.pathname==='/janus/douyin/creator/pc/work_list'){
    const cursor=u.searchParams.get('max_cursor');
    cursors.push(cursor);
    assert.equal(u.searchParams.get('status'),'0');
    assert.equal(u.searchParams.get('count'),'12');
    res.setHeader('content-type','application/json');
    if(mode==='partial'&&cursor==='9'){res.statusCode=503;res.end('{}');return;}
    res.end(JSON.stringify({status_code:0,aweme_list:cursor==='0'?[item(id1,'Old',1700000000)]:[item(id2,'New',1800000000)],has_more:cursor==='0',max_cursor:cursor==='0'?'9':0}));
  } else {
    res.setHeader('content-type','text/html');
    res.end('<!doctype html><title>Creator test</title>');
  }
});
app.whenReady().then(async()=>{
  let w;
  try {
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port;
    w=new BrowserWindow({show:false,webPreferences:{partition:'works-page-test',backgroundThrottling:false,contextIsolation:true,sandbox:false}});
    // Same initial navigation/DOM-ready sequence as fetchOwnWorks.
    const ready=new Promise(resolve=>w.webContents.once('dom-ready',resolve));
    await Promise.all([ready,w.loadURL(origin+'/creator-micro/content/manage')]);
    const execute=()=>w.webContents.executeJavaScript(buildOwnWorksPageScript(origin));
    const logs=[];
    let out=await executeOwnWorksPage(execute,m=>logs.push(m),{waitMs:5000,backoff:async()=>{}});
    assert.equal(out.complete,true);
    assert.deepEqual(out.works.map(w=>w.videoId),[id2,id1]);
    assert.deepEqual(cursors,['0','9']);
    assert.equal(JSON.stringify(out).includes('test-secret'),false);
    assert.equal((await w.webContents.executeJavaScript(buildOwnWorksPageScript())).error,'page_unavailable');

    // Force one browser-realm fetch failure. The exact same bridge retries once and recovers.
    await w.webContents.executeJavaScript("window._realFetch=window.fetch;window.fetch=(...args)=>{window.fetch=window._realFetch;return Promise.reject(new TypeError('diagnostic test secret'));};void 0");
    out=await executeOwnWorksPage(execute,m=>logs.push(m),{waitMs:5000,backoff:async()=>{}});
    assert.equal(out.complete,true);
    assert.ok(logs.some(l=>l.includes('stage=fetch kind=TypeError result=request_failed')));
    assert.equal(logs.join(' ').includes('diagnostic test secret'),false);
    // Actual evaluate rejection is distinguished from a network error.
    let evaluations=0;
    out=await executeOwnWorksPage(()=>++evaluations===1?w.webContents.executeJavaScript("throw new Error('secret exception')"):execute(),m=>logs.push(m),{waitMs:5000,backoff:async()=>{}});
    assert.equal(out.complete,true);
    assert.ok(logs.some(l=>l.includes('stage=execute')&&l.includes('result=execution_failed')));
    assert.equal(logs.join(' ').includes('secret exception'),false);

    // Platform refusal (code 8) is not login expiry and is not blindly retried.
    evaluations=0;
    out=await executeOwnWorksPage(async()=>{evaluations++;return {ok:false,complete:false,error:'platform_error',pages:0,works:[]}},m=>logs.push(m),{waitMs:5000,backoff:async()=>{}});
    assert.equal(evaluations,1);
    assert.equal(out.error,'platform_error');
    assert.ok(logs.some(l=>l.includes('result=platform_error')));

    mode='partial';
    const before=cursors.length;
    out=await executeOwnWorksPage(execute,m=>logs.push(m),{waitMs:5000,backoff:async()=>{}});
    assert.equal(out.complete,false);
    assert.equal(out.pages,1);
    assert.equal(out.works.length,1);
    assert.equal(cursors.length-before,2);
    console.log('PASS: real Electron executeJavaScript + same-origin fetch + pagination, origin guard, fetch/execute diagnostics and retry, partial result retained');
  } finally {
    if(w)w.destroy();
    await new Promise(resolve=>server.close(resolve));
  }
  app.exit(0);
}).catch(e=>{console.error(e);app.exit(1)});
process.on('exit',()=>{try{fs.rmSync(profile,{recursive:true,force:true})}catch{}});
