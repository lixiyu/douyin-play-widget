'use strict';

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { METRIC_KEYS } = require('./trend');

const MAX_REQUEST = 4096;
const TIMEOUT = 300000;
const socketPath = dataDir => path.join(dataDir, 'cli', 'control.sock');
const own = st => st.uid === process.getuid();

// Explicit allowlist: never return raw config, sessions, account IDs, logs or URLs with tracking parameters.
function safeState(st) {
  if (!st) return null;
  const s = {};
  for (const k of ['videoId', 'title', 'publishedAt', 'playCount', 'playUpdatedAt', 'playSource',
    'diggCount', 'commentCount', 'followerCount', 'collectCount', 'shareCount',
    'ownerType', 'playVisible', 'historyCount', 'nextRefreshAt', 'fetching', 'webLoggedIn']) s[k] = st[k] ?? null;
  s.videoUrl = /^\d+$/.test(String(st.videoId || '')) ? 'https://www.douyin.com/video/' + st.videoId : '';
  s.status = st.status && st.status.kind || 'idle';
  return s;
}

function validVideoUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return false;
  if (/^\d{15,25}$/.test(value)) return true;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && ['douyin.com', 'www.douyin.com', 'v.douyin.com'].includes(u.hostname)
      && !u.username && !u.password && !u.port;
  } catch { return false; }
}

// A CLI-only in-memory snapshot. Never interpret an ordinal as a video ID.
function createCliDispatcher(handlers) {
  let snapshot = null, lastList = 'no_snapshot', seq = 0;
  function accountContext() {
    const s = handlers.getState();
    return { key: String(s.accountUid || '') + ':' + s.worksAccountRevision,
      rev: s.worksAccountRevision, ready: !!(s.webLoggedIn && s.accountUid && !s.worksAccountBusy) };
  }
  return async function dispatch(r) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return {ok:false,error:'invalid_request'};
    if (r.command === 'list-videos') {
      const requestSeq = ++seq, start = accountContext();
      if (!start.ready || (snapshot && snapshot.key !== start.key)) snapshot = null;
      if (!snapshot) lastList = 'list_pending';
      let out;
      try { out = await handlers.listVideos(); }
      catch { out = {ok:false,complete:false,error:'request_failed',pages:0,works:[]}; }
      const end = accountContext();
      if (!start.ready || !end.ready || start.key !== end.key || out.error === 'need_login') {
        if (requestSeq === seq) { snapshot = null; lastList = 'account_changed'; }
        return {ok:false,complete:false,error:out.error || 'account_changed',pages:0,works:[]};
      }
      if (requestSeq !== seq) return {ok:false,complete:false,error:'list_superseded',pages:0,works:[]};
      const works = (Array.isArray(out.works) ? out.works : []).map((w,i) => ({
        index:i+1, videoId:w.videoId, title:w.title, publishedAt:w.publishedAt, videoUrl:w.videoUrl,
      }));
      if (out.ok && out.complete) {
        lastList = 'complete';
        snapshot = {key:start.key, rev:start.rev, works, asOf:new Date().toISOString(), cached:false};
        return {...out, works, cached:false, refreshComplete:true, asOf:snapshot.asOf};
      }
      if (snapshot && snapshot.key === start.key) {
        // Show exactly the old indexed snapshot, never a partially reordered list with old ordinals.
        snapshot.cached = true;
        return {ok:true,complete:true,cached:true,refreshComplete:false,refreshError:out.error || 'incomplete_list',asOf:snapshot.asOf,works:snapshot.works};
      }
      lastList = 'incomplete_list';
      return {...out, works};
    }
    if (r.command === 'select-video') {
      const index = typeof r.index === 'string' && /^[1-9]\d*$/.test(r.index) ? Number(r.index) : NaN;
      if (!Number.isSafeInteger(index) || index < 1) return {ok:false,error:'invalid_index'};
      const ctx = accountContext();
      if (!ctx.ready || (snapshot && snapshot.key !== ctx.key)) {
        snapshot = null;
        lastList = 'account_changed';
        return {ok:false,error:'account_changed'};
      }
      if (!snapshot) return {ok:false,error:lastList === 'complete' ? 'no_snapshot' : lastList};
      const w = snapshot.works[index-1];
      if (!w) return {ok:false,error:'index_out_of_range'};
      if (!validVideoUrl(w.videoUrl)) return {ok:false,error:'invalid_video_url'};
      // Current revision verified again inside the existing save handler before it writes.
      const cachedList = snapshot.cached;
      const result = await handlers.saveVideo({videoUrl:w.videoUrl,worksSelectionRevision:snapshot.rev});
      const state = safeState(handlers.getState());
      if (!result.saved) return {ok:false,error:result.stale?'account_changed':result.archiveError?'archive_error':'invalid_video_url',state};
      return {ok:true,index,cachedList,refreshed:!!result.ok,busy:!!result.busy,state};
    }
    return cliDispatch(r,handlers);
  };
}

async function cliDispatch(r, handlers) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { ok: false, error: 'invalid_request' };
  const state = () => safeState(handlers.getState());
  if (r.command === 'status') return { ok: true, state: state() };
  if (r.command === 'trend') {
    if (!METRIC_KEYS.includes(r.metric)) return { ok: false, error: 'invalid_metric' };
    return { ok: true, ...handlers.getTrend(r.metric) };
  }
  if (r.command === 'set-video') {
    if (!validVideoUrl(r.url)) return { ok: false, error: 'invalid_video_url' };
    const result = await handlers.saveVideo({ videoUrl: r.url });
    if (!result.saved) return { ok: false, error: result.stale ? 'state_changed' : result.archiveError ? 'archive_error' : 'invalid_video_url', state: state() };
    return { ok: true, refreshed: !!result.ok, busy: !!result.busy, state: state() };
  }
  if (r.command === 'refresh') {
    const result = await handlers.refresh();
    return { ok: !!result.ok, ...(result.ok ? {} : { error: result.busy ? 'busy' : 'refresh_failed' }), state: state() };
  }
  return { ok: false, error: 'unknown_command' };
}

function probe(file) {
  return new Promise((resolve, reject) => {
    const client = net.createConnection(file);
    client.once('connect', () => { client.destroy(); resolve(true); });
    client.once('error', e => {
      client.destroy();
      if (e.code === 'ECONNREFUSED' || e.code === 'ENOENT') resolve(false);
      else reject(e);
    });
  });
}

async function startCliServer(dataDir, dispatch) {
  const file = socketPath(dataDir), dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const d = fs.lstatSync(dir);
  if (!d.isDirectory() || !own(d) || (d.mode & 0o077)) throw new Error('insecure_cli_dir');
  if (fs.existsSync(file)) {
    const st = fs.lstatSync(file);
    if (!st.isSocket() || !own(st)) throw new Error('unsafe_cli_path');
    if (await probe(file)) throw new Error('cli_already_running');
    fs.unlinkSync(file);
  }
  const clients = new Set();
  const server = net.createServer(client => {
    clients.add(client);
    client.on('close', () => clients.delete(client));
    client.on('error', () => {});
    client.setTimeout(TIMEOUT, () => client.destroy());
    let data = '', done = false;
    client.setEncoding('utf8');
    client.on('data', async chunk => {
      if (done) return;
      data += chunk;
      if (Buffer.byteLength(data) > MAX_REQUEST) {
        done = true;
        client.end(JSON.stringify({ ok: false, error: 'request_too_large' }) + '\n');
        return;
      }
      const i = data.indexOf('\n');
      if (i < 0) return;
      done = true;
      let response;
      try { response = await dispatch(JSON.parse(data.slice(0, i))); }
      catch { response = { ok: false, error: 'request_failed' }; }
      if (!client.destroyed) client.end(JSON.stringify(response) + '\n');
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(file, () => { server.removeListener('error', reject); resolve(); });
  });
  try { fs.chmodSync(file, 0o600); } catch (e) { server.close(); throw e; }
  server.on('error', () => {});
  return { close() { for (const c of clients) c.destroy(); server.close(); } };
}

module.exports = { socketPath, startCliServer, createCliDispatcher, cliDispatch, safeState, validVideoUrl };
