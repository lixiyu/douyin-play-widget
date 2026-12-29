'use strict';

const assert = require('node:assert/strict');
const {probeCookiePresence,probeCreatorIdentity,classifyCreatorIdentityResponse,classifyCreatorError,isExplicitCreatorLoginUrl} = require('../lib/creator-auth');
const response = (status, body, url='https://creator.douyin.com/web/api/media/user/info/') => ({
  status, ok:status>=200&&status<300, url, json:async()=>body,
});
const never = () => new Promise(()=>{});

async function run() {
  assert.equal(await probeCookiePresence(async()=>[{name:'sessionid',domain:'.douyin.com',value:'not-for-output'}]),'present');
  assert.equal(await probeCookiePresence(async()=>[{name:'sid_tt',domain:'creator.douyin.com',expirationDate:Date.now()/1000+100}]),'present');
  assert.equal(await probeCookiePresence(async()=>[{name:'sessionid',domain:'douyin.com',expirationDate:1}]),'absent');
  assert.equal(await probeCookiePresence(async()=>[{name:'sessionid',domain:'evil-douyin.com'}]),'absent');
  assert.equal(await probeCookiePresence(async()=>[]),'absent');
  assert.equal(await probeCookiePresence(async()=>null),'unknown');
  assert.equal(await probeCookiePresence(async()=>{throw new Error('private cookie error')}),'unknown');
  assert.equal(await probeCookiePresence(never,{timeoutMs:15}),'unknown');

  const good = response(200,{status_code:0,user:{uid:'1234567890123456789',nickname:'test',secret:'not-for-output'}});
  const result = await probeCreatorIdentity(async()=>good,{expectedUid:'1234567890123456789'});
  assert.deepEqual(result,{state:'verified',reason:'identity_verified',uid:'1234567890123456789',nickname:'test'});
  assert.equal(JSON.stringify(result).includes('not-for-output'),false);
  assert.deepEqual(await probeCreatorIdentity(async()=>good,{expectedUid:'999'}),{state:'unknown',reason:'identity_mismatch'});
  assert.deepEqual(await probeCreatorIdentity(async()=>response(200,{status_code:8,user:{uid:'123'}})),{state:'unknown',reason:'platform_error'});
  assert.deepEqual(await probeCreatorIdentity(async()=>response(403,{})),{state:'unknown',reason:'access_denied'});
  assert.deepEqual(await probeCreatorIdentity(async()=>response(401,{})),{state:'required',reason:'http_401'});
  assert.deepEqual(await probeCreatorIdentity(async()=>response(500,{})),{state:'unknown',reason:'http_error'});
  assert.deepEqual(await probeCreatorIdentity(async()=>response(200,{user:{nickname:'no ID'}})),{state:'unknown',reason:'missing_uid'});
  assert.deepEqual(await probeCreatorIdentity(async()=>response(200,{user:{uid:1234567890123456789}})),{state:'unknown',reason:'missing_uid'});
  assert.deepEqual(await probeCreatorIdentity(async()=>({status:200,ok:true,json:async()=>{throw new Error('private body')}})),{state:'unknown',reason:'invalid_response'});
  assert.deepEqual(await probeCreatorIdentity(async()=>{throw new Error('private network error')}),{state:'unknown',reason:'request_failed'});
  assert.deepEqual(await probeCreatorIdentity(async()=>response(200,{},'https://creator.douyin.com/login')), {state:'required',reason:'login_page'});
  assert.deepEqual(await probeCreatorIdentity(()=>{throw new Error('must not call')},{explicitLoginPage:true}),{state:'required',reason:'login_page'});
  assert.deepEqual(await classifyCreatorIdentityResponse(response(200,{},'https://creator.douyin.com/content?next=/login')), {state:'unknown',reason:'missing_uid'});
  assert.equal(isExplicitCreatorLoginUrl('https://evil.example/login'),false);
  assert.equal(isExplicitCreatorLoginUrl('https://creator.douyin.com/content?next=/login'),false);
  assert.equal(isExplicitCreatorLoginUrl('https://creator.douyin.com.evil.example/login'),false);
  assert.equal(isExplicitCreatorLoginUrl('https://passport.douyin.com/passport/login/'),true);
  let aborted = false;
  assert.deepEqual(await probeCreatorIdentity(signal=>{signal.addEventListener('abort',()=>{aborted=true});return never()},{timeoutMs:15}),{state:'unknown',reason:'timeout'});
  assert.equal(aborted,true);
  assert.deepEqual(await probeCreatorIdentity(async()=>({status:200,ok:true,json:never}),{timeoutMs:15}),{state:'unknown',reason:'timeout'});

  assert.equal(classifyCreatorError({status:401}),'required');
  assert.equal(classifyCreatorError({status:403}),'access_denied');
  assert.equal(classifyCreatorError({statusCode:8}),'platform_error');
  assert.equal(classifyCreatorError({statusCode:'8'}),'platform_error');
  assert.equal(classifyCreatorError({error:'status_code 8'}),'platform_error');
  assert.equal(classifyCreatorError({error:'http 403'}),'access_denied');
  assert.equal(classifyCreatorError({error:'timeout'}),'timeout');
  assert.equal(classifyCreatorError({error:'request_failed'}),'request_failed');
  assert.equal(classifyCreatorError({loginPage:true,status:403}),'required');
  assert.equal(classifyCreatorError({needLogin:true}),'request_failed');
  console.log('PASS: cookie presence/absence/unknown; verified identity and mismatch; explicit login route/401; 403/code8; malformed/empty/unsafe UID; fetch and JSON hard deadlines; safe categories');
}
run().catch(e=>{console.error(e);process.exitCode=1});
