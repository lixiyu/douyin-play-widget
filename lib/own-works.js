'use strict';

// Self-contained so Electron can run the same tested pagination inside the creator page.
async function collectCreatorWorks(requestPage, options = {}) {
  const works = new Map(), cursors = new Set();
  const deadline = Date.now() + (options.timeoutMs ?? 90000);
  const maxPages = options.maxPages ?? 1000;
  let cursor = '0', pages = 0, invalidItems = false;
  const result = (complete, error, detail) => ({
    ok: complete || works.size > 0, complete, ...(error ? {error} : {}),
    ...(detail ? {detail} : {}), pages, works: [...works.values()].sort((a, b) =>
      String(b.publishedAt || '').localeCompare(String(a.publishedAt || '')) || b.videoId.localeCompare(a.videoId)),
  });
  for (let page = 0; page < maxPages; page++) {
    if (Date.now() >= deadline) return result(false, 'timeout');
    if (cursors.has(cursor)) return result(false, 'cursor_loop');
    cursors.add(cursor);
    let r;
    try { r = await requestPage(cursor, Math.max(1, Math.min(10000, deadline - Date.now()))); }
    catch (e) {
      const known = ['AbortError','TimeoutError','TypeError','ReferenceError','SyntaxError','Error','NetworkError','SecurityError'];
      const kind = known.includes(e && e.name) ? e.name : 'unknown';
      return result(false, ['AbortError','TimeoutError'].includes(kind) ? 'timeout' : 'request_failed', {stage:'fetch', kind});
    }
    if (r.status === 401) return result(false, 'need_login');
    if (r.status === 403) return result(false, 'access_denied', {stage:'http', kind:'403'});
    if (!r.ok) return result(false, 'http_error', {stage:'http', kind:String(r.status)});
    let j;
    try { j = JSON.parse(await r.text()); } catch { return result(false, 'invalid_response', {stage:'json', kind:'parse_error'}); }
    if (!j || (j.status_code != null && Number(j.status_code) !== 0)) return result(false, 'platform_error');
    if (!Array.isArray(j.aweme_list)) return result(false, 'invalid_response');
    pages++;
    for (const it of j.aweme_list) {
      const rawId = it && (it.aweme_id || it.group_id || it.item_id);
      // IDs are long strings on Douyin; never round an unsafe integer.
      if ((typeof rawId !== 'string' && !Number.isSafeInteger(rawId)) || !/^\d{8,25}$/.test(String(rawId))) {
        invalidItems = true;
        continue;
      }
      const videoId = String(rawId);
      if (works.has(videoId)) continue;
      let publishedAt = null;
      const ct = Number(it.create_time);
      if (ct > 1e9 && Number.isFinite(ct)) {
        const date = new Date(ct > 1e12 ? ct : ct * 1000);
        if (Number.isFinite(date.getTime())) publishedAt = date.toISOString();
      }
      const title = String(it.desc || it.caption || it.item_title || '').trim().slice(0, 500);
      works.set(videoId, { videoId, title, publishedAt, videoUrl: 'https://www.douyin.com/video/' + videoId });
    }
    if ([false, 0, '0'].includes(j.has_more)) return result(!invalidItems, invalidItems ? 'invalid_item' : '');
    if (![true, 1, '1'].includes(j.has_more) || j.max_cursor == null || j.max_cursor === '') return result(false, 'invalid_cursor');
    cursor = String(j.max_cursor);
    if (!j.aweme_list.length) return result(false, 'empty_page');
  }
  return result(false, 'page_limit');
}

const CREATOR_ORIGIN = 'https://creator.douyin.com';
const failOwnWorks = (error, detail) => ({ok:false, complete:false, error, ...(detail ? {detail} : {}), pages:0, works:[]});
function errorKind(e) {
  const names = ['AbortError','TimeoutError','TypeError','ReferenceError','SyntaxError','Error','NetworkError','SecurityError'];
  return names.includes(e && e.name) ? e.name : 'unknown';
}
function buildOwnWorksPageScript(origin = CREATOR_ORIGIN) {
  return `(async () => {
    if (location.origin !== ${JSON.stringify(origin)}) return {ok:false,complete:false,error:'page_unavailable',pages:0,works:[]};
    return (${collectCreatorWorks.toString()})(async (cursor, timeout) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout);
      try {
        const r = await fetch('/janus/douyin/creator/pc/work_list?status=0&count=12&max_cursor=' +
          encodeURIComponent(cursor) + '&scene=star_atlas&device_platform=android&creator_pc_work_manage_version=1&aid=1128',
          {credentials:'include', headers:{accept:'application/json, text/plain, */*'}, signal:controller.signal});
        // Consume the body within the same timeout; return only the response data needed for parsing.
        const text = await r.text();
        return {ok:r.ok,status:r.status,text:async()=>text};
      } finally { clearTimeout(timer); }
    });
  })()`;
}

// Preserve any partial pages. Retry a fresh first-page attempt once when navigation/initialization
// has not settled, including transient network failures and renderer execution rejection.
async function executeOwnWorksPage(execute, log, options = {}) {
  const waitMs = options.waitMs ?? 95000;
  const backoff = options.backoff ?? (ms => new Promise(r => setTimeout(r, ms)));
  const retryable = new Set(['request_failed','execution_failed','invalid_response','http_error','page_unavailable']);
  for (let attempt = 1; attempt <= 2; attempt++) {
    let out, timer;
    try {
      out = await Promise.race([execute(), new Promise(r => {
        timer = setTimeout(() => r(failOwnWorks('timeout',{stage:'execute',kind:'deadline'})), waitMs);
      })]);
      if (!out || !Array.isArray(out.works) || typeof out.complete !== 'boolean') out = failOwnWorks('invalid_response',{stage:'execute',kind:'invalid_result'});
    } catch(e) { out = failOwnWorks('execution_failed',{stage:'execute',kind:errorKind(e)}); }
    finally { clearTimeout(timer); }
    // Only fixed categories and page count go to the application's operational log.
    const stage = out.detail && ['fetch','http','json','execute'].includes(out.detail.stage) ? out.detail.stage : 'page';
    const kind = out.detail && /^[A-Za-z0-9_]{1,30}$/.test(out.detail.kind || '') ? out.detail.kind : '-';
    const result = out.complete ? 'complete' : (retryable.has(out.error) || ['timeout','need_login','access_denied','platform_error','cursor_loop','invalid_cursor','empty_page','page_limit','invalid_item'].includes(out.error) ? out.error : 'other');
    log(`own_works attempt=${attempt} stage=${stage} kind=${kind} result=${result} pages=${Number(out.pages)||0}`);
    if (out.complete || out.pages > 0 || !retryable.has(out.error) || attempt === 2) return out;
    await backoff(1200);
  }
}

// Only expose results from the same logged-in account for which the request was started.
// Concurrent requests in the same context share one fetch; nothing persisted or polled.
function createOwnWorksService(getContext, fetchWorks) {
  let pending = null;
  const fail = error => ({ok: false, complete: false, error, pages: 0, works: []});
  return async function listOwnWorks() {
    const start = getContext();
    if (start.busy) return fail('account_changing');
    if (!start.loggedIn) return fail(start.ready ? 'need_login' : 'checking_login');
    if (pending && pending.key === start.key) return pending.promise;
    const job = { key: start.key };
    job.promise = (async () => {
      let data;
      try { data = await fetchWorks(); } catch { data = fail('request_failed'); }
      const end = getContext();
      if (end.busy || start.key !== end.key) return fail('account_changed');
      if (!end.loggedIn) return fail(data.error === 'need_login' ? 'need_login' : 'account_changed');
      // A login challenge during paging is not a safe complete account listing.
      if (data.error === 'need_login') return fail('need_login');
      return data;
    })();
    pending = job;
    try { return await job.promise; }
    finally { if (pending === job) pending = null; }
  };
}
module.exports = { collectCreatorWorks, createOwnWorksService, buildOwnWorksPageScript, executeOwnWorksPage, failOwnWorks, errorKind };
