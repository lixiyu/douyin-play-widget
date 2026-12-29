'use strict';
const assert = require('node:assert/strict');
const {safeNavigation,protectScrapeSession,protectScrapeWindow}=require('../lib/scrape-safety');
const session={},logs=[];
protectScrapeSession({setPermissionCheckHandler(f){session.check=f},setPermissionRequestHandler(f){session.request=f}},s=>logs.push(s));
assert.equal(session.check(null,'openExternal'),false);
let allowed;
session.request(null,'openExternal',x=>{allowed=x});
assert.equal(allowed,false);
assert.equal(session.check(null,'clipboard-read'),true);
const listeners={},wc={on(name,f){listeners[name]=f},setWindowOpenHandler(f){this.open=f}};
protectScrapeWindow({webContents:wc},s=>logs.push(s));
for(const name of ['will-navigate','will-frame-navigate','will-redirect']){
  let blocked=false;
  listeners[name]({url:'bitbrowser://cc/',preventDefault(){blocked=true}});
  assert.equal(blocked,true);
  blocked=false;
  listeners[name]({url:'https://creator.douyin.com/',preventDefault(){blocked=true}});
  assert.equal(blocked,false);
}
assert.equal(wc.open({url:'bitbrowser://cc/'}).action,'deny');
for(const url of ['bitbrowser://cc/','weixin://x','file:///tmp/x','javascript:alert(1)',''])assert.equal(safeNavigation(url),false);
for(const url of ['https://creator.douyin.com/','about:blank','about:srcdoc','data:text/plain,test','blob:https://creator.douyin.com/abc'])assert.equal(safeNavigation(url),true);
assert.ok(logs.length>=5);
console.log('PASS: background window, subframes, permissions and popups reject external applications; regular web navigation retained');
