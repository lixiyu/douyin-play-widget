'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {execFile}=require('node:child_process');
const {createCliDispatcher,startCliServer}=require('../lib/cli-control');
const ids=['1000000000000000001','1000000000000000002','1000000000000000003'];
const videos=['2000000000000000001','2000000000000000002','2000000000000000003'];
const home=fs.mkdtempSync(path.join(os.tmpdir(),'dw-cli-accts-'));
let active=ids[0], revision=3, busy=false, saved=[...ids], failure=null, release;
const getState=()=>({accountUid:active,worksAccountRevision:revision,worksAccountBusy:busy,webLoggedIn:true,playCount:100,videoId:videos[ids.indexOf(active)],status:{kind:'ok'}});
const listAccounts=()=>saved.map(uid=>({uid,nickname:'账号'+ids.indexOf(uid),active:uid===active,hasSession:true,cookies:[{value:'never-leak'}],session:'never-leak'})).sort((a,b)=>Number(b.active)-Number(a.active));
const listVideos=async()=>({ok:true,complete:true,pages:1,works:[{videoId:videos[ids.indexOf(active)],title:'当前作品',videoUrl:'https://www.douyin.com/video/'+videos[ids.indexOf(active)]}]});
const switchAccount=async uid=>{
 busy=true;++revision;
 await new Promise(resolve=>{release=resolve});
 const fail=failure;
 if(!fail)active=uid;busy=false;++revision;release=null;
 return fail ? {ok:false,needScan:fail==='need_login',error:fail,privateError:'never-leak'} : {ok:true};
};
const dispatcher=createCliDispatcher({getState,listAccounts,listVideos,switchAccount,saveVideo:()=>({ok:true,saved:true}),refresh:()=>({ok:true})});
let server;
const call=(...args)=>new Promise((resolve,reject)=>execFile(process.execPath,[path.join(__dirname,'cli.js'),...args],{env:{...process.env,HOME:home}},(e,out,stderr)=>{if(stderr)return reject(new Error(stderr));try{resolve(JSON.parse(out));}catch(err){reject(err)}}));
const until=async p=>{for(let i=0;i<80;i++){if(p())return;await new Promise(r=>setTimeout(r,10))}throw Error('timeout')};
(async()=>{
 try{
 server=await startCliServer(path.join(home,'.douyin-widget'),dispatcher);
 assert.equal((await call('switch-account','1')).error,'no_account_snapshot');
 const a=await call('list-accounts');assert.equal(a.accounts.length,3);assert.deepEqual(Object.keys(a.accounts[0]),['index','uid','nickname','active']);assert.ok(!JSON.stringify(a).includes('never-leak'));
 assert.equal((await call('switch-account','4')).error,'index_out_of_range');
 assert.equal((await call('switch-account','../../bad')).error,'invalid_account');
 assert.equal((await call('switch-account','9999999999999999999')).error,'unknown_account');
 assert.equal((await call('list-videos')).works[0].videoId,videos[0]);
 const pending=call('switch-account','2'); await until(()=>!!release);
 assert.equal((await call('list-videos')).error,'account_changing');
 assert.equal((await call('switch-account',ids[2])).error,'account_changing');
 release();const changed=await pending;assert.equal(changed.ok,true);assert.equal(active,ids[1]);assert.equal(changed.account.uid,ids[1]);assert.equal(changed.state.accountUid,undefined);
 assert.equal((await call('select-video','1')).error,'account_changed');
 assert.equal((await call('switch-account','1')).error,'no_account_snapshot');
 assert.equal((await call('list-videos')).works[0].videoId,videos[1]);
 const sorted=await call('list-accounts'); assert.equal(sorted.accounts[0].uid,ids[1]);
 failure='verification_unknown';
 const bad=call('switch-account',ids[2]); await until(()=>!!release); release();const badResult=await bad;
 assert.equal(badResult.error,'verification_unknown');assert.equal(active,ids[1]);assert.ok(!JSON.stringify(badResult).includes('never-leak'));
 failure='need_login'; const expired=call('switch-account',ids[2]);await until(()=>!!release);release();assert.equal((await expired).error,'need_login');assert.equal(active,ids[1]);
 failure=null; await call('list-accounts'); saved=saved.filter(x=>x!==ids[2]); assert.equal((await call('switch-account','3')).error,'unknown_account');
 console.log('PASS: account list allowlist, selection by index/UID, expired session, failed verification, concurrent switch rejection, stale video ordinals, removed account; existing account unchanged on failure');
 } finally {if(server)server.close();await new Promise(r=>setTimeout(r,35));fs.rmSync(home,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});
