'use strict';

const { app, BrowserWindow, ipcMain, session, screen, shell, Notification, safeStorage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { HISTORY_LIMIT, normalizeHistory, buildPoint, appendPoint, seriesForMetric, METRIC_KEYS } = require('./lib/trend');
const { crossedMilestones, markCrossed } = require('./lib/milestone');
const { createSessionStore, atomicWriteFile } = require('./lib/secure-store');
const { startCliServer, createCliDispatcher } = require('./lib/cli-control');
const { openCreatorAnalysis, installedBrowsers } = require('./lib/creator-analysis');
const { fitWindowBounds } = require('./lib/window-bounds');
const { probeCookiePresence, probeCreatorIdentity, classifyCreatorError, isExplicitCreatorLoginUrl } = require('./lib/creator-auth');
const { protectScrapeSession, protectScrapeWindow } = require('./lib/scrape-safety');
const { buildOwnWorksPageScript, executeOwnWorksPage, failOwnWorks, errorKind, createOwnWorksService } = require('./lib/own-works');

const DATA_DIR = path.join(os.homedir(), '.douyin-widget');
const LEGACY_CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const STATE_PATH = path.join(DATA_DIR, 'state.json');
const ACCOUNTS_DIR = path.join(DATA_DIR, 'accounts');
// 未登录模式专用的账号目录：不登录也能抓公开数据，数据和登录账号分开存
const GUEST_UID = 'guest';
const isGuestUid = (uid) => sanitizeUid(uid) === GUEST_UID;
const PARTITION = 'persist:douyin';
// 扫码登录用独立临时会话：扫成功前不影响当前账号，中途关窗也不掉登录
const LOGIN_PARTITION = 'persist:douyin-login';
// 默认 UA 带 Electron 会被创作者中心当成不支持的浏览器，必须伪装成 Chrome
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
// 本次启动时间：小窗的“较上次”只跟本次运行内的刷新比较，不跨重启
const SESSION_START = Date.now();
const CARD_W = 320;
const CARD_H = 222;
const CARD_H_EXPANDED = 720;

// ---------------------------------------------------------------- config

// 这个应用只抓数据不播放视频：禁止内嵌页面自动播放音视频，避免抓取/登录窗口突然出声
app.commandLine.appendSwitch('autoplay-policy', 'document-user-activation-required');

// screenshot/test mode uses an isolated profile so it can run beside the real app
if (process.env.WIDGET_SHOT) {
  app.setPath('userData', path.join(os.tmpdir(), 'douyin-widget-shot'));
}

// only one widget instance at a time: a second launch just focuses the existing one
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
}
app.on('second-instance', () => {
  if (win && !win.isDestroyed()) {
    win.show();
    win.focus();
  }
});

const DEFAULT_CFG = {
  videoUrl: '',
  videoId: '',
  title: '',
  publishedAt: '',
  playCount: null,
  playUpdatedAt: 0,
  playSource: '',
  diggCount: null,
  commentCount: null,
  followerCount: null,
  collectCount: null,
  shareCount: null,
  // 作品归属：'' 未判定 / 'self' 自己的作品 / 'other' 他人作品
  ownerType: '',
  authorUid: '',
  // 该账号在列表里显示的昵称（登录成功后写入）
  nickname: '',
  playVisible: true,
  showDigg: true,
  showComment: true,
  showFans: true,
  auto: true,
  refreshMinutes: 10,
  history: [],
  // 专注模式：隐藏数字；汇报方式 every100（每增 100 次）/ hourly（每小时）
  focusMode: false,
  focusReport: 'every100',
  // 当前作品已提醒过的播放里程碑：{ "1000": { at, play } }
  milestonesHit: {},
  // 专注模式汇报基线（按作品隔离）
  focusState: { vid: '', basePlay: null, lastReportPlay: null, lastReportAt: 0 },
  bounds: null,
  openAtLogin: false,
  // 只走网页抓取；不保存任何开放平台密钥/令牌
  sourceMode: 'scrape',
};

// 旧版本曾把开放平台凭证写进配置文件，读取时一律丢弃，之后保存也不会再写回
const LEGACY_SECRET_KEYS = [
  'clientKey',
  'clientSecret',
  'redirectUri',
  'openId',
  'accessToken',
  'accessExpiresAt',
  'refreshToken',
  'refreshExpiresAt',
  'authScope',
  'authAt',
];

function emptyFocusState(videoId) {
  return { vid: String(videoId || ''), basePlay: null, lastReportPlay: null, lastReportAt: 0 };
}

function loadCfgFrom(p) {
  try {
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    const merged = { ...DEFAULT_CFG, ...raw };
    for (const k of LEGACY_SECRET_KEYS) delete merged[k];
    // 官方接口入口已从界面隐藏：旧配置里的 auto/official 也一律按网页抓取运行
    merged.sourceMode = 'scrape';
    // 历史统一成带视频 ID 的结构（旧记录都是当前视频的）
    merged.history = normalizeHistory(raw.history, merged.videoId);
    merged.milestonesHit =
      raw.milestonesHit && typeof raw.milestonesHit === 'object' && !Array.isArray(raw.milestonesHit)
        ? { ...raw.milestonesHit }
        : {};
    merged.focusMode = !!raw.focusMode;
    merged.focusReport = raw.focusReport === 'hourly' ? 'hourly' : 'every100';
    const fsRaw = raw.focusState && typeof raw.focusState === 'object' ? raw.focusState : null;
    const vid = String(merged.videoId || '');
    if (fsRaw && String(fsRaw.vid || '') === vid) {
      const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
      merged.focusState = {
        vid,
        basePlay: num(fsRaw.basePlay),
        lastReportPlay: num(fsRaw.lastReportPlay),
        lastReportAt: Number.isFinite(Number(fsRaw.lastReportAt)) ? Number(fsRaw.lastReportAt) : 0,
      };
    } else {
      merged.focusState = emptyFocusState(vid);
    }
    return merged;
  } catch {
    return { ...DEFAULT_CFG, history: [], milestonesHit: {}, focusState: emptyFocusState('') };
  }
}

function saveCfg() {
  try {
    fs.mkdirSync(acctDir, { recursive: true });
    atomicWriteFile(cfgPath, JSON.stringify(cfg, null, 2));
  } catch (e) {
    console.error('saveCfg failed', e);
  }
  persistGlobalPrefs();
}

let cfg = { ...DEFAULT_CFG };
let activeUid = '';
let acctDir = DATA_DIR;
let cfgPath = LEGACY_CONFIG_PATH;
let appState = { activeUid: '', bounds: null, openAtLogin: false, analysisBrowser: 'default' };

function readAppState() {
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
    return {
      activeUid: sanitizeUid(raw.activeUid),
      bounds: raw.bounds || null,
      openAtLogin: !!raw.openAtLogin,
      analysisBrowser: typeof raw.analysisBrowser === 'string' ? raw.analysisBrowser : 'default',
    };
  } catch {
    return { activeUid: '', bounds: null, openAtLogin: false, analysisBrowser: 'default' };
  }
}

// state.json 存全局的东西：当前激活账号 + 窗口位置/开机自启（跨账号共用）
function persistGlobalPrefs() {
  try {
    appState.activeUid = activeUid;
    if (cfg && cfg.bounds) appState.bounds = cfg.bounds;
    if (cfg) appState.openAtLogin = !!cfg.openAtLogin;
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STATE_PATH, JSON.stringify(appState, null, 2));
  } catch {}
}

function sanitizeUid(uid) {
  return String(uid || '').replace(/[^0-9A-Za-z_-]/g, '');
}

function initStorage() {
  appState = readAppState();
  const uid = sanitizeUid(appState.activeUid);
  if (uid) {
    activeUid = uid;
    acctDir = path.join(ACCOUNTS_DIR, uid);
    cfgPath = path.join(acctDir, 'config.json');
  } else if (fs.existsSync(LEGACY_CONFIG_PATH)) {
    // 旧版单文件配置：保留原路径，首次登录识别出账号后再迁移
    activeUid = '';
    acctDir = DATA_DIR;
    cfgPath = LEGACY_CONFIG_PATH;
  } else {
    // 未登录模式：单独的 guest 目录
    activeUid = GUEST_UID;
    acctDir = path.join(ACCOUNTS_DIR, GUEST_UID);
    cfgPath = path.join(acctDir, 'config.json');
  }
  cfg = loadCfgFrom(cfgPath);
  if (appState.bounds && Number.isFinite(appState.bounds.x)) cfg.bounds = appState.bounds;
  cfg.openAtLogin = !!appState.openAtLogin;
}
initStorage();
let win = null;
let loginWin = null;
let fetching = false;
let loginPoll = null;
let refreshTimer = null;
let nextRefreshAt = 0;
let status = { kind: 'idle', msg: '' };
let lastLog = [];
// 网页抓取的登录账号（用于设置面板显示“已登录：昵称”）
let webAcct = { loggedIn: false, nickname: '', uid: '' };
let webAcctReady = false;
let webAuthState = 'unknown';
// 数据写回保护：换账号/换视频/新一轮刷新都会让旧请求的上下文失效，旧响应直接丢弃
let stateEpoch = 0;
let lastNotice = null;
let focusTimer = null;
let cliServer = null;
let worksAccountRevision = 0;
let worksAccountBusy = 0;
let securityNotices = new Map(); // uid -> { reason, at } 登录凭据解密失败等（原文件已保留）
let encryptionWarned = false;

// ---------------------------------------------------------------- helpers

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function setStatus(kind, msg) {
  status = { kind, msg: msg || '' };
  pushState();
}

function publicState() {
  return {
    videoId: cfg.videoId,
    videoUrl: cfg.videoUrl,
    title: cfg.title,
    publishedAt: cfg.publishedAt,
    playCount: cfg.playCount,
    playUpdatedAt: cfg.playUpdatedAt,
    playSource: cfg.playSource,
    diggCount: cfg.diggCount,
    commentCount: cfg.commentCount,
    followerCount: cfg.followerCount,
    collectCount: cfg.collectCount,
    shareCount: cfg.shareCount,
    ownerType: cfg.ownerType || '',
    playVisible: cfg.playVisible !== false,
    showDigg: cfg.showDigg !== false,
    showComment: cfg.showComment !== false,
    showFans: cfg.showFans !== false,
    auto: cfg.auto,
    refreshMinutes: cfg.refreshMinutes,
    history: cfg.history.slice(-12),
    historyCount: cfg.history.length,
    sessionStart: SESSION_START,
    openAtLogin: !!cfg.openAtLogin,
    analysisBrowser: appState.analysisBrowser || 'default',
    analysisBrowsers: installedBrowsers().map(({id,label})=>({id,label})),
    // 身份与安全提示（渲染端用来隔离趋势数据、显示凭据问题）
    accountUid: activeUid,
    worksAccountRevision,
    worksAccountBusy: worksAccountBusy > 0,
    focusMode: !!cfg.focusMode,
    focusReport: cfg.focusReport === 'hourly' ? 'hourly' : 'every100',
    encryptionAvailable: sessionStoreReady(),
    securityWarning: currentSecurityWarning(),
    status,
    nextRefreshAt,
    fetching,
    // 网页抓取登录态
    webAcctReady,
    webAuthState,
    webLoggedIn: webAcct.loggedIn,
    webNickname: webAcct.nickname,
    // 官方接口已弃用，不再持有任何凭证
    sourceMode: 'scrape',
    clientKey: '',
    hasSecret: false,
    redirectUri: '',
    authorized: false,
    openId: '',
    authExpiresAt: 0,
    authScope: '',
  };
}

function pushState() {
  if (win && !win.isDestroyed()) {
    win.webContents.send('state', publicState());
  }
}

async function duringAccountChange(fn) {
  worksAccountBusy++;
  worksAccountRevision++;
  pushState();
  try { return await fn(); }
  finally {
    worksAccountBusy--;
    worksAccountRevision++;
    pushState();
  }
}

function writeLog(lines) {
  try {
    fs.mkdirSync(acctDir, { recursive: true });
    fs.writeFileSync(path.join(acctDir, 'last-fetch.log'), lines.join('\n'));
  } catch {}
}

// 抓取历史：一行一条摘要，追加写；超过 200KB 自动裁掉前半段（仍保留上千条）
// 日志跟着账号目录走：accounts/<uid>/fetch-history.log
const APP_LOG = path.join(DATA_DIR, 'app.log');
const HISTORY_MAX = 200 * 1024;
const APP_MAX = 50 * 1024;

function logHistory(line) {
  appendCapped(path.join(acctDir, 'fetch-history.log'), `${new Date().toISOString()} ${line}`, HISTORY_MAX);
}

function logApp(line) {
  appendCapped(APP_LOG, `${new Date().toISOString()} ${line}`, APP_MAX);
}

const { extractVideoId, scanForVideo, scanAwemeDetail } = require('./lib/scan');
const { appendCapped } = require('./lib/log');

// ---------------------------------------------------------------- video id parsing

async function resolveShortLink(input) {
  const m = String(input || '').match(/https?:\/\/[^\s，。！？、"'<>]+/);
  if (!m) return input;
  const url = m[0];
  const direct = extractVideoId(url);
  if (direct) return url;
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(12000),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
    });
    return res.url || url;
  } catch (e) {
    return url;
  }
}

// ---------------------------------------------------------------- login

async function cookiePresence(ses) {
  const current = ses || session.fromPartition(PARTITION);
  return probeCookiePresence(() => current.cookies.get({}));
}

async function hasLogin(ses) {
  return (await cookiePresence(ses)) === 'present';
}

async function probeWebUserInfo(ses, expectedUid) {
  const current = ses || session.fromPartition(PARTITION);
  return probeCreatorIdentity(signal => current.fetch('https://creator.douyin.com/web/api/media/user/info/', {
    method: 'GET', signal,
    headers: { accept: 'application/json', referer: 'https://creator.douyin.com/', 'User-Agent': UA },
  }), { expectedUid });
}

// 扫码窗口仍使用原有信息接口；错误只影响当前验证，不删除保存的凭据。
async function fetchWebUserInfo(ses) {
  const result = await probeWebUserInfo(ses);
  return result.state === 'verified' ? {uid:result.uid, nickname:result.nickname} : null;
}

// 把旧版单文件配置搬到 accounts/<uid>/（首次拿到 uid 时迁移一次）
function migrateLegacyToAccount(uid) {
  const id = sanitizeUid(uid);
  if (!id) return;
  const dir = path.join(ACCOUNTS_DIR, id);
  try {
    fs.mkdirSync(dir, { recursive: true });
    if (cfgPath === LEGACY_CONFIG_PATH && fs.existsSync(LEGACY_CONFIG_PATH)) {
      fs.renameSync(LEGACY_CONFIG_PATH, path.join(dir, 'config.json'));
    }
    for (const f of ['last-fetch.log', 'fetch-history.log']) {
      const old = path.join(DATA_DIR, f);
      if (fs.existsSync(old) && !fs.existsSync(path.join(dir, f))) fs.renameSync(old, path.join(dir, f));
    }
  } catch {}
  activeUid = id;
  acctDir = dir;
  cfgPath = path.join(dir, 'config.json');
  logApp(`migrate legacy config -> accounts/${id}`);
  persistGlobalPrefs();
  saveCfg();
}

// 切换账号数据目录：旧账号配置留在自己的文件夹里，新账号没有配置就新建一份
// 切到 guest（未登录模式）时会清掉运行时登录态，但各账号的 session.json 保留，切回免扫码
const VIDEO_CARRY_KEYS = [
  'videoUrl',
  'videoId',
  'title',
  'publishedAt',
  'playCount',
  'playUpdatedAt',
  'playSource',
  'diggCount',
  'commentCount',
  'followerCount',
  'collectCount',
  'shareCount',
  'ownerType',
  'authorUid',
  'playVisible',
];
async function switchAccount(uid) {
  const id = sanitizeUid(uid);
  if (!id) return;
  const targetDir = path.join(ACCOUNTS_DIR, id);
  if (id === activeUid && acctDir === targetDir) return;
  const prevCfg = cfg;
  const prevWasGuest = isGuestUid(activeUid);
  // 只有切到未登录模式时会清掉主分区 cookie，这时才需要按旧 activeUid 把当前登录态存下来；
  // 其余换号场景主分区 cookie 已经由登录/切换流程换成新账号的，这里不能再按旧 activeUid 存，
  // 否则会把新账号的 cookie 写到旧账号的 session.json 里（导致切回旧账号时判定失效）
  if (isGuestUid(id) && activeUid && !prevWasGuest) {
    await saveSession(activeUid, session.fromPartition(PARTITION));
  }
  saveCfg();
  const keep = {
    bounds: appState.bounds || cfg.bounds || null,
    openAtLogin: !!cfg.openAtLogin,
    showDigg: cfg.showDigg,
    showComment: cfg.showComment,
    showFans: cfg.showFans,
    auto: cfg.auto,
    refreshMinutes: cfg.refreshMinutes,
  };
  activeUid = id;
  acctDir = targetDir;
  cfgPath = path.join(acctDir, 'config.json');
  // 账号切换后，之前发出但还没回来的抓取请求一律作废
  stateEpoch++;
  worksAccountRevision++;
  if (isGuestUid(id)) {
    try {
      await session.fromPartition(PARTITION).clearStorageData({
        storages: ['cookies', 'localstorage', 'indexdb', 'cachestorage', 'serviceworkers', 'websql'],
      });
    } catch {}
    webAcct = { loggedIn: false, nickname: '', uid: '' };
    webAuthState = 'guest';
    webAcctReady = true;
  }
  const existed = fs.existsSync(cfgPath);
  cfg = loadCfgFrom(cfgPath);
  if (!existed) {
    cfg.showDigg = keep.showDigg;
    cfg.showComment = keep.showComment;
    cfg.showFans = keep.showFans;
    cfg.auto = keep.auto;
    cfg.refreshMinutes = keep.refreshMinutes;
  }
  // 从「未登录模式」登录账号：新账号还没设视频的话，把未登录时看的视频带过去
  if (prevWasGuest && prevCfg.videoId && !cfg.videoId) {
    for (const k of VIDEO_CARRY_KEYS) cfg[k] = prevCfg[k];
    cfg.history = Array.isArray(prevCfg.history) ? prevCfg.history.slice() : [];
  }
  cfg.bounds = keep.bounds;
  cfg.openAtLogin = keep.openAtLogin;
  appState.activeUid = id;
  persistGlobalPrefs();
  saveCfg();
  logApp(`account switch uid=${id} existed=${existed} guest=${isGuestUid(id)}`);
  scheduleRefresh();
  pushState();
}

// ---------------------------------------------------------------- 记住每个账号的登录态
// 登录凭据用 Electron safeStorage 加密另存为 accounts/<uid>/session.enc（权限 600）；
// 旧的明文 session.json 会原子迁移并删除旧明文。加密不可用时不写明文；解密失败时原文件保留不动。
let sessionStore = null;

function safeStorageAdapter() {
  // 仅用于离线排查/测试模拟系统加密不可用
  if (process.env.DOUYIN_WIDGET_DISABLE_SAFE_STORAGE === '1') return null;
  return safeStorage;
}

function getSessionStore() {
  if (!sessionStore) {
    sessionStore = createSessionStore({
      safeStorage: safeStorageAdapter(),
      log: (m) => logApp(m),
      nowIso: () => new Date().toISOString(),
    });
  }
  return sessionStore;
}

function sessionStoreReady() {
  return getSessionStore().encryptionAvailable();
}

function accountDirOf(uid) {
  return path.join(ACCOUNTS_DIR, sanitizeUid(uid));
}

function accountLabel(uid) {
  try {
    const c = loadCfgFrom(path.join(ACCOUNTS_DIR, sanitizeUid(uid), 'config.json'));
    if (c.nickname) return `「${c.nickname}」`;
  } catch {}
  return `（${String(uid).slice(-4)}）`;
}

function currentSecurityWarning() {
  const parts = [];
  if (!sessionStoreReady()) {
    parts.push('系统加密当前不可用：登录信息不会保存到本机，本次登录只在本次运行有效');
  }
  const bad = [...securityNotices.keys()].filter((uid) => !isGuestUid(uid));
  if (bad.length) {
    const names = bad.slice(0, 2).map((uid) => accountLabel(uid));
    parts.push(
      `账号${names.join('、')}${bad.length > 2 ? `等 ${bad.length} 个` : ''}的登录信息无法读取，原文件已原样保留；请重新扫码登录`
    );
  }
  return parts.join('；');
}

function recordSessionIssue(uid, reason) {
  const id = sanitizeUid(uid);
  if (!id || isGuestUid(id)) return;
  const prev = securityNotices.get(id);
  if (prev && prev.reason === reason) return;
  securityNotices.set(id, { reason, at: Date.now() });
  logApp(`session unreadable uid=${id} reason=${reason} → original file kept`);
  pushState();
  emitNotice({
    kind: 'security',
    title: '登录信息无法读取',
    body: `账号${accountLabel(id)}的登录信息无法读取，原文件已保留，请重新扫码登录`,
    alwaysWindow: true,
  });
}

function isDouyinCookie(c) {
  return /(^|\.)douyin\.com$/.test(String((c && c.domain) || '').replace(/^\./, '.'));
}

function slimCookie(c) {
  const o = {
    name: c.name,
    value: c.value,
    domain: c.domain,
    path: c.path || '/',
    secure: !!c.secure,
    httpOnly: !!c.httpOnly,
  };
  if (!c.session && c.expirationDate) o.expirationDate = c.expirationDate;
  if (c.sameSite && c.sameSite !== 'unspecified') o.sameSite = c.sameSite;
  return o;
}

async function applyCookies(ses, cookies) {
  let n = 0;
  for (const c of cookies || []) {
    const host = String(c.domain || '').replace(/^\./, '');
    if (!host) continue;
    const url = `${c.secure ? 'https' : 'http'}://${host}${c.path || '/'}`;
    try {
      await ses.cookies.set({ url, ...c });
      n++;
    } catch {}
  }
  return n;
}

// 把某个会话里的抖音 cookie 加密存到对应账号目录；没有核心登录 cookie 就不写
async function saveSession(uid, ses) {
  const id = sanitizeUid(uid);
  if (!id || isGuestUid(id)) return false;
  try {
    const s = ses || session.fromPartition(PARTITION);
    const cookies = (await s.cookies.get({})).filter(isDouyinCookie).map(slimCookie);
    if (!cookies.some((c) => c.name === 'sessionid' || c.name === 'sessionid_ss' || c.name === 'sid_tt')) {
      return false;
    }
    const dir = path.join(ACCOUNTS_DIR, id);
    fs.mkdirSync(dir, { recursive: true });
    const r = getSessionStore().save(dir, { uid: id, savedAt: new Date().toISOString(), cookies });
    if (!r.ok) {
      logApp(`session save failed uid=${id} reason=${r.reason} (no plaintext fallback)`);
      if (r.reason === 'encryption_unavailable' && !encryptionWarned) {
        encryptionWarned = true;
        pushState();
      }
      return false;
    }
    securityNotices.delete(id);
    if (r.backedUp) logApp(`session saved uid=${id} (unreadable old file backed up)`);
    return true;
  } catch (e) {
    logApp(`session save error uid=${id} ${String((e && e.message) || e)}`);
    return false;
  }
}

// 读登录凭据；加密不可用/解密失败都会返回状态，失败时绝不改动原文件
function loadSessionInfo(uid) {
  const id = sanitizeUid(uid);
  if (!id || isGuestUid(id)) return { status: 'missing' };
  const dir = path.join(ACCOUNTS_DIR, id);
  const st = getSessionStore();
  let r = st.load(dir);
  if (r.ok && r.legacy && st.encryptionAvailable()) {
    const mig = st.migrateLegacy(dir);
    if (mig.ok && mig.migrated) {
      logApp(`session migrated to encrypted uid=${id}`);
      const r2 = st.load(dir);
      if (r2.ok) r = r2;
    } else if (!mig.ok) {
      logApp(`session migration skipped uid=${id} reason=${mig.reason}`);
      if (mig.reason !== 'encryption_unavailable') {
        recordSessionIssue(id, mig.reason);
        return { status: mig.reason, protected: true };
      }
    }
  }
  if (r.ok) {
    const p = r.payload || {};
    const cookies = Array.isArray(p.cookies) ? p.cookies : [];
    if (!cookies.length) return { status: 'missing' };
    securityNotices.delete(id);
    return {
      status: r.encrypted ? 'ok' : 'legacy',
      savedAt: p.savedAt || '',
      cookies,
      encrypted: !!r.encrypted,
    };
  }
  if (r.reason === 'missing') return { status: 'missing' };
  if (r.reason === 'encryption_unavailable') return { status: 'encryption_unavailable' };
  recordSessionIssue(id, r.reason);
  return { status: r.reason, protected: true };
}

function loadSession(uid) {
  const info = loadSessionInfo(uid);
  if (info.status === 'ok' || info.status === 'legacy') {
    return { savedAt: info.savedAt || '', cookies: info.cookies };
  }
  return null;
}

// 本地判断记住的登录态是否还在有效期内（核心 cookie 存在且未过期）；过期的顺手清掉
function sessionLooksValid(uid) {
  const info = loadSessionInfo(uid);
  if (info.status !== 'ok' && info.status !== 'legacy') return false;
  const core = info.cookies.filter((c) => c.name === 'sessionid' || c.name === 'sessionid_ss' || c.name === 'sid_tt');
  if (!core.length) return false;
  const now = Date.now() / 1000;
  if (core.every((c) => c.expirationDate && Number(c.expirationDate) < now + 60)) {
    removeSessionFiles(uid);
    logApp(`session expired locally uid=${uid} → removed`);
    return false;
  }
  return true;
}

function removeSessionFiles(uid) {
  const id = sanitizeUid(uid);
  if (!id || isGuestUid(id)) return 0;
  const removed = getSessionStore().remove(accountDirOf(id));
  securityNotices.delete(id);
  return removed.length;
}

// 启动时迁移所有旧明文凭据并检查加密文件能否解开（只读校验，不改原文件）
function migrateAllSessions() {
  let names = [];
  try {
    names = fs.readdirSync(ACCOUNTS_DIR);
  } catch {
    return;
  }
  const st = getSessionStore();
  if (!st.encryptionAvailable()) {
    logApp('safeStorage unavailable → encrypted credential storage disabled; plaintext will not be written');
  }
  for (const name of names) {
    const uid = sanitizeUid(name);
    if (!uid || uid !== name || isGuestUid(uid)) continue;
    const dir = path.join(ACCOUNTS_DIR, uid);
    try {
      if (!fs.statSync(dir).isDirectory()) continue;
    } catch {
      continue;
    }
    if (st.hasLegacy(dir)) {
      const mig = st.migrateLegacy(dir);
      if (mig.ok && mig.migrated) logApp(`session migrated uid=${uid} → session.enc`);
      else if (!mig.ok && mig.reason === 'encryption_unavailable') {
        logApp(`session migration postponed uid=${uid} reason=encryption_unavailable`);
      } else if (!mig.ok) {
        recordSessionIssue(uid, mig.reason);
      }
    }
    // 加密凭据按需读取：打开/切换账号时仍由 loadSessionInfo 检查，避免每次启动挨个解密。
  }
}

// 设置面板「切换账号」列表：只显示登录 cookie 有效的账号（未登录模式不进列表）
function listKnownAccounts() {
  const out = [];
  let names = [];
  try {
    names = fs.readdirSync(ACCOUNTS_DIR);
  } catch {}
  for (const name of names) {
    const uid = sanitizeUid(name);
    if (!uid || uid !== name || isGuestUid(uid)) continue;
    const dir = path.join(ACCOUNTS_DIR, uid);
    try {
      if (!fs.statSync(dir).isDirectory()) continue;
    } catch {
      continue;
    }
    // 没有有效登录 cookie 的账号不进列表（退出登录后就消失了，下次扫码才回来）
    if (!sessionLooksValid(uid)) continue;
    const c = loadCfgFrom(path.join(dir, 'config.json'));
    const sess = loadSession(uid);
    const nick = c.nickname || (uid === activeUid && webAcct.uid === uid ? webAcct.nickname : '') || '';
    out.push({
      uid,
      nickname: nick,
      hasSession: true,
      savedAt: sess ? sess.savedAt : '',
      active: uid === activeUid,
    });
  }
  out.sort((a, b) => Number(b.active) - Number(a.active));
  return out;
}

// 直接切到已记住登录态的账号：先在临时内存分区验证 cookie 还有效，再替换主分区 cookie
async function switchToAccount(rawUid) {
  const uid = sanitizeUid(rawUid);
  if (!uid) return { ok: false, error: 'bad uid' };
  const mainSes = session.fromPartition(PARTITION);
  if (isGuestUid(uid)) {
    await switchAccount(uid);
    scheduleRefresh();
    refreshNow();
    return { ok: true };
  }
  if (uid === activeUid && (await hasLogin(mainSes))) {
    webAcctReady = true;
    pushState();
    return { ok: true, already: true };
  }
  const loaded = loadSessionInfo(uid);
  const saved =
    loaded.status === 'ok' || loaded.status === 'legacy'
      ? { savedAt: loaded.savedAt || '', cookies: loaded.cookies }
      : null;
  if (!saved) {
    return {
      ok: false,
      needScan: true,
      decryptFailed: !!loaded.protected,
      encryptionUnavailable: loaded.status === 'encryption_unavailable',
    };
  }

  const verifySes = session.fromPartition('douyin-verify-' + Date.now());
  try {
    await applyCookies(verifySes, saved.cookies);
    const presence = await cookiePresence(verifySes);
    const result = presence === 'present' ? await probeWebUserInfo(verifySes, uid)
      : { state: presence === 'absent' ? 'required' : 'unknown' };
    if (result.state !== 'verified') {
      // 网络或平台异常不等于凭据失效；保留原账号和历史，不替换主分区。
      logApp(`switch account verification=${result.state}`);
      return { ok: false, needScan: result.state === 'required', error: result.state === 'required' ? 'need_login' : 'verification_unknown' };
    }
    const info = {uid:result.uid, nickname:result.nickname};
    if (activeUid) await saveSession(activeUid, mainSes);
    try {
      await mainSes.clearStorageData({
        storages: ['cookies', 'localstorage', 'indexdb', 'cachestorage', 'serviceworkers', 'websql'],
      });
    } catch {}
    const n = await applyCookies(mainSes, saved.cookies);
    logApp(`switch account uid=${uid} cookies=${n}`);
    await onLoggedInAccount(info);
    scheduleRefresh();
    refreshNow();
    return { ok: true };
  } catch (e) {
    logApp(`switch account failed uid=${uid} ${String((e && e.message) || e)}`);
    return { ok: false, error: String((e && e.message) || e) };
  } finally {
    try {
      await verifySes.clearStorageData();
    } catch {}
  }
}

async function openLoginWindow() {
  if (loginWin && !loginWin.isDestroyed()) {
    loginWin.focus();
    return;
  }
  const loginSes = session.fromPartition(LOGIN_PARTITION);
  try {
    await loginSes.clearStorageData({
      storages: ['cookies', 'localstorage', 'indexdb', 'cachestorage', 'serviceworkers', 'websql'],
    });
  } catch {}
  // 1020 宽度会裁掉登录卡片右侧，1180x820 能完整显示扫码区和验证码区
  loginWin = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 900,
    minHeight: 640,
    title: '扫码登录抖音创作者中心（完成后自动关闭）',
    alwaysOnTop: true,
    webPreferences: {
      partition: LOGIN_PARTITION,
      contextIsolation: true,
    },
  });
  try {
    loginWin.center();
  } catch {}
  loginWin.webContents.setAudioMuted(true);
  loginWin.loadURL('https://creator.douyin.com/').catch(() => {});
  loginWin.on('closed', () => {
    loginWin = null;
    stopLoginPoll();
    // 没扫成功就关窗：清掉临时登录态，当前账号不受影响
    try {
      loginSes.clearStorageData({
        storages: ['cookies', 'localstorage', 'indexdb', 'cachestorage', 'serviceworkers', 'websql'],
      });
    } catch {}
  });
  startLoginPoll();
}

function stopLoginPoll() {
  if (loginPoll) {
    clearInterval(loginPoll);
    loginPoll = null;
  }
}

function startLoginPoll() {
  stopLoginPoll();
  let busy = false;
  loginPoll = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const loginSes = session.fromPartition(LOGIN_PARTITION);
      if (await hasLogin(loginSes)) {
        const info = await fetchWebUserInfo(loginSes);
        if (info && info.uid && loginWin && !loginWin.isDestroyed()) {
          stopLoginPoll();
          await duringAccountChange(() => finishTempLogin(loginSes, info));
        }
      }
    } catch (e) {
      logApp(`login poll error ${String((e && e.message) || e)}`);
    } finally {
      busy = false;
    }
  }, 1500);
}

// 临时分区扫码成功：取账号信息 → 把 cookie 搬到主分区 → 切换账号目录 → 刷新
async function finishTempLogin(loginSes, info) {
  // 不以 Cookie 存在推断扫码已完成；必须确认身份后才替换主分区。
  if (!info || !info.uid) return;
  let copied = 0;
  try {
    const mainSes = session.fromPartition(PARTITION);
    const tempCookies = (await loginSes.cookies.get({})).filter((c) =>
      /(^|\.)douyin\.com$/.test(String(c.domain || '').replace(/^\./, '.'))
    );
    if (tempCookies.length) {
      // 先把当前账号的登录态记下来，再换成新账号的
      if (activeUid) await saveSession(activeUid, mainSes);
      try {
        await mainSes.clearStorageData({ storages: ['cookies'] });
      } catch {}
      copied = await applyCookies(mainSes, tempCookies.map(slimCookie));
    }
  } catch (e) {
    logApp(`cookie copy error ${String((e && e.message) || e)}`);
  }
  if (!copied) {
    logApp('login copy not completed');
    if (loginWin && !loginWin.isDestroyed()) startLoginPoll();
    return;
  }
  const winRef = loginWin;
  if (winRef && !winRef.isDestroyed()) winRef.close();
  try {
    await loginSes.clearStorageData({
      storages: ['cookies', 'localstorage', 'indexdb', 'cachestorage', 'serviceworkers', 'websql'],
    });
  } catch {}
  logApp(`login ok uid=${info && info.uid ? info.uid : '?'} cookies=${copied}`);
  if (info && info.uid) {
    await onLoggedInAccount(info);
    await saveSession(info.uid);
  } else {
    await refreshWebAccount({ force: true });
  }
  scheduleRefresh();
  refreshNow();
}

// 已登录账号与当前数据目录对齐：首次迁移 / 换号切换 / 同号刷新昵称
async function onLoggedInAccount(info) {
  const uid = sanitizeUid(info && info.uid);
  const nick = (info && info.nickname) || '';
  if (!uid) {
    webAcct = { loggedIn: true, nickname: nick || webAcct.nickname, uid: webAcct.uid || '' };
    webAuthState = 'unknown';
    webAcctReady = true;
    pushState();
    return;
  }
  const isLegacy = !activeUid && cfgPath === LEGACY_CONFIG_PATH && fs.existsSync(LEGACY_CONFIG_PATH);
  if (isLegacy) {
    await migrateLegacyToAccount(uid);
  } else if (uid !== activeUid) {
    await switchAccount(uid);
  }
  webAcct = { loggedIn: true, nickname: nick, uid };
  webAuthState = 'verified';
  webAcctReady = true;
  if (nick && cfg.nickname !== nick) {
    cfg.nickname = nick;
    saveCfg();
  }
  pushState();
}

function setCreatorAuthState(value, cookiePresent) {
  const named = activeUid && !isGuestUid(activeUid);
  const nickname = named ? (webAcct.nickname || cfg.nickname || '') : '';
  webAuthState = value;
  webAcct = {
    loggedIn: value === 'verified' || (value === 'unknown' && !!cookiePresent),
    uid: named ? activeUid : '',
    nickname,
  };
  webAcctReady = true;
  pushState();
}

async function refreshWebAccount(opts = {}) {
  const revision = worksAccountRevision;
  const uid = activeUid;
  const named = uid && !isGuestUid(uid);
  const ses = session.fromPartition(PARTITION);
  const present = await cookiePresence(ses);
  if (revision !== worksAccountRevision || uid !== activeUid || worksAccountBusy) return webAcct;
  if (present === 'absent') {
    setCreatorAuthState(named ? 'required' : 'guest', false);
    return webAcct;
  }
  if (present === 'unknown') {
    setCreatorAuthState('unknown', webAcct.loggedIn);
    return webAcct;
  }
  if (!opts.force && webAuthState === 'verified' && named && webAcct.uid === uid) return webAcct;
  const result = await probeWebUserInfo(ses, named ? uid : undefined);
  if (revision !== worksAccountRevision || uid !== activeUid || worksAccountBusy) return webAcct;
  logApp('creator login verification: ' + result.state + ' reason=' + result.reason);
  if (result.state === 'verified') {
    await onLoggedInAccount({uid:result.uid,nickname:result.nickname});
  } else {
    // 本地有 Cookie 只代表可能可以抓取，不代表服务端确认已登录。
    // 身份不匹配时绝不借用另一账号的会话来抓当前作品。
    setCreatorAuthState(result.state, result.state === 'unknown' && result.reason !== 'identity_mismatch');
  }
  return webAcct;
}

async function noteCreatorFailure(kind, stillCurrent = () => true) {
  if (!stillCurrent() || worksAccountBusy) return;
  if (kind === 'required') setCreatorAuthState('required', false);
  else if (kind === 'access_denied' || kind === 'platform_error') await refreshWebAccount({force:true});
}

// 隐藏抓取窗口只为取数据，不应唤起外部应用或产生额外网页窗口。
function guardScrapeWindow(w) {
  protectScrapeWindow(w, logApp);
}

// 在创作者中心页面上下文里执行：直接调「内容管理 → 作品」列表接口，拿到自己作品（含目标视频）的播放量
// 同源请求自带 cookie，接口不需要签名参数；按 max_cursor 分页找目标视频
const pageWorkListScript = `async function (videoId) {
  const out = { found: null, pages: 0, items: 0, needLogin: false };
  try {
    let cursor = 0;
    const seen = new Set();
    const deadline = Date.now() + 60000;
    for (let page = 0; page < 1000 && Date.now() < deadline; page++) {
      if (seen.has(String(cursor))) { out.error = 'cursor loop'; break; }
      seen.add(String(cursor));
      const url =
        '/janus/douyin/creator/pc/work_list?status=0&count=12&max_cursor=' +
        encodeURIComponent(String(cursor)) +
        '&scene=star_atlas&device_platform=android&creator_pc_work_manage_version=1&aid=1128';
      const r = await fetch(url, {
        credentials: 'include',
        signal: AbortSignal.timeout(Math.max(1, Math.min(10000, deadline - Date.now()))),
        headers: { accept: 'application/json, text/plain, */*' },
      });
      if (r.status === 401) {
        out.needLogin = true;
        out.error = 'need_login';
        break;
      }
      if (r.status === 403) { out.error = 'access_denied'; break; }
      if (!r.ok) {
        out.error = 'http ' + r.status;
        break;
      }
      const text = await r.text();
      let j;
      try {
        j = JSON.parse(text);
      } catch (e) {
        out.error = 'invalid_response';
        break;
      }
      if (j.status_code && j.status_code !== 0) {
        out.error = 'platform_error';
        break;
      }
      if (!Array.isArray(j.aweme_list)) { out.error = 'invalid response'; break; }
      const list = j.aweme_list;
      out.pages++;
      out.items += list.length;
      const it = list.find(
        (x) =>
          x &&
          (String(x.aweme_id) === videoId ||
            String(x.group_id || '') === videoId ||
            String(x.item_id || '') === videoId)
      );
      if (it) {
        const st = it.statistics || {};
        let play = st.play_count;
        if (typeof play === 'string' && /^\\d+$/.test(play)) play = Number(play);
        if (typeof play !== 'number' || !isFinite(play)) play = null;
        const ct = Number(it.create_time) > 1e9 ? Number(it.create_time) : null;
        const num = (v) => {
          if (typeof v === 'string' && /^\\d+$/.test(v)) v = Number(v);
          return typeof v === 'number' && isFinite(v) ? v : null;
        };
        out.found = {
          play: play,
          createTime: ct,
          title: String(it.desc || it.caption || it.item_title || '').trim() || null,
          digg: num(st.digg_count),
          comment: num(st.comment_count),
          follower: num(it.author && it.author.follower_count),
        };
        break;
      }
      if ([false, 0, '0'].includes(j.has_more)) { out.exhausted = true; break; }
      if (![true, 1, '1'].includes(j.has_more) || j.max_cursor == null || j.max_cursor === '' || !list.length) { out.error = 'invalid cursor'; break; }
      cursor = j.max_cursor;
    }
  } catch (e) {
    out.error = String(e);
  }
  return out;
}`;

async function fetchCreatorWork(videoId) {
  const w = new BrowserWindow({
    show: false,
    width: 1360,
    height: 900,
    webPreferences: {
      partition: PARTITION,
      backgroundThrottling: false,
      contextIsolation: true,
      sandbox: false,
    },
  });
  guardScrapeWindow(w);
    w.webContents.setAudioMuted(true);
  w.webContents.setUserAgent(UA);
  const started = Date.now();
  try {
    w.loadURL('https://creator.douyin.com/creator-micro/content/manage').catch(() => {});
    await Promise.race([
      new Promise((resolve) => w.webContents.once('dom-ready', resolve)),
      sleep(10000),
    ]);
    let finalUrl = '';
    try {
      finalUrl = w.webContents.getURL();
    } catch {}
    lastLog.push('== creator manage (' + (Date.now() - started) + 'ms) ' + finalUrl);
    try {
      writeLog(lastLog);
    } catch {}
    if (isExplicitCreatorLoginUrl(finalUrl)) {
      return { play: null, createTime: null, title: null, source: '', needLogin: true, error: 'need_login' };
    }

    if (!finalUrl.startsWith('https://creator.douyin.com/')) return {play:null,createTime:null,title:null,source:'',error:'page_unavailable'};
    let out = null;
    for (let i = 0; i < 2; i++) {
      try {
        out = await Promise.race([
          w.webContents.executeJavaScript(`(${pageWorkListScript})(${JSON.stringify(videoId)})`),
          sleep(65000).then(() => ({ error: 'timeout' })),
        ]);
      } catch (e) {
        out = { error: String((e && e.message) || e) };
      }
      if (out && (out.found || out.needLogin || out.pages > 0 || ['timeout','access_denied','platform_error'].includes(out.error))) break;
      lastLog.push('   work_list retry ' + i + ': ' + JSON.stringify(out));
      await sleep(1200);
    }
    if (out && out.found) {
      const f = out.found;
      lastLog.push(
        '== work_list pages=' + out.pages + ' items=' + out.items + ' play=' + f.play + ' createTime=' + f.createTime
      );
      return {
        play: f.play,
        createTime: f.createTime,
        title: f.title,
        digg: f.digg != null ? f.digg : null,
        comment: f.comment != null ? f.comment : null,
        follower: f.follower != null ? f.follower : null,
        source: 'https://creator.douyin.com/janus/douyin/creator/pc/work_list',
        needLogin: false,
      };
    }
    lastLog.push('== work_list no match: ' + JSON.stringify(out));
    return {
      play: null,
      createTime: null,
      title: null,
      source: '',
      needLogin: !!(out && out.needLogin),
      error: out && out.error,
      exhausted: !!(out && out.exhausted),
    };
  } catch (e) {
    lastLog.push('== work_list error: ' + String((e && e.stack) || e));
    return { play: null, createTime: null, title: null, source: '', needLogin: false, error:'request_failed' };
  } finally {
    try {
      w.destroy();
    } catch {}
  }
}

// 作品选择器：与单作品抓取使用同一创作者中心页面、登录分区与同源分页接口。
async function fetchOwnWorks() {
  let w = null, stage = 'login_check';
  try {
    const presence = await cookiePresence();
    if (presence !== 'present') {
      const error = presence === 'absent' ? 'need_login' : 'request_failed';
      logApp('own_works stage=login_check result=' + error);
      return failOwnWorks(error);
    }
    stage = 'window_create';
    w = new BrowserWindow({
      show: false, width: 1360, height: 900,
      webPreferences: { partition: PARTITION, backgroundThrottling: false, contextIsolation: true, sandbox: false },
    });
    guardScrapeWindow(w);
    w.webContents.setAudioMuted(true);
    w.webContents.setUserAgent(UA);
    stage = 'navigation';
    const ready = new Promise(resolve => w.webContents.once('dom-ready', resolve));
    w.loadURL('https://creator.douyin.com/creator-micro/content/manage').catch(() => {});
    await Promise.race([ready, sleep(10000)]);
    const finalUrl = w.webContents.getURL();
    if (isExplicitCreatorLoginUrl(finalUrl)) {
      logApp('own_works stage=navigation result=need_login');
      return failOwnWorks('need_login');
    }
    if (!finalUrl.startsWith('https://creator.douyin.com/')) {
      logApp('own_works stage=navigation result=page_unavailable');
      return failOwnWorks('page_unavailable');
    }
    stage = 'execute';
    const code = buildOwnWorksPageScript();
    return await executeOwnWorksPage(() => w.webContents.executeJavaScript(code), logApp);
  } catch (e) {
    const kind = errorKind(e);
    logApp(`own_works stage=${stage} kind=${kind} result=failed`);
    return failOwnWorks('request_failed', {stage, kind});
  } finally { if (w) try { w.destroy(); } catch {} }
}

const listOwnWorksCore = createOwnWorksService(() => ({
  key: worksAccountRevision + ':' + activeUid,
  busy: worksAccountBusy > 0,
  ready: webAcctReady,
  loggedIn: !!(webAcct.loggedIn && activeUid && !isGuestUid(activeUid) && webAcct.uid === activeUid),
}), async () => {
  const revision=worksAccountRevision, uid=activeUid;
  const result=await fetchOwnWorks();
  const current=()=>revision===worksAccountRevision && uid===activeUid;
  if (!current()) return failOwnWorks('account_changed');
  if (result.complete) setCreatorAuthState('verified', true);
  else if (result.error) await noteCreatorFailure(classifyCreatorError({error:result.error}), current);
  if (current() && webAuthState === 'required') return failOwnWorks('need_login');
  return result;
});

async function listOwnWorks() {
  if (!webAcctReady || (webAuthState === 'unknown' && !webAcct.loggedIn)) {
    await refreshWebAccount({force:true});
  }
  return listOwnWorksCore();
}

// 公开视频详情：打开公开视频页，从 aweme/detail 响应里读作者 uid、发布时间、点赞/评论/收藏/分享
// 用 CDP 的 Fetch 域在响应阶段直接取 body（Network.getResponseBody 对详情接口会偶发拿不到）
async function fetchPublicDetail(videoId, waitMs) {
  const started = Date.now();
  const w = new BrowserWindow({
    show: false,
    width: 1360,
    height: 900,
    webPreferences: {
      partition: PARTITION,
      backgroundThrottling: false,
      contextIsolation: true,
      sandbox: false,
    },
  });
  guardScrapeWindow(w);
    w.webContents.setAudioMuted(true);
  w.webContents.setUserAgent(UA);
  const dbg = w.webContents.debugger;
  let found = null;
  let bodies = 0;
  try {
    w.loadURL('https://www.douyin.com/video/' + videoId).catch(() => {});
    await Promise.race([
      new Promise((resolve) => w.webContents.once('dom-ready', resolve)),
      sleep(9000),
    ]);
    try {
      dbg.attach('1.3');
      // 同一个账号分区里页面资源可能命中缓存，缓存响应不会触发 Fetch 域拦截（bodies=0 白等超时）
      try {
        await dbg.sendCommand('Network.enable');
        await dbg.sendCommand('Network.setCacheDisabled', { cacheDisabled: true });
      } catch {}
      const release = async (requestId) => {
        try {
          await dbg.sendCommand('Fetch.continueResponse', { requestId });
        } catch {
          try {
            await dbg.sendCommand('Fetch.continueRequest', { requestId });
          } catch {}
        }
      };
      dbg.on('message', async (_e, method, params) => {
        if (method !== 'Fetch.requestPaused') return;
        const requestId = params.requestId;
        const u = (params.request && params.request.url) || '';
        try {
          if (!params.responseStatusCode || found || !/aweme\/v1\/web\/aweme\/detail/.test(u)) return;
          const res = await dbg.sendCommand('Fetch.getResponseBody', { requestId });
          let body = res.body || '';
          if (res.base64Encoded) body = Buffer.from(body, 'base64').toString('utf8');
          const t = body.trim();
          if (!t.startsWith('{') && !t.startsWith('[')) return;
          bodies++;
          let parsed = null;
          try {
            parsed = JSON.parse(t);
          } catch {}
          const d = parsed ? scanAwemeDetail(parsed, videoId) : null;
          if (d && (d.createTime != null || d.digg != null || d.collect != null || d.authorUid)) {
            found = d;
            lastLog.push(
              '== public detail ' +
                u.replace(/\?.*$/, '').replace(/^https?:\/\/[^/]+/, '') +
                ' author=' + (d.authorUid || '?') + ' digg=' + d.digg + ' comment=' + d.comment + ' collect=' + d.collect
            );
          }
        } catch (e) {
          lastLog.push('public detail body failed: ' + String((e && e.message) || e));
        } finally {
          await release(requestId);
        }
      });
      const ok = await Promise.race([
        dbg
          .sendCommand('Fetch.enable', {
            patterns: [{ urlPattern: '*aweme/v1/web/aweme/detail*', requestStage: 'Response' }],
          })
          .then(() => true),
        sleep(3000).then(() => false),
      ]);
      if (ok) {
        // 挂上监听后刷新一次，确保详情接口响应被完整抓到
        const reloaded = new Promise((resolve) => w.webContents.once('did-finish-load', resolve));
        w.webContents.reload();
        await Promise.race([reloaded, sleep(8000)]);
      }
    } catch (e) {
      lastLog.push('public detail debugger failed: ' + String((e && e.message) || e));
    }
    const t0 = Date.now();
    while (Date.now() - t0 < waitMs && !found) await sleep(250);
  } catch (e) {
    lastLog.push('public detail error: ' + String((e && e.message) || e));
  }
  try {
    dbg.detach();
  } catch {}
  try {
    w.destroy();
  } catch {}
  if (!found) {
    lastLog.push('== public detail not found (' + (Date.now() - started) + 'ms, bodies=' + bodies + ')');
  }
  return found;
}

// open url in a hidden window, capture json responses, look for our video's stats
async function attemptFetch(url, videoId, waitMs, opts = {}) {
  const w = new BrowserWindow({
    show: false,
    width: 1360,
    height: 900,
    webPreferences: {
      partition: PARTITION,
      backgroundThrottling: false,
      contextIsolation: true,
      sandbox: false,
    },
  });
  guardScrapeWindow(w);
    w.webContents.setAudioMuted(true);
  w.webContents.setUserAgent(UA);
  const dbg = w.webContents.debugger;
  const entries = []; // {url, parsed, scanned}
  const pending = new Map();
  const urls = [];
  let dbgOk = false;

  // 先让页面开始加载：Electron 里对空窗口直接 sendCommand('Network.enable') 会一直无响应
  const loadStart = Date.now();
  w.loadURL(url).catch(() => {});
  try {
    await Promise.race([
      new Promise((resolve) => w.webContents.once('dom-ready', resolve)),
      sleep(10000),
    ]);
  } catch {}
  lastLog.push('== attempt ' + url + ' (dom-ready ' + (Date.now() - loadStart) + 'ms)');
  try {
    writeLog(lastLog);
  } catch {}

  try {
    dbg.attach('1.3');
    dbg.on('message', async (_e, method, params) => {
      try {
        if (method === 'Network.responseReceived') {
          const r = params.response || {};
          const u = r.url || '';
          if (/douyin\.com/.test(u) && !/\.(png|jpe?g|webp|gif|svg|css|woff2?|ttf|otf|ico|mp4|m3u8|js)(\?|$)/i.test(u)) {
            pending.set(params.requestId, u);
          }
        } else if (method === 'Network.loadingFinished') {
          const u = pending.get(params.requestId);
          if (!u || entries.length > 300) return;
          pending.delete(params.requestId);
          const res = await dbg.sendCommand('Network.getResponseBody', { requestId: params.requestId });
          let body = res.body || '';
          if (res.base64Encoded) body = Buffer.from(body, 'base64').toString('utf8');
          const trimmed = body.trim();
          if (entries.length < 300 && (trimmed.startsWith('{') || trimmed.startsWith('['))) {
            try {
              entries.push({ url: u, parsed: JSON.parse(trimmed), scanned: false });
            } catch {}
          }
        } else if (method === 'Network.loadingFailed') {
          pending.delete(params.requestId);
        }
      } catch {}
    });
    const ok = await Promise.race([
      dbg.sendCommand('Network.enable').then(() => true),
      sleep(3000).then(() => false),
    ]);
    dbgOk = !!ok;
    if (!dbgOk) lastLog.push('Network.enable timeout');
  } catch (e) {
    lastLog.push('debugger attach failed: ' + e.message);
  }

  if (dbgOk) {
    // 挂上监听后重新加载一次，确保页面接口的响应能被完整抓到
    try {
      const reloaded = new Promise((resolve) => w.webContents.once('did-finish-load', resolve));
      w.webContents.reload();
      await Promise.race([reloaded, sleep(12000)]);
    } catch {}
  }

  let finalUrl = '';
  lastLog.push('== attempt ' + url + ' (debugger ' + (dbgOk ? 'ok' : 'no') + ', ' + (Date.now() - loadStart) + 'ms)');
  try {
    writeLog(lastLog);
  } catch {}
  try {
    finalUrl = w.webContents.getURL();
  } catch {}

  const start = Date.now();
  let found = null;
  let lastScroll = Date.now();
  while (Date.now() - start < waitMs) {
    await sleep(500);
    try {
      if (w.isDestroyed()) break;
    } catch {}
    // creator center keeps the list behind a scroll container: nudge it to load more items
    if (opts.scroll && Date.now() - lastScroll > 2500) {
      lastScroll = Date.now();
      try {
        await Promise.race([
          w.webContents
            .executeJavaScript(
              `(() => {
            const se = document.scrollingElement || document.documentElement;
            window.scrollBy(0, 1400);
            const all = document.querySelectorAll('*');
            for (const n of all) {
              if (n.scrollHeight > n.clientHeight + 200 && n.clientHeight > 300) n.scrollTop += 1300;
            }
            return se.scrollTop;
          })()`
            )
            .catch(() => {}),
          sleep(2500),
        ]);
      } catch {}
    }
    for (const e of entries) {
      if (e.scanned) continue;
      e.scanned = true;
      const r = scanForVideo(e.parsed, videoId);
      if (r && (r.play != null || r.createTime != null)) {
        if (!found) found = { play: null, createTime: null, title: null, source: e.url };
        if (found.play == null && r.play != null) {
          found.play = r.play;
          found.source = e.url;
        }
        if (found.createTime == null && r.createTime != null) found.createTime = r.createTime;
        if (!found.title && r.title) found.title = r.title;
      }
    }
    if (found && found.play != null && found.createTime != null) break;
  }

  lastLog.push('-- attempt done: ' + url);
  lastLog.push('   final url: ' + finalUrl);
  if (/login|passport|sso/i.test(finalUrl)) lastLog.push('   redirected to login page');
  lastLog.push('   json responses: ' + entries.length + ', interesting: ' + urls.slice(0, 20).join(' | '));
  lastLog.push('   found: ' + JSON.stringify(found));
  if (!found) {
    const cand = entries
      .filter((e) => JSON.stringify(e.parsed).includes(videoId))
      .slice(0, 5)
      .map((e) => e.url);
    lastLog.push('   responses containing video id: ' + cand.join(' | '));
    const sample = entries
      .filter((e) => /creator\.douyin\.com/.test(e.url))
      .slice(0, 6)
      .map((e) => e.url.replace(/\?.*$/, ''));
    lastLog.push('   creator json urls: ' + [...new Set(sample)].join(' | '));
  }

  try {
    dbg.detach();
  } catch {}
  try {
    w.destroy();
  } catch {}
  return {
    play: null,
    createTime: null,
    title: null,
    source: '',
    needLogin: /login|passport|sso/i.test(finalUrl),
    ...(found || {}),
  };
}

// ---------------------------------------------------------------- refresh

// ---------------------------------------------------------------- official open api

const OPEN_API = 'https://open.douyin.com';
const OAUTH_SCOPE = 'video.data.bind';

let authWin = null;
let callbackServer = null;
let pendingAuth = null;
let finishingAuth = false;
let lastAuthError = '';

function applyTokens(d) {
  const now = Date.now();
  if (d.access_token) {
    cfg.accessToken = d.access_token;
    const exp = Number(d.expires_in) || 15 * 86400;
    cfg.accessExpiresAt = now + exp * 1000;
  }
  if (d.refresh_token) {
    cfg.refreshToken = d.refresh_token;
    const exp = Number(d.refresh_expires_in) || 30 * 86400;
    cfg.refreshExpiresAt = now + exp * 1000;
  }
  if (d.open_id) cfg.openId = d.open_id;
  if (d.scope) cfg.authScope = d.scope;
  cfg.authAt = now;
  saveCfg();
}

function tokenFresh() {
  return !!cfg.accessToken && Date.now() < cfg.accessExpiresAt - 120000;
}

async function requestToken(code) {
  const params = {
    client_key: cfg.clientKey,
    client_secret: cfg.clientSecret,
    code,
    grant_type: 'authorization_code',
  };
  lastAuthError = '';
  // 官方文档以 POST 表单为准；同时兼容 query 传参的旧写法
  try {
    const res = await fetch(OPEN_API + '/oauth/access_token/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    const d = json && json.data;
    if (d && d.access_token) return d;
    lastAuthError = `POST ${res.status}: ${String(text).slice(0, 300)}`;
  } catch (e) {
    lastAuthError = 'POST error: ' + (e && e.message ? e.message : e);
  }
  try {
    const u = new URL(OPEN_API + '/oauth/access_token/');
    Object.entries(params).forEach(([k, v]) => u.searchParams.set(k, v));
    const res = await fetch(u, { signal: AbortSignal.timeout(15000) });
    const text = await res.text();
    lastAuthError += ` | GET ${res.status}: ${String(text).slice(0, 300)}`;
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    const d = json && json.data;
    if (d && d.access_token) return d;
  } catch (e) {
    lastAuthError += ' | GET error: ' + (e && e.message ? e.message : e);
  }
  throw new Error(lastAuthError || '换取 access_token 失败');
}

async function refreshAccessToken() {
  if (!cfg.refreshToken) return false;
  const params = { client_key: cfg.clientKey, grant_type: 'refresh_token', refresh_token: cfg.refreshToken };
  for (const extra of [{}, { client_secret: cfg.clientSecret }]) {
    try {
      const res = await fetch(OPEN_API + '/oauth/refresh_token/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ ...params, ...extra }).toString(),
        signal: AbortSignal.timeout(15000),
      });
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {}
      lastLog.push('[refresh_token] ' + res.status + ' ' + String(text).slice(0, 300));
      const d = json && json.data;
      if (d && d.access_token) {
        applyTokens(d);
        return true;
      }
    } catch (e) {
      lastLog.push('[refresh_token] error: ' + (e && e.message ? e.message : e));
    }
  }
  return false;
}

async function ensureToken() {
  if (tokenFresh()) return true;
  if (cfg.refreshToken && (!cfg.refreshExpiresAt || Date.now() < cfg.refreshExpiresAt - 60000)) {
    try {
      if (await refreshAccessToken()) return true;
    } catch (e) {
      lastLog.push('refresh failed: ' + (e && e.message ? e.message : e));
    }
  }
  return tokenFresh();
}

const OPEN_ERR_HINT = {
  28001003: 'access_token 无效，需要重新授权',
  28001008: 'access_token 过期，需要重新授权',
  28001016: '应用已被封禁或下线',
  28001014: '应用未授权任何能力',
  28001018: '应用未开通「视频数据」能力，去控制台-权限管理申请',
  28001019: '该能力已被封禁',
  28003017: '接口调用额度已用完',
  28001007: '参数不合法',
  2100005: '参数错误',
};

const AUTH_EXPIRED_CODES = new Set([10008, 2190008, 28001008, 28001003]);

async function callVideoData() {
  const u = new URL(OPEN_API + '/api/douyin/v1/video/video_data/');
  u.searchParams.set('open_id', cfg.openId || '');
  const res = await fetch(u, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'access-token': cfg.accessToken },
    body: JSON.stringify({ video_ids: [cfg.videoId] }),
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text().catch(() => '');
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  lastLog.push('[official] http=' + res.status + ' body=' + String(text).slice(0, 800));
  const extra = (json && json.extra) || {};
  const data = (json && json.data) || {};
  return { json, text, status: res.status, code: extra.error_code || data.error_code || 0, desc: extra.description || data.description || '' };
}

async function fetchOfficial() {
  let r = await callVideoData();
  if (AUTH_EXPIRED_CODES.has(r.code) && cfg.refreshToken) {
    if (await refreshAccessToken()) r = await callVideoData();
  }
  if (r.code) {
    if (AUTH_EXPIRED_CODES.has(r.code)) {
      return { ok: false, needAuth: true, error: OPEN_ERR_HINT[r.code] || r.desc || `错误码 ${r.code}` };
    }
    return { ok: false, error: OPEN_ERR_HINT[r.code] || r.desc || `错误码 ${r.code}` };
  }
  const list = (r.json && r.json.data && r.json.data.list) || [];
  const it = list[0];
  if (!it) return { ok: false, error: '接口返回空列表（可能视频不在 30 天内或未公开）' };
  const stats = it.statistics || {};
  const play = stats.play_count != null ? Number(stats.play_count) : null;
  if (play == null || !Number.isFinite(play)) return { ok: false, error: '接口没返回 play_count' };
  return {
    ok: true,
    play,
    createTime: it.create_time ? Number(it.create_time) : null,
    title: it.title || null,
  };
}

// 授权回调：本地 http 服务接 code（若回调地址是外部 https，则靠拦截窗口跳转拿 code）
function startCallbackServer() {
  return new Promise((resolve, reject) => {
    if (callbackServer) return resolve(callbackServer);
    let cb;
    try {
      cb = new URL(cfg.redirectUri || 'http://127.0.0.1:8765/callback');
    } catch {
      return resolve(null);
    }
    if (cb.protocol !== 'http:' || !/^(127\.0\.0\.1|localhost)$/.test(cb.hostname)) return resolve(null);
    const port = Number(cb.port || 80);
    const srv = http.createServer((req, res) => {
      try {
        const reqUrl = new URL(req.url, 'http://127.0.0.1');
        if (reqUrl.pathname.replace(/\/$/, '') === cb.pathname.replace(/\/$/, '')) {
          const code = reqUrl.searchParams.get('code');
          const state = reqUrl.searchParams.get('state');
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          if (code && pendingAuth && state === pendingAuth.state) {
            res.end(
              '<html><body style="font-family:-apple-system,sans-serif;padding:48px;text-align:center;background:#131419;color:#eee"><h2>授权成功 ✅</h2><p style="color:#9aa">可以关闭这个页面了，小窗会自动开始抓播放量。</p></body></html>'
            );
            finishAuth(code);
          } else {
            res.end(
              '<html><body style="font-family:-apple-system,sans-serif;padding:48px;text-align:center;background:#131419;color:#eee"><h2>没有拿到授权码</h2><p style="color:#9aa">请回到小窗重新点「授权」。</p></body></html>'
            );
          }
          return;
        }
        res.writeHead(404);
        res.end();
      } catch {
        try {
          res.writeHead(500);
          res.end();
        } catch {}
      }
    });
    srv.on('error', (e) => {
      lastLog.push('callback server error: ' + e.message);
      resolve(null);
    });
    srv.listen(port, '127.0.0.1', () => {
      callbackServer = srv;
      resolve(srv);
    });
  });
}

async function startAuth() {
  if (!cfg.clientKey || !cfg.clientSecret) {
    setStatus('error', '先在设置里填 Client Key 和 Client Secret');
    return { ok: false };
  }
  try {
    await startCallbackServer();
  } catch (e) {
    lastLog.push('callback server: ' + (e && e.message ? e.message : e));
  }
  const state = crypto.randomBytes(8).toString('hex');
  pendingAuth = { state };
  const redirect = cfg.redirectUri || 'http://127.0.0.1:8765/callback';
  const u = new URL(OPEN_API + '/platform/oauth/connect');
  u.searchParams.set('client_key', cfg.clientKey);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', OAUTH_SCOPE);
  u.searchParams.set('redirect_uri', redirect);
  u.searchParams.set('state', state);

  if (authWin && !authWin.isDestroyed()) {
    authWin.webContents.setAudioMuted(true);
  authWin.loadURL(u.toString()).catch(() => {});
    authWin.show();
    authWin.focus();
    return { ok: true };
  }

  authWin = new BrowserWindow({
    width: 520,
    height: 720,
    title: '授权抖音开放平台（扫码后自动关闭）',
    alwaysOnTop: true,
    webPreferences: { partition: 'persist:douyin-open', contextIsolation: true },
  });
  authWin.webContents.setAudioMuted(true);
  authWin.loadURL(u.toString()).catch(() => {});

  const grab = (event, url) => {
    try {
      if (!url || !/[?&]code=/.test(url)) return;
      const sp = new URLSearchParams(url.split('?')[1].split('#')[0]);
      const code = sp.get('code');
      const st = sp.get('state');
      if (code && pendingAuth && (!st || st === pendingAuth.state)) {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        finishAuth(code);
      }
    } catch {}
  };
  authWin.webContents.on('will-navigate', (e, url) => grab(e, url));
  authWin.webContents.on('will-redirect', (e, url) => grab(e, url));
  authWin.webContents.on('did-navigate', (_e, url) => grab(null, url));

  authWin.on('closed', () => {
    authWin = null;
    pendingAuth = null;
  });
  setTimeout(() => {
    if (authWin && !authWin.isDestroyed()) authWin.close();
  }, 8 * 60000);
  return { ok: true };
}

async function finishAuth(code) {
  if (finishingAuth) return;
  finishingAuth = true;
  setStatus('fetching', '授权成功，正在换取令牌…');
  try {
    const d = await requestToken(code);
    applyTokens(d);
    pendingAuth = null;
    if (authWin && !authWin.isDestroyed()) authWin.close();
    logApp(`authed scope=${cfg.authScope}`);
    setStatus('fetching', '授权成功，正在抓取播放量…');
    await refreshNow();
  } catch (e) {
    lastLog.push('finishAuth failed: ' + (e && e.stack ? e.stack : String(e)));
    try {
      writeLog(lastLog);
    } catch {}
    setStatus('error', '授权失败：' + String(e.message || e).slice(0, 90));
  } finally {
    finishingAuth = false;
  }
}

// ---------------------------------------------------------------- refresh

function activeSource() {
  if (cfg.sourceMode === 'official') return 'official';
  if (cfg.sourceMode === 'scrape') return 'scrape';
  // auto：配了开放平台凭证就走官方，否则走网页抓取
  return cfg.clientKey && cfg.clientSecret ? 'official' : 'scrape';
}

// ---------------------------------------------------------------- 提醒 / 里程碑 / 专注模式

let noticeSeq = 0;

// 系统通知不可用（或测试强制关闭）时返回 false，由调用方改成窗内提示
function systemNotify(title, body) {
  if (process.env.DOUYIN_WIDGET_NO_NOTIFY === '1') return false;
  try {
    if (!Notification || typeof Notification.isSupported !== 'function' || !Notification.isSupported()) return false;
    const n = new Notification({ title: String(title || ''), body: String(body || ''), silent: false });
    n.show();
    return true;
  } catch (e) {
    logApp(`system notify failed: ${String((e && e.message) || e)}`);
    return false;
  }
}

function fmtNum(n) {
  const v = Number(n);
  return Number.isFinite(v) ? v.toLocaleString('en-US') : '';
}

function emitNotice(payload) {
  const p = payload || {};
  const okSys = systemNotify(p.title || '', p.body || '');
  const notice = { id: ++noticeSeq, at: Date.now(), ...p, via: okSys ? 'system' : 'inwindow' };
  lastNotice = notice;
  if (win && !win.isDestroyed()) win.webContents.send('notice', notice);
  return notice;
}

// 播放量跨越里程碑：同一作品同一里程碑只提醒一次（记录在 cfg.milestonesHit）
function handlePlayMilestones(prev, next) {
  const p = Number.isFinite(prev) ? prev : null;
  const n = Number.isFinite(next) ? next : null;
  if (p == null || n == null) return; // 首次拿到数据只做基线，不补发历史里程碑
  if (!cfg.milestonesHit || typeof cfg.milestonesHit !== 'object') cfg.milestonesHit = {};
  const crossed = crossedMilestones(p, n, cfg.milestonesHit);
  if (!crossed.length) return;
  const at = Date.now();
  cfg.milestonesHit = markCrossed(cfg.milestonesHit, crossed, at, n);
  const top = crossed[crossed.length - 1];
  logApp(`milestone crossed video=${cfg.videoId} prev=${p} next=${n} milestones=${crossed.join(',')}`);
  saveCfg();
  emitNotice({
    kind: 'milestone',
    title: `播放突破 ${fmtNum(top)}！`,
    body: `${String(cfg.title || '你的作品').slice(0, 28)} 已达到 ${fmtNum(n)} 次播放`,
    milestone: top,
    milestones: crossed,
    play: n,
    videoId: cfg.videoId,
    accountUid: activeUid,
    workTitle: cfg.title || '',
    publishedAt: cfg.publishedAt || '',
    at,
  });
}

// 解析有效播放数：缺失 / 空串 / 布尔 / NaN / 负数一律视为「没有数据」；合法的 0 保留
function parsePlayCount(v) {
  if (v == null || typeof v === 'boolean') return null;
  if (typeof v === 'string' && !v.trim()) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

// 专注模式汇报：每增 100 次或每小时（按当前作品隔离基线）
function handleFocusUpdate(nextPlay) {
  if (!cfg.focusMode) return;
  const next = parsePlayCount(nextPlay);
  if (next == null) return; // 缺失数据不设基准，也不当成 0
  if (!cfg.focusState || cfg.focusState.vid !== cfg.videoId) {
    cfg.focusState = emptyFocusState(cfg.videoId);
  }
  const st = cfg.focusState;
  const now = Date.now();
  if (st.lastReportPlay == null || st.basePlay == null) {
    // 首次有效读数只建立基线，不提醒；保留合法的 0
    st.basePlay = next;
    st.lastReportPlay = next;
    st.lastReportAt = now;
    saveCfg();
    return;
  }
  if (cfg.focusReport === 'hourly') {
    if (now - Number(st.lastReportAt || 0) >= 3600 * 1000) {
      const delta = next - st.lastReportPlay;
      st.lastReportPlay = next;
      st.lastReportAt = now;
      saveCfg();
      logApp(`focus report hourly play=${next} delta=${delta}`);
      emitNotice({
        kind: 'focus',
        title: '专注汇报 · 每小时',
        body: `当前播放 ${fmtNum(next)}（这一小时 ${delta >= 0 ? '+' : ''}${fmtNum(delta)}）`,
        play: next,
        delta,
        mode: 'hourly',
        videoId: cfg.videoId,
        accountUid: activeUid,
      });
    }
    return;
  }
  // 默认：每增 100 次汇报
  if (next - st.lastReportPlay >= 100) {
    const delta = next - st.lastReportPlay;
    st.lastReportPlay = next;
    st.lastReportAt = now;
    saveCfg();
    logApp(`focus report every100 play=${next} delta=${delta}`);
    emitNotice({
      kind: 'focus',
      title: '专注汇报 · 每增 100 次',
      body: `播放量 ${fmtNum(next)}（+${fmtNum(delta)}）`,
      play: next,
      delta,
      mode: 'every100',
      videoId: cfg.videoId,
      accountUid: activeUid,
    });
  }
}

function startFocusTimer() {
  if (focusTimer) clearInterval(focusTimer);
  focusTimer = setInterval(() => {
    if (!cfg.focusMode || cfg.focusReport !== 'hourly') return;
    if (!cfg.videoId) return;
    if (cfg.ownerType === 'other' || cfg.playVisible === false) return;
    // playCount 为 null（换新作品后还没抓到数据）时不能经 Number(null) 变成 0 当成基线
    const play = parsePlayCount(cfg.playCount);
    if (play == null) return;
    handleFocusUpdate(play);
  }, 60 * 1000);
}

// ---------------------------------------------------------------- 写回保护

// 抓取开始前记录上下文（账号 + 配置对象 + 视频 + 轮次）；旧响应回来时若上下文已变化就丢弃
function captureWriteCtx() {
  return { epoch: stateEpoch, uid: activeUid, cfg, videoId: cfg.videoId };
}

function isWriteCtxCurrent(ctx) {
  return !!ctx && ctx.epoch === stateEpoch && ctx.uid === activeUid && ctx.cfg === cfg && ctx.videoId === cfg.videoId;
}

// 旧请求上下文已失效（换号/换视频）：不写任何数据，若当前视频有变化则另起一次新刷新
function abortStaleRefresh(ctx) {
  fetching = false;
  logApp(`stale refresh discarded (from uid=${ctx.uid} video=${ctx.videoId}; now uid=${activeUid} video=${cfg.videoId})`);
  if (activeUid !== ctx.uid || cfg !== ctx.cfg || cfg.videoId !== ctx.videoId) {
    scheduleRefresh();
    setTimeout(() => {
      if (!fetching && cfg.videoId) refreshNow();
    }, 250);
  }
  return { ok: false, stale: true };
}

function applyPlayResult(play, createTime, title, sourceLabel, extra, ctx) {
  if (ctx && !isWriteCtxCurrent(ctx)) {
    logApp(`stale result discarded (from uid=${ctx.uid} video=${ctx.videoId}; now uid=${activeUid} video=${cfg.videoId})`);
    return false;
  }
  const ex = extra || {};
  const prevPlay = Number.isFinite(Number(cfg.playCount)) && cfg.playCount != null ? Number(cfg.playCount) : null;
  if (ex.ownerType) cfg.ownerType = ex.ownerType;
  if (ex.authorUid != null) cfg.authorUid = String(ex.authorUid);
  if (ex.digg != null) cfg.diggCount = ex.digg;
  if (ex.comment != null) cfg.commentCount = ex.comment;
  if (ex.collect != null) cfg.collectCount = ex.collect;
  if (ex.share != null) cfg.shareCount = ex.share;
  if (ex.follower != null) cfg.followerCount = ex.follower;
  const isOther = cfg.ownerType === 'other';
  if (play != null) {
    cfg.playCount = play;
    cfg.playUpdatedAt = Date.now();
    cfg.playSource = sourceLabel;
    cfg.playVisible = true;
  } else if (isOther) {
    // 他人的作品公开侧不提供播放量：不当成 0，只标记本次更新时间
    cfg.playCount = null;
    cfg.playVisible = false;
    cfg.playUpdatedAt = Date.now();
    cfg.playSource = sourceLabel;
  }
  const hasData = play != null || (isOther && (cfg.diggCount != null || cfg.collectCount != null));
  if (hasData) {
    cfg.history = appendPoint(cfg.history, buildPoint(cfg, Date.now()));
  }
  if (createTime != null && !cfg.publishedAt) {
    cfg.publishedAt = new Date(createTime * 1000).toISOString();
  }
  if (title && !cfg.title) cfg.title = String(title).slice(0, 60);
  saveCfg();
  if (!ctx || isWriteCtxCurrent(ctx)) {
    if (play != null && !isOther) {
      handlePlayMilestones(prevPlay, play);
      handleFocusUpdate(play);
    }
  }
  return true;
}

async function refreshOfficial() {
  if (!cfg.clientKey || !cfg.clientSecret) {
    setStatus('need_auth', '先填开放平台的 Client Key / Secret');
    return { ok: false };
  }
  if (!cfg.accessToken && !cfg.refreshToken) {
    setStatus('need_auth', '还没授权官方接口 · 点 ⚙ →「授权抖音账号」');
    return { ok: false };
  }

  fetching = true;
  const ctx = captureWriteCtx();
  lastLog = [];
  setStatus('fetching', '正在通过官方接口抓取…');

  let res = null;
  try {
    if (!(await ensureToken())) {
      fetching = false;
      if (!isWriteCtxCurrent(ctx)) return { ok: false, stale: true };
      setStatus('need_auth', '授权已过期，点 ⚙ 重新授权抖音账号');
      scheduleRefresh();
      return { ok: false };
    }
    res = await fetchOfficial();
  } catch (e) {
    lastLog.push('official error: ' + (e && e.stack ? e.stack : String(e)));
    res = { ok: false, error: '网络错误：' + String((e && e.message) || e) };
  }
  fetching = false;
  if (!isWriteCtxCurrent(ctx)) return abortStaleRefresh(ctx);

  if (res && res.ok) {
    applyPlayResult(res.play, res.createTime, res.title, '官方接口', { ownerType: 'self' }, ctx);
    try {
      lastLog.push('official play=' + res.play + ' createTime=' + res.createTime);
      writeLog(lastLog);
    } catch {}
    logHistory(`official ok play=${res.play}`);
    setStatus('ok', '');
    scheduleRefresh();
    return { ok: true };
  }

  try {
    lastLog.push('official failed: ' + JSON.stringify(res));
    writeLog(lastLog);
  } catch {}
  logHistory(`official fail ${JSON.stringify(res).slice(0, 200)}`);
  if (res && res.needAuth) {
    setStatus('need_auth', (res.error || '授权失效') + '，点 ⚙ 重新授权');
  } else {
    setStatus('error', '官方接口没拿到数据：' + ((res && res.error) || '未知错误'));
  }
  scheduleRefresh();
  return { ok: false };
}

async function refreshScrape() {
  fetching = true;
  const ctx = captureWriteCtx();
  const vid = ctx.videoId;
  lastLog = [];
  const t0 = Date.now();
  let errMsg = '';
  setStatus('fetching', '正在抓取…');
  await refreshWebAccount();
  if (!isWriteCtxCurrent(ctx)) return abortStaleRefresh(ctx);

  // 不自动切 Guest、不清凭据、不把本人作品误判为他人。确认是他人作品仍可抓公开数据。
  if (!webAcct.loggedIn && activeUid && !isGuestUid(activeUid) && cfg.ownerType !== 'other') {
    fetching = false;
    setStatus(webAuthState === 'required' ? 'need_login' : 'error',
      webAuthState === 'required' ? '创作者中心需登录' : '登录状态暂无法确认');
    scheduleRefresh();
    return {ok:false};
  }

  let play = null;
  let createTime = null;
  let title = null;
  let source = '';
  let extra = null;
  let ownerType = '';
  let needLoginHits = 0;
  let externalDetailFailed = false;
  try {
    // 已登录时用账号 uid 判断作品归属；未登录时只能走公开数据
    const myUid = webAcct.loggedIn ? sanitizeUid(webAcct.uid) : '';

    // 1) 公开视频详情：所有视频都能读到作者 uid、发布时间、公开互动数据
    // 已知是自己作品（上次已判定 ownerType=self 且作者是当前账号）时先跳过：
    // 创作者中心更可靠也更快（1~2 秒）；公开页登录后常常抓不到详情接口，白等 12 秒
    const knownSelf =
      !!myUid && cfg.ownerType === 'self' && (!cfg.authorUid || sanitizeUid(cfg.authorUid) === myUid);
    let detail = null;
    if (knownSelf) {
      lastLog.push('== known self → skip public detail first, go creator');
    } else {
      detail = await fetchPublicDetail(vid, 12000);
      if (!isWriteCtxCurrent(ctx)) return abortStaleRefresh(ctx);
    }
    if (detail) {
      createTime = detail.createTime;
      title = detail.title;
    }
    const authorUid = detail && detail.authorUid ? sanitizeUid(detail.authorUid) : '';
    if (knownSelf) ownerType = 'self';
    if (!myUid) {
      // 未登录模式：只读公开数据，不碰创作者中心
      if (detail) {
        ownerType = 'other';
        extra = {
          ownerType: 'other',
          authorUid,
          digg: detail.digg,
          comment: detail.comment,
          collect: detail.collect,
          share: detail.share,
        };
        source = 'https://www.douyin.com/video/' + vid;
        lastLog.push('== not logged in → public data only (author=' + (authorUid || '?') + ')');
      } else {
        externalDetailFailed = true;
        lastLog.push('== not logged in and public detail not found');
      }
    } else if (authorUid) {
      ownerType = authorUid === myUid ? 'self' : 'other';
    }

    if (ownerType === 'other') {
      // 他人作品（或未登录只看公开数据）：只用公开数据，不调创作者中心
      lastLog.push('== owner=other author=' + authorUid + ' (myUid=' + (myUid || '未登录') + ')');
      if (!extra) {
        extra = {
          ownerType: 'other',
          authorUid,
          digg: detail.digg,
          comment: detail.comment,
          collect: detail.collect,
          share: detail.share,
        };
      }
      if (!source) source = 'https://www.douyin.com/video/' + vid;
    } else if (myUid) {
      // 自己的作品（或归属未知先按自己试）：创作者中心作品列表拿播放量等
      if (ownerType !== 'self') {
        lastLog.push('== owner unknown (myUid=' + (myUid || '?') + ' author=' + (authorUid || '?') + ') → try creator');
      }
      const r0 = await fetchCreatorWork(vid);
      if (!isWriteCtxCurrent(ctx)) return abortStaleRefresh(ctx);
      if (!r0 || r0.needLogin || r0.error) {
        const kind = classifyCreatorError({error:r0?.needLogin ? 'need_login' : r0?.error || 'request_failed'});
        await noteCreatorFailure(kind, () => isWriteCtxCurrent(ctx));
        if (!isWriteCtxCurrent(ctx)) return abortStaleRefresh(ctx);
        fetching = false;
        try { writeLog(lastLog); } catch {}
        const required = kind === 'required' || webAuthState === 'required';
        const message = required ? '创作者中心需登录'
          : webAuthState === 'unknown' ? '登录状态暂无法确认'
          : kind === 'access_denied' || kind === 'platform_error' ? '创作者中心暂不可访问'
          : kind === 'timeout' ? '抓取超时，稍后重试' : '抓取失败，稍后重试';
        logHistory(`scrape fail ${Date.now()-t0}ms creator=${kind}`);
        setStatus(required ? 'need_login' : 'error', message);
        scheduleRefresh();
        return {ok:false};
      }
      if (r0.play != null || r0.createTime != null || r0.exhausted) setCreatorAuthState('verified',true);
      let otherCandidate = false;
      if (r0) {
        if (r0.play != null || r0.createTime != null) {
          ownerType = 'self';
          play = r0.play;
          source = r0.source;
          if (createTime == null) createTime = r0.createTime;
          if (!title) title = r0.title;
          extra = {
            ownerType: 'self',
            authorUid: myUid || authorUid || '',
            digg: r0.digg != null ? r0.digg : detail ? detail.digg : null,
            comment: r0.comment != null ? r0.comment : detail ? detail.comment : null,
            follower: r0.follower,
            collect: detail ? detail.collect : null,
            share: detail ? detail.share : null,
          };
        }
        if (r0.needLogin) needLoginHits++;
        // 作品列表完整翻完仍没找到目标视频 → 不是当前登录账号的作品（他人作品）
        if (ownerType !== 'self' && r0.exhausted) otherCandidate = true;
      }
      if (otherCandidate) {
        // 他人作品：公开详情第一次没抓到，短等待再试一次
        lastLog.push('== not in creator work_list → treat as other, retry public detail');
        const d2 = await fetchPublicDetail(vid, 8000);
        if (!isWriteCtxCurrent(ctx)) return abortStaleRefresh(ctx);
        if (d2) {
          if (createTime == null) createTime = d2.createTime;
          if (!title) title = d2.title;
          ownerType = 'other';
          extra = {
            ownerType: 'other',
            authorUid: d2.authorUid || '',
            digg: d2.digg,
            comment: d2.comment,
            collect: d2.collect,
            share: d2.share,
          };
          source = 'https://www.douyin.com/video/' + vid;
        } else {
          externalDetailFailed = true;
        }
      }
      // 兜底：旧路径（数据中心页面 / 公开视频页）——只在确认不了归属时用
      if (!otherCandidate && (play == null || createTime == null || !title)) {
        const r1 = await attemptFetch(
          'https://creator.douyin.com/creator-micro/data-center/content',
          vid,
          22000,
          { scroll: true }
        );
        if (r1) {
          if (play == null && r1.play != null) {
            play = r1.play;
            ownerType = 'self';
            source = r1.source;
          }
          if (createTime == null) createTime = r1.createTime;
          if (!title) title = r1.title;
          if (r1.needLogin) needLoginHits++;
        }
      }
      if (!otherCandidate && (play == null || createTime == null || !title)) {
        const r2 = await attemptFetch('https://www.douyin.com/video/' + vid, vid, 14000);
        if (r2) {
          if (r2.needLogin) needLoginHits++;
          if (play == null && r2.play != null) {
            play = r2.play;
            ownerType = 'self';
            source = r2.source;
          }
          if (createTime == null) createTime = r2.createTime;
          if (!title) title = r2.title;
        }
      }
      if (ownerType === 'self' || play != null) {
        extra = Object.assign(
          {
            ownerType: 'self',
            authorUid: myUid || authorUid || '',
            digg: detail ? detail.digg : null,
            comment: detail ? detail.comment : null,
            collect: detail ? detail.collect : null,
            share: detail ? detail.share : null,
          },
          extra || {}
        );
        extra.ownerType = 'self';
      } else if (detail && otherCandidate) {
        // 只有完整作品列表证明不属于当前账号时，才降为公开数据
        ownerType = 'other';
        extra = {
          ownerType: 'other',
          authorUid,
          digg: detail.digg,
          comment: detail.comment,
          collect: detail.collect,
          share: detail.share,
        };
        source = 'https://www.douyin.com/video/' + vid;
        lastLog.push('== creator gave no play count → fallback to public data as other');
      }
    }
  } catch (e) {
    errMsg = String((e && e.message) || e);
    lastLog.push('refresh error: ' + (e && e.stack ? e.stack : String(e)));
  }

  fetching = false;
  if (!isWriteCtxCurrent(ctx)) return abortStaleRefresh(ctx);

  const ok = ownerType === 'other' ? !!(extra && (extra.digg != null || extra.collect != null)) : play != null;
  if (ownerType && ok) {
    applyPlayResult(
      ownerType === 'other' ? null : play,
      createTime,
      title,
      ownerType === 'other' ? '公开页面' : /creator\.douyin/.test(source) ? '创作者中心' : '抖音网页',
      extra,
      ctx
    );
  } else {
    saveCfg();
  }

  try {
    lastLog.push(
      'play=' + (ownerType === 'other' ? '仅作者可见' : play) + ' createTime=' + createTime +
        ' owner=' + (ownerType || '?') + ' digg=' + cfg.diggCount + ' comment=' + cfg.commentCount +
        ' follower=' + cfg.followerCount + ' collect=' + cfg.collectCount + ' share=' + cfg.shareCount +
        ' title=' + title
    );
    writeLog(lastLog);
  } catch {}

  const cost = Date.now() - t0;
  if (ok) {
    if (ownerType === 'other') {
      logHistory(`scrape ok ${cost}ms mode=other digg=${cfg.diggCount} comment=${cfg.commentCount} collect=${cfg.collectCount} share=${cfg.shareCount}`);
    } else {
      logHistory(`scrape ok ${cost}ms mode=self play=${play} digg=${cfg.diggCount} comment=${cfg.commentCount} follower=${cfg.followerCount} src=${/creator\.douyin/.test(source) ? 'creator' : 'web'}`);
    }
  } else {
    logHistory(`scrape fail ${cost}ms owner=${ownerType || '?'} needLogin=${needLoginHits >= 1}${errMsg ? ' error=' + errMsg.slice(0, 160) : ''}`);
  }

  if (ok && activeUid && !isGuestUid(activeUid) && webAuthState === 'verified') await saveSession(activeUid);
  if (ok) {
    setStatus('ok', '');
  } else if (needLoginHits >= 1) {
    setStatus('need_login', '登录已过期，点设置重新扫码登录');
  } else if (externalDetailFailed) {
    setStatus('error', '没抓到该视频的公开数据，稍后重试');
  } else {
    setStatus('error', '未抓到数据，稍后重试');
  }
  scheduleRefresh();
  return { ok };
}

async function refreshNow() {
  if (fetching) return { ok: false, busy: true };
  if (!cfg.videoId) {
    setStatus('need_config', '还没填视频链接');
    return { ok: false };
  }
  if (activeSource() === 'official') return refreshOfficial();
  return refreshScrape();
}

function scheduleRefresh() {
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
  let ms = Math.max(1, Number(cfg.refreshMinutes) || 10) * 60000;
  // 他人的作品：公开数据刷新慢一点，至少 30 分钟一次，降低请求频率
  if (cfg.ownerType === 'other') ms = Math.max(ms, 30 * 60000);
  if (cfg.auto && cfg.videoId) {
    nextRefreshAt = Date.now() + ms;
    refreshTimer = setInterval(() => {
      refreshNow();
    }, ms);
  } else {
    nextRefreshAt = 0;
  }
  pushState();
}

// ---------------------------------------------------------------- window

let expandedPosition = null;
function createWindow() {
  const primaryArea = screen.getPrimaryDisplay().workArea;
  const saved = cfg.bounds && Number.isFinite(cfg.bounds.x) && Number.isFinite(cfg.bounds.y);
  const requested = saved
    ? { x: cfg.bounds.x, y: cfg.bounds.y, width: CARD_W, height: CARD_H }
    : { width: CARD_W, height: CARD_H, x: primaryArea.x + primaryArea.width - CARD_W - 24, y: primaryArea.y + 56 };
  const area = saved ? screen.getDisplayMatching(requested).workArea : primaryArea;
  const bounds = fitWindowBounds(requested, area);

  win = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    hasShadow: true,
    resizable: false,
    movable: true,
    fullscreenable: false,
    maximizable: false,
    minimizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.setAlwaysOnTop(true, 'floating');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.webContents.setAudioMuted(true);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => {
    win.showInactive();
    pushState();
  });

  win.on('moved', () => {
    if (!win || win.isDestroyed()) return;
    const [x, y] = win.getPosition();
    cfg.bounds = expandedPosition && x === expandedPosition.placed.x && y === expandedPosition.placed.y
      ? expandedPosition.original : { x, y };
    saveCfg();
  });

  win.on('closed', () => {
    win = null;
  });
}

function expandWindow(expanded) {
  if (!win || win.isDestroyed()) return;
  const b = win.getBounds();
  if (expanded && expandedPosition) return;
  const anchor = !expanded && expandedPosition && b.x === expandedPosition.placed.x && b.y === expandedPosition.placed.y
    ? expandedPosition.original : { x: b.x, y: b.y };
  const requested = { ...anchor, width: CARD_W, height: expanded ? CARD_H_EXPANDED : CARD_H };
  const area = screen.getDisplayMatching({ ...anchor, width: CARD_W, height: CARD_H }).workArea;
  const fitted = fitWindowBounds(requested, area);
  expandedPosition = expanded ? { original: anchor, placed: { x: fitted.x, y: fitted.y } } : null;
  win.setBounds(fitted, false);
}

// ---------------------------------------------------------------- ipc

// 直接交给 macOS 默认浏览器；浏览器使用自己的登录态，小窗不复制 Cookie。
ipcMain.handle('open-creator-analysis', async (event) => {
  if (!win || win.isDestroyed() || event.sender !== win.webContents) return { ok: false, error: 'invalid_sender' };
  if (worksAccountBusy) return { ok: false, error: 'account_changed' };
  return openCreatorAnalysis(cfg, url => shell.openExternal(url), {
    browserId: appState.analysisBrowser || 'default',
    openApp: (appPath, url) => new Promise((resolve,reject) => {
      execFile('/usr/bin/open', ['-a', appPath, url], {timeout:8000}, err=>err ? reject(err) : resolve());
    }),
  });
});

ipcMain.handle('set-analysis-browser', (event, browserId) => {
  if (!win || win.isDestroyed() || event.sender !== win.webContents) return publicState();
  if (!installedBrowsers().some(b => b.id === browserId)) return publicState();
  appState.analysisBrowser = browserId;
  persistGlobalPrefs();
  pushState();
  return publicState();
});

ipcMain.handle('get-state', () => publicState());
ipcMain.handle('list-videos', () => listOwnWorks());

// 仅保存统计点和已提醒的里程碑。每个账号单独存放，不并行刷新旧作品。
function archivePath(id) {
  if (!/^\d+$/.test(String(id))) throw new Error('无效作品 ID');
  return path.join(acctDir, 'works', String(id) + '.json');
}

function prepareWorkSwitch(id) {
  const target = archivePath(id);
  let restored = { history: [], milestonesHit: {} };
  if (fs.existsSync(target)) {
    const data = JSON.parse(fs.readFileSync(target, 'utf8'));
    if (data.videoId !== id || !Array.isArray(data.history)) throw new Error('作品历史异常');
    restored = {
      history: normalizeHistory(data.history, id).filter(h => h.vid === id),
      milestonesHit: data.milestonesHit || {},
    };
  }
  if (cfg.videoId) {
    const { videoId, history, milestonesHit } = cfg;
    atomicWriteFile(archivePath(videoId), JSON.stringify({ videoId, history, milestonesHit }));
  }
  return restored;
}

async function saveVideo(payload) {
  const { videoUrl, publishedAt, auto, refreshMinutes, worksSelectionRevision } = payload || {};
  const selectionIsStale = () => worksAccountBusy > 0 || (worksSelectionRevision != null && worksSelectionRevision !== worksAccountRevision);
  if (selectionIsStale()) return { ok: false, stale: true, state: publicState() };
  const entryCtx = captureWriteCtx();
  if (typeof videoUrl === 'string') {
    const nextUrl = videoUrl.trim();
    const resolved = await resolveShortLink(nextUrl);
    if (!isWriteCtxCurrent(entryCtx) || selectionIsStale()) {
      return { ok: false, stale: true, state: publicState() };
    }
    // 先校验能否识别出视频 ID，通过前不改任何配置：无效链接不混存新 URL 与旧作品 ID
    const id = extractVideoId(resolved) || extractVideoId(nextUrl);
    if (!id) {
      logApp('save-video rejected: no video id in link, original config kept');
      return { ok: false, invalidLink: true, error: '没识别到视频链接，请检查后重试', state: publicState() };
    }
    if (id !== cfg.videoId) {
      let restored;
      try {
        restored = prepareWorkSwitch(id);
      } catch {
        return { ok: false, archiveError: true, error: '无法保存或读取历史，已取消切换', state: publicState() };
      }
      // 换了视频：发布时间/播放量等清空，交给抓取自动读；里程碑/专注基线/历史按新作品重新开始
      cfg.videoId = id;
      cfg.publishedAt = '';
      cfg.title = '';
      cfg.playCount = null;
      cfg.playUpdatedAt = 0;
      cfg.playSource = '';
      cfg.diggCount = null;
      cfg.commentCount = null;
      cfg.collectCount = null;
      cfg.shareCount = null;
      cfg.followerCount = null;
      cfg.ownerType = '';
      cfg.authorUid = '';
      cfg.playVisible = true;
      cfg.history = restored.history;
      cfg.milestonesHit = restored.milestonesHit;
      cfg.focusState = emptyFocusState(id);
      stateEpoch++;
    }
    cfg.videoUrl = nextUrl;
  }
  if (typeof publishedAt === 'string') {
    cfg.publishedAt = publishedAt ? new Date(publishedAt).toISOString() : '';
  }
  if (typeof auto === 'boolean') cfg.auto = auto;
  if (refreshMinutes != null) cfg.refreshMinutes = Number(refreshMinutes) || 10;
  saveCfg();
  scheduleRefresh();
  pushState();
  const r = await refreshNow();
  return { ...r, saved: true, state: publicState() };
}
ipcMain.handle('save-video', (_e, payload) => saveVideo(payload));

ipcMain.handle('set-metrics', (_e, payload) => {
  const p = payload || {};
  if (typeof p.showDigg === 'boolean') cfg.showDigg = p.showDigg;
  if (typeof p.showComment === 'boolean') cfg.showComment = p.showComment;
  if (typeof p.showFans === 'boolean') cfg.showFans = p.showFans;
  saveCfg();
  pushState();
  return publicState();
});

ipcMain.handle('manual-play', (_e, n) => {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) return publicState();
  const prevPlay = cfg.playCount != null && Number.isFinite(Number(cfg.playCount)) ? Number(cfg.playCount) : null;
  stateEpoch++; // 手动改数后，之前在路上的抓取结果作废，避免旧数据覆盖
  cfg.playCount = Math.round(v);
  cfg.playUpdatedAt = Date.now();
  cfg.playSource = '手动填写';
  cfg.history = appendPoint(cfg.history, buildPoint(cfg, Date.now()));
  saveCfg();
  setStatus('ok', '');
  scheduleRefresh();
  handlePlayMilestones(prevPlay, cfg.playCount);
  handleFocusUpdate(cfg.playCount);
  return publicState();
});

ipcMain.handle('get-trend', (_e, metric) => {
  const m = String(metric || '');
  const points = seriesForMetric(cfg.history, cfg.videoId, m);
  return {
    accountUid: activeUid,
    videoId: cfg.videoId,
    metric: m,
    points,
    limit: HISTORY_LIMIT,
    generatedAt: Date.now(),
  };
});

ipcMain.handle('set-focus', (_e, payload) => {
  const p = payload || {};
  const wasOn = !!cfg.focusMode;
  const prevReport = cfg.focusReport === 'hourly' ? 'hourly' : 'every100';
  if (typeof p.on === 'boolean') cfg.focusMode = p.on;
  if (p.report === 'every100' || p.report === 'hourly') cfg.focusReport = p.report;
  const play = cfg.ownerType !== 'other' ? parsePlayCount(cfg.playCount) : null;
  if (
    cfg.focusMode &&
    (!wasOn || prevReport !== cfg.focusReport || !cfg.focusState || cfg.focusState.vid !== (cfg.videoId || ''))
  ) {
    cfg.focusState = { vid: cfg.videoId || '', basePlay: play, lastReportPlay: play, lastReportAt: Date.now() };
  }
  saveCfg();
  pushState();
  return publicState();
});

ipcMain.handle('save-milestone-card', (_e, payload) => {
  const p = payload || {};
  const dataUrl = String(p.dataUrl || '');
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m) return { ok: false, error: '图片数据无效' };
  let buf = null;
  try {
    buf = Buffer.from(m[1], 'base64');
  } catch {
    return { ok: false, error: '图片数据无效' };
  }
  if (!buf || !buf.length) return { ok: false, error: '图片数据为空' };
  if (buf.length > 12 * 1024 * 1024) return { ok: false, error: '图片太大' };
  const vid = sanitizeUid(p.videoId || '');
  if (!vid || vid !== String(cfg.videoId || '')) {
    return { ok: false, error: '作品已切换，请重新打开纪念卡' };
  }
  const ms = Number(p.milestone);
  if (!Number.isFinite(ms) || ms <= 0) return { ok: false, error: '里程碑数值无效' };
  try {
    const dir = path.join(acctDir, 'cards');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `milestone-${Math.round(ms)}-${vid}-${Date.now()}.png`);
    atomicWriteFile(file, buf, 0o644);
    logApp(`milestone card saved video=${vid} milestone=${Math.round(ms)} file=${path.basename(file)}`);
    return { ok: true, path: file };
  } catch (e) {
    logApp(`milestone card save failed: ${String((e && e.message) || e)}`);
    return { ok: false, error: '保存失败' };
  }
});

ipcMain.handle('refresh', async () => {
  if (fetching) return { ok: false, busy: true };
  return refreshNow();
});

ipcMain.handle('login', async () => {
  openLoginWindow();
  return true;
});

ipcMain.handle('list-accounts', () => listKnownAccounts());

async function switchAccountForControl(uid) {
  if (worksAccountBusy > 0) return {ok:false,error:'account_changing'};
  return duringAccountChange(() => switchToAccount(uid));
}
ipcMain.handle('switch-account', async (_e, uid) => {
  const r = await switchAccountForControl(uid);
  return { ...r, state: publicState(), accounts: listKnownAccounts() };
});

// 退出当前账号：清掉它的主分区 cookie + 该账号的 session.json，并切到未登录模式；
// 其他账号记住的登录态不受影响，仍留在切换列表里
async function logoutAccount() {
  stopLoginPoll();
  if (loginWin && !loginWin.isDestroyed()) loginWin.close();
  const cur = activeUid;
  const exiting = !!cur && !isGuestUid(cur);
  const ses = session.fromPartition(PARTITION);
  try {
    await ses.clearStorageData({
      storages: ['cookies', 'localstorage', 'indexdb', 'cachestorage', 'serviceworkers', 'websql'],
    });
  } catch {}
  const loginSes = session.fromPartition(LOGIN_PARTITION);
  try {
    await loginSes.clearStorageData({
      storages: ['cookies', 'localstorage', 'indexdb', 'cachestorage', 'serviceworkers', 'websql'],
    });
  } catch {}
  // 只清当前账号记住的登录态；其他账号的凭据保留，还能点按切换
  let removedSession = 0;
  if (exiting) {
    try {
      removedSession = removeSessionFiles(cur) > 0 ? 1 : 0;
    } catch {}
  }
  webAcct = { loggedIn: false, nickname: '', uid: '' };
  webAuthState = 'guest';
  webAcctReady = true;
  logApp(`logout current uid=${exiting ? cur : 'guest'} removedSession=${removedSession}`);
  // 退出后进入未登录模式（guest 目录），继续用公开数据刷新
  await switchAccount(GUEST_UID);
  scheduleRefresh();
  if (cfg.videoId) {
    if (cfg.auto) refreshNow();
    else setStatus('idle', '');
  } else {
    setStatus('need_config', '还没填视频链接');
  }
  return publicState();
}
ipcMain.handle('logout', async () => {
  await duringAccountChange(logoutAccount);
  return publicState();
});

ipcMain.handle('set-auto', (_e, b) => {
  cfg.auto = !!b;
  saveCfg();
  scheduleRefresh();
  if (cfg.auto && cfg.videoId && status.kind !== 'fetching') refreshNow();
  return publicState();
});

ipcMain.handle('set-interval', (_e, m) => {
  cfg.refreshMinutes = Math.max(1, Number(m) || 10);
  saveCfg();
  scheduleRefresh();
  return publicState();
});

ipcMain.handle('set-login-item', (_e, b) => {
  cfg.openAtLogin = !!b;
  saveCfg();
  if (app.isPackaged) {
    try {
      app.setLoginItemSettings({ openAtLogin: cfg.openAtLogin, openAsHidden: true });
    } catch {}
  }
  return publicState();
});

ipcMain.handle('save-open', async (_e, payload) => {
  const p = payload || {};
  const oldKey = cfg.clientKey;
  if (typeof p.clientKey === 'string') cfg.clientKey = p.clientKey.trim();
  if (typeof p.clientSecret === 'string' && p.clientSecret.trim() !== '') cfg.clientSecret = p.clientSecret.trim();
  if (typeof p.redirectUri === 'string') cfg.redirectUri = p.redirectUri.trim() || 'http://127.0.0.1:8765/callback';
  if (typeof p.sourceMode === 'string' && ['auto', 'official', 'scrape'].includes(p.sourceMode)) cfg.sourceMode = p.sourceMode;
  if (cfg.clientKey !== oldKey) {
    // 换了应用，旧令牌作废
    cfg.accessToken = '';
    cfg.refreshToken = '';
    cfg.openId = '';
    cfg.accessExpiresAt = 0;
    cfg.refreshExpiresAt = 0;
    cfg.authScope = '';
  }
  saveCfg();
  pushState();
  if (p.startAuth) await startAuth();
  return publicState();
});

ipcMain.handle('start-auth', async () => {
  await startAuth();
  return publicState();
});

ipcMain.handle('disconnect-open', () => {
  cfg.accessToken = '';
  cfg.refreshToken = '';
  cfg.openId = '';
  cfg.accessExpiresAt = 0;
  cfg.refreshExpiresAt = 0;
  cfg.authScope = '';
  saveCfg();
  setStatus('need_auth', '已断开官方授权，需要时重新授权');
  return publicState();
});

ipcMain.handle('set-source', async (_e, m) => {
  cfg.sourceMode = ['auto', 'official', 'scrape'].includes(m) ? m : 'auto';
  saveCfg();
  pushState();
  if (cfg.videoId) refreshNow();
  return publicState();
});

ipcMain.handle('resize', (_e, expanded) => {
  expandWindow(!!expanded);
  return true;
});

ipcMain.handle('quit', () => {
  app.quit();
});

ipcMain.handle('open-external', (_e, url) => {
  if (/^https?:\/\//.test(url || '')) shell.openExternal(url);
});

// ---------------------------------------------------------------- lifecycle

app.whenReady().then(async () => {
  logApp(`start v${app.getVersion()} packaged=${app.isPackaged} argv=${process.argv.slice(1).join(' ')}`);
  const shotPath = process.env.WIDGET_SHOT;
  protectScrapeSession(session.fromPartition(PARTITION), logApp);
  protectScrapeSession(session.fromPartition(LOGIN_PARTITION), logApp);
  // 先把旧的明文 session.json 原子迁移成 safeStorage 加密的 session.enc，并检查能否解密
  migrateAllSessions();
  // 启动不自动退回 Guest；验证失败只显示状态，保留原账号配置。
  createWindow();
  win.webContents.once('did-finish-load', () => {
    const warning = currentSecurityWarning();
    if (warning) {
      if (win && !win.isDestroyed()) {
        win.webContents.send('notice', {
          id: ++noticeSeq,
          at: Date.now(),
          kind: 'security',
          title: '登录信息提示',
          body: warning,
          via: 'inwindow',
        });
      }
    }
  });
  scheduleRefresh();
  startFocusTimer();
  refreshWebAccount();

  if (!shotPath) {
    try {
      cliServer = await startCliServer(DATA_DIR, createCliDispatcher({
        getState: publicState, saveVideo, refresh: refreshNow, listVideos: listOwnWorks,
        listAccounts: listKnownAccounts, switchAccount: switchAccountForControl,
        getTrend: metric => ({ videoId: cfg.videoId, metric, points: seriesForMetric(cfg.history, cfg.videoId, metric), limit: HISTORY_LIMIT }),
      }));
    } catch (e) { logApp('CLI server unavailable: ' + (e.code || 'setup failed')); }
  }

  if (shotPath) {
    // headless screenshot mode for development verification
    win.webContents.once('did-finish-load', async () => {
      await sleep(800);
      const st = publicState();
      const now = Date.now();
      win.webContents.send('state', {
        ...st,
        videoId: '7458' + '392016581234567',
        title: '第一次做 AI 视频，播放量把我吓了一跳 #AIGC',
        publishedAt: new Date(now - 72.4 * 3600 * 1000).toISOString(),
        playCount: 128456,
        playUpdatedAt: now - 4 * 60000,
        playSource: '网页抓取',
        diggCount: 3421,
        commentCount: 286,
        followerCount: 12890,
        collectCount: 512,
        shareCount: 88,
        ownerType: 'self',
        playVisible: true,
        showDigg: true,
        showComment: true,
        showFans: true,
        webAcctReady: true,
        webLoggedIn: true,
        webNickname: '示例账号',
        sessionStart: now - 55 * 60000,
        history: [
          { t: now - 34 * 60000, play: 127890 },
          { t: now - 24 * 60000, play: 128100 },
          { t: now - 14 * 60000, play: 128310 },
          { t: now - 4 * 60000, play: 128456 },
        ],
        status: { kind: 'ok', msg: '' },
        nextRefreshAt: now + 6 * 60000,
        sourceMode: 'scrape',
        clientKey: '',
        hasSecret: false,
        redirectUri: '',
        authorized: false,
        openId: '',
        authExpiresAt: 0,
        authScope: '',
      });
      if (process.env.WIDGET_DEMO === 'expanded') {
        expandWindow(true);
        win.webContents.send('demo-expanded');
      }
      await sleep(1200);
      const img = await win.webContents.capturePage();
      fs.writeFileSync(shotPath, img.toPNG());
      app.quit();
    });
    return;
  }

  if (cfg.videoId && cfg.auto) {
    // give the window a moment to show up first
    setTimeout(() => refreshNow(), 1500);
  } else {
    setStatus(cfg.videoId ? 'idle' : 'need_config', cfg.videoId ? '' : '还没填视频链接');
  }
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', () => {
  if (cliServer) cliServer.close();
  if (loginPoll) clearInterval(loginPoll);
  if (refreshTimer) clearInterval(refreshTimer);
  if (focusTimer) clearInterval(focusTimer);
});
