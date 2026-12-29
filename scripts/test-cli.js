'use strict';
// Runs the real command-line entry point against an isolated socket and the main process's existing switch code.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const vm = require('node:vm');
const { createCliDispatcher, startCliServer, socketPath } = require('../lib/cli-control');
const { normalizeHistory, seriesForMetric } = require('../lib/trend');
const { extractVideoId } = require('../lib/scan');

async function run() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-cli-'));
  const dataDir = path.join(home, '.douyin-widget');
  const oldId = '1234567890123456789', newId = '9876543210987654321';
  const cfg = { videoId: oldId, videoUrl: 'https://www.douyin.com/video/' + oldId, playCount: 4009,
    diggCount: 13, title: '旧作品', history: [{vid: oldId, t: 1700000000000, play: 4009}], milestonesHit: {1000: true} };
  const acctDir = path.join(home, 'account');
  fs.mkdirSync(path.join(acctDir, 'works'), { recursive: true });
  const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  const switchSrc = main.slice(main.indexOf('function archivePath('), main.indexOf("ipcMain.handle('save-video'"));
  let saveCount = 0;
  const context = vm.createContext({ cfg, worksAccountBusy: 0, worksAccountRevision: 4, acctDir, fs, path, normalizeHistory, extractVideoId, stateEpoch: 0,
    resolveShortLink: async u => u, captureWriteCtx: () => ({}), isWriteCtxCurrent: () => true,
    atomicWriteFile: (p, body) => fs.writeFileSync(p, body),
    emptyFocusState: id => ({vid: id}), logApp() {}, saveCfg() { saveCount++; },
    scheduleRefresh() {}, pushState() {}, publicState() { return cfg; },
    refreshNow: async () => ({ok: false, busy: true}) });
  vm.runInContext(switchSrc, context);
  let listComplete=true, account='private', revision=4;
  const server = await startCliServer(dataDir, createCliDispatcher({
    getState: () => ({ ...cfg, clientSecret: 'secret-must-not-leak', accountUid: account, webLoggedIn:true, worksAccountRevision:revision, status: {kind: 'idle'} }),
    saveVideo: context.saveVideo, listVideos: async () => ({ok:true, complete:listComplete, pages:1, works:[
      {videoId:newId,title:'新作品',publishedAt:'2026-01-02T00:00:00.000Z',videoUrl:'https://www.douyin.com/video/'+newId},
      {videoId:oldId,title:'旧作品',publishedAt:'2026-01-01T00:00:00.000Z',videoUrl:'https://www.douyin.com/video/'+oldId}]}), refresh: async () => ({ok: false, busy: true}),
    getTrend: metric => ({ videoId: cfg.videoId, metric, points: seriesForMetric(cfg.history, cfg.videoId, metric) }),
  }));
  const cli = (...args) => new Promise((resolve, reject) => {
    execFile(process.execPath, [path.join(__dirname,'cli.js'), ...args], {env: {...process.env, HOME: home}}, (err, stdout, stderr) => {
      if (stderr) return reject(new Error(stderr));
      try { resolve({ code: err ? err.code : 0, result: JSON.parse(stdout) }); } catch (e) { reject(e); }
    });
  });
  try {
    assert.equal(fs.statSync(socketPath(dataDir)).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(socketPath(dataDir))).mode & 0o777, 0o700);
    const before = await cli('status');
    assert.equal(before.code, 0);
    assert.equal(before.result.state.playCount, 4009);
    assert.equal(before.result.state.accountUid, undefined);
    assert.equal(before.result.state.clientSecret, undefined);
    assert.equal((await cli('select-video','1')).result.error,'no_snapshot');
    const listed = await cli('list-videos');
    assert.equal(listed.code, 0);
    assert.equal(listed.result.complete, true);
    assert.equal(listed.result.works[0].videoId, newId);
    assert.equal(listed.result.works[0].index,1);
    assert.equal(listed.result.works[1].index,2);
    assert.equal((await cli('select-video','3')).result.error,'index_out_of_range');
    for (const invalid of ['0','-1','1.5','99999999999999999999999','abc']) assert.equal((await cli('select-video',invalid)).result.error,'invalid_index');
    listComplete=false;
    const fallback = (await cli('list-videos')).result;
    assert.equal(fallback.complete,true);
    assert.equal(fallback.cached,true);
    assert.equal(fallback.refreshComplete,false);
    assert.deepEqual(fallback.works,listed.result.works);
    assert.equal((await cli('select-video','3')).result.error,'index_out_of_range');
    listComplete=true;
    await cli('list-videos');
    account='other';revision=5;context.worksAccountRevision=5;
    assert.equal((await cli('select-video','1')).result.error,'account_changed');
    account='private';revision=6;context.worksAccountRevision=6;
    await cli('list-videos');
    const staleSelection = await context.saveVideo({videoUrl: newId, worksSelectionRevision: 3});
    assert.equal(staleSelection.stale, true);
    assert.equal(cfg.videoId, oldId);
    const invalid = await cli('set-video', 'https://example.com/video/' + newId);
    assert.equal(invalid.code, 1);
    assert.equal(cfg.videoId, oldId);
    assert.equal(saveCount, 0);
    listComplete=false;
    assert.equal((await cli('list-videos')).result.cached,true);
    const changed = await cli('select-video','1');
    assert.equal(changed.code, 0);
    assert.equal(changed.result.cachedList,true);
    assert.equal(changed.result.refreshed, false);
    assert.equal(changed.result.busy, true);
    assert.equal(changed.result.state.playCount, null);
    assert.equal(changed.result.state.diggCount, null);
    assert.equal(changed.result.state.videoId, newId);
    assert.deepEqual((await cli('trend', 'play')).result.points, []);
    assert.equal(JSON.parse(fs.readFileSync(path.join(acctDir,'works',oldId+'.json'))).history[0].play, 4009);
    assert.equal((await cli('refresh')).result.error, 'busy');
    assert.equal((await cli('trend', 'bogus')).code, 1);
    const restored = await cli('set-video', oldId);
    assert.equal(restored.result.state.playCount, null);
    assert.deepEqual((await cli('trend','play')).result.points.map(p => p.v), [4009]);
    assert.equal(saveCount, 2);
    console.log('PASS: CLI JSON, exit codes, access modes, data allowlist, invalid URL, switch null baseline, archive and restoration, trend isolation, busy');
  } finally {
    server.close();
    // server.close unlinks the socket asynchronously; wait for it before cleanup.
    await new Promise(r => setTimeout(r, 30));
    const off = await cli('status');
    assert.equal(off.code, 1);
    assert.equal(off.result.error, 'app_not_running_or_cli_unavailable');
    fs.rmSync(home, {recursive: true, force: true});
  }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
