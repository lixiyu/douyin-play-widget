'use strict';
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { collectCreatorWorks, createOwnWorksService } = require('../lib/own-works');
const item = (n, create_time, desc) => ({aweme_id: '123456789012345' + n, create_time, desc, author:{secret:'never expose'}, private_field: 1});
const ok = j => ({ok:true, status:200, text:async()=>JSON.stringify(j)});
const reply = (list, more, cursor) => ok({status_code:0, aweme_list:list, has_more:more, max_cursor:cursor});
async function run() {
  // Test the actual serialized function that runs inside Electron's page, not only its Node import.
  const collect = vm.runInNewContext('(' + collectCreatorWorks.toString() + ')');
  const calls = [];
  const full = await collect(cursor => {
    calls.push(cursor);
    return cursor === '0' ? reply([item(1, 1700000000,'old'), item(2, 1800000000,'new')], true,'9')
      : reply([item(2, 1800000000,'new'), item(3, 1750000000,'middle')],false,0);
  });
  assert.deepEqual(calls,['0','9']);
  assert.equal(full.ok,true); assert.equal(full.complete,true);
  assert.deepEqual(Array.from(full.works,w=>w.title),['new','middle','old']);
  assert.equal(full.works[0].author,undefined);
  assert.equal(full.works[0].private_field,undefined);
  assert.equal((await collect(()=>reply([],0,0))).complete,true);
  const loop = await collect(()=>reply([item(1,1700000000,'one')],true,'0'));
  assert.equal(loop.complete,false); assert.equal(loop.ok,true); assert.equal(loop.error,'cursor_loop');
  const empty = await collect(()=>reply([],true,'2'));
  assert.equal(empty.ok,false); assert.equal(empty.error,'empty_page');
  const partial = await collect(c=>c==='0'?reply([item(1,1700000000,'one')],1,'2'):{ok:false,status:500});
  assert.equal(partial.complete,false); assert.equal(partial.works.length,1); assert.equal(partial.error,'http_error');
  assert.equal((await collect(()=>({ok:false,status:403}))).error,'access_denied');
  assert.equal((await collect(()=>({ok:false,status:401}))).error,'need_login');
  assert.equal((await collect(()=>ok({status_code:0}))).error,'invalid_response');
  assert.equal((await collect(()=>reply([item(1,1700000000,'one')],1,'2'),{maxPages:1})).error,'page_limit');
  assert.equal((await collect(()=>{throw Object.assign(new Error(),{name:'TimeoutError'})})).error,'timeout');
  assert.equal((await collect(()=>reply([{aweme_id:1234567890123456789}],0,0))).error,'invalid_item');
  assert.equal((await collect(()=>reply([item(1,1700000000,'one')],0,0),{timeoutMs:0})).error,'timeout');
  let context={key:'accountA:1',busy:false,ready:true,loggedIn:true}, calls2=0, resolveOld;
  const service=createOwnWorksService(()=>context,()=>{calls2++; return new Promise(r=>{resolveOld=r})});
  const first=service(), second=service();
  assert.equal(calls2,1);
  context={...context,busy:true,key:'accountA:2'};
  assert.equal((await service()).error,'account_changing');
  context={...context,busy:false,key:'accountB:3'};
  resolveOld(full);
  for (const pending of [first,second]) {
    const result=await pending; assert.equal(result.error,'account_changed'); assert.equal(result.works.length,0);
  }
  const third=service(); assert.equal(calls2,2); resolveOld(full);
  assert.equal((await third).complete,true);
  context={...context,loggedIn:false};
  assert.equal((await service()).error,'need_login');
  context={...context,ready:false};
  assert.equal((await service()).error,'checking_login');
  console.log('PASS: pagination, deduplication, ordering, empty, partial, repeated cursor, HTTP/login/invalid JSON errors, timeout, account change, request coalescing, privacy');
}
run().catch(e => { console.error(e); process.exitCode=1; });
