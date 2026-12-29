'use strict';

// No cookie values, raw bodies, URLs or exception messages are returned or logged.
// A local core cookie only establishes presence; server authentication is independent.

const CORE_COOKIE_NAMES = new Set(['sessionid', 'sessionid_ss', 'sid_tt']);
const DEFAULT_TIMEOUT_MS = 5000;

function deadlineMs(value) {
  return Number.isFinite(value) && value > 0 ? Math.min(Math.round(value), 60000) : DEFAULT_TIMEOUT_MS;
}

async function withinDeadline(operation, timeoutMs, onTimeout) {
  const controller = new AbortController();
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(() => operation(controller.signal)),
      new Promise(resolve => {
        timer = setTimeout(() => {
          // Settle with the timeout classification before abort-triggered rejection can win.
          resolve(onTimeout);
          controller.abort();
        }, deadlineMs(timeoutMs));
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function probeCookiePresence(getCookies, {timeoutMs = DEFAULT_TIMEOUT_MS} = {}) {
  try {
    return await withinDeadline(async signal => {
      const cookies = await getCookies(signal);
      if (!Array.isArray(cookies)) return 'unknown';
      const now = Date.now() / 1000;
      return cookies.some(c => c && CORE_COOKIE_NAMES.has(c.name) &&
        /(^|\.)douyin\.com$/i.test(String(c.domain || '')) &&
        (c.expirationDate == null || !Number.isFinite(Number(c.expirationDate)) || Number(c.expirationDate) > now))
        ? 'present' : 'absent';
    }, timeoutMs, 'unknown');
  } catch { return 'unknown'; }
}

// Only known first-party login routes, never a substring found in a query or arbitrary page text.
function isExplicitCreatorLoginUrl(value) {
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:') return false;
    if (!['creator.douyin.com','passport.douyin.com','sso.douyin.com'].includes(u.hostname)) return false;
    return /(?:^|\/)(?:login|passport|sso)(?:\/|$)/i.test(u.pathname);
  } catch { return false; }
}

function normalizeUid(value) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return '';
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const s = String(value).trim();
  return /^[0-9A-Za-z_-]{1,128}$/.test(s) && s !== '0' ? s : '';
}

function classifyCreatorError({status, statusCode, error, loginPage, url} = {}) {
  if (loginPage === true || isExplicitCreatorLoginUrl(url) || Number(status) === 401) return 'required';
  if (Number(status) === 403) return 'access_denied';
  if (statusCode != null && (typeof statusCode === 'number' || typeof statusCode === 'string') &&
      String(statusCode).trim() && Number(statusCode) !== 0) return 'platform_error';
  // Compatibility with current sanitized creator work_list classifications.
  const label = typeof error === 'string' ? error.trim().toLowerCase() : '';
  if (label === 'required' || label === 'need_login' || label === 'http 401') return 'required';
  if (label === 'access_denied' || label === 'http 403') return 'access_denied';
  if (label === 'platform_error' || /^status_code\s+\S+$/.test(label)) return 'platform_error';
  if (['timeout','timeouterror','aborterror'].includes(label)) return 'timeout';
  return 'request_failed';
}

const unknown = reason => ({state:'unknown', reason});
const required = reason => ({state:'required', reason});

// No network call here; usable with a response from an injected fetch implementation.
// explicitLoginPage is independently obtained positive UI evidence, not arbitrary body text.
async function classifyCreatorIdentityResponse(response, {expectedUid, explicitLoginPage = false} = {}) {
  if (explicitLoginPage === true) return required('login_page');
  if (!response || typeof response !== 'object') return unknown('invalid_response');
  if (Number(response.status) === 401) return required('http_401');
  if (isExplicitCreatorLoginUrl(response.url)) return required('login_page');
  if (Number(response.status) === 403) return unknown('access_denied');
  if (!response.ok) return unknown('http_error');
  let body;
  try { body = await response.json(); }
  catch { return unknown('invalid_response'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return unknown('invalid_response');
  if (body.status_code != null && Number(body.status_code) !== 0) return unknown('platform_error');
  const user = body.user || body.data?.user || body.data || body;
  const uid = normalizeUid(user && user.uid);
  if (!uid) return unknown('missing_uid');
  if (expectedUid != null && expectedUid !== '' && uid !== normalizeUid(expectedUid)) return unknown('identity_mismatch');
  const name = user.nickname || user.nick_name || user.screen_name;
  return {state:'verified', reason:'identity_verified', uid, nickname:typeof name === 'string' ? name.slice(0, 200) : ''};
}

// fetchUserInfo(signal) should use the same Electron session and pass signal into fetch.
// The absolute deadline includes both fetch and response parsing even if the injected fetch ignores abort.
async function probeCreatorIdentity(fetchUserInfo, {expectedUid, timeoutMs = DEFAULT_TIMEOUT_MS, explicitLoginPage = false} = {}) {
  if (explicitLoginPage === true) return required('login_page');
  try {
    return await withinDeadline(async signal => {
      const response = await fetchUserInfo(signal);
      return classifyCreatorIdentityResponse(response, {expectedUid});
    }, timeoutMs, unknown('timeout'));
  } catch (e) {
    return unknown(e && ['TimeoutError','AbortError'].includes(e.name) ? 'timeout' : 'request_failed');
  }
}

module.exports = { probeCookiePresence, probeCreatorIdentity, classifyCreatorIdentityResponse, classifyCreatorError, isExplicitCreatorLoginUrl };
