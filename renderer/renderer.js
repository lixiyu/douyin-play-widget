'use strict';

const $ = (id) => document.getElementById(id);

const el = {
  main: $('main'),
  settings: $('settings'),
  trend: $('trend'),
  since: $('since'),
  play: $('play'),
  playBtn: $('play-trend-btn'),
  playUnit: $('play-unit'),
  focusTag: $('focus-tag'),
  currentTitle: $('current-title'),
  delta: $('delta'),
  metrics: $('metrics'),
  cellDigg: $('cell-digg'),
  cellComment: $('cell-comment'),
  cellFans: $('cell-fans'),
  mDigg: $('m-digg'),
  mComment: $('m-comment'),
  mFans: $('m-fans'),
  lblSlot1: $('lbl-slot1'),
  lblSlot2: $('lbl-slot2'),
  lblSlot3: $('lbl-slot3'),
  urlHint: $('url-hint'),
  intervalHint: $('interval-hint'),
  lblShow1: $('lbl-show1'),
  lblShow2: $('lbl-show2'),
  lblShow3: $('lbl-show3'),
  dot: $('status-dot'),
  statusText: $('status-text'),
  btnRefresh: $('btn-refresh'),
  btnAnalysis: $('btn-analysis'),
  fAnalysisBrowser: $('f-analysis-browser'),
  btnSettings: $('btn-settings'),
  btnCloseSettings: $('btn-close-settings'),
  btnCloseTrend: $('btn-close-trend'),
  trendTitle: $('trend-title'),
  trendTabs: $('trend-tabs'),
  trendChart: $('trend-chart'),
  trendStats: $('trend-stats'),
  fUrl: $('f-url'),
  myWorkSearch: $('my-work-search'),
  myWorkSelect: $('my-work-select'),
  myWorkStatus: $('my-work-status'),
  btnReloadWorks: $('btn-reload-works'),
  fAuto: $('f-auto'),
  fShowDigg: $('f-show-digg'),
  fShowComment: $('f-show-comment'),
  fShowFans: $('f-show-fans'),
  fInterval: $('f-interval'),
  fFocus: $('f-focus'),
  fFocusReport: $('f-focus-report'),
  fLoginItem: $('f-login-item'),
  btnSave: $('btn-save'),
  btnLogin: $('btn-login'),
  btnScan: $('btn-scan'),
  btnLogout: $('btn-logout'),
  acctList: $('acct-list'),
  webAcctRow: $('web-acct-row'),
  webAcctDot: $('web-acct-dot'),
  webAcctText: $('web-acct-text'),
  securityWarn: $('security-warn'),
  milestoneBanner: $('milestone-banner'),
  msTitle: $('ms-title'),
  msSub: $('ms-sub'),
  btnSaveCard: $('btn-save-card'),
  btnMsClose: $('btn-ms-close'),
  toast: $('toast'),
  btnQuit: $('btn-quit'),
};

let state = null;
let settingsOpen = false;

// ------------------------------------------------------------ format helpers

const pad = (n) => String(n).padStart(2, '0');

function fmtCount(n) {
  return Number(n).toLocaleString('en-US');
}

function fmtAgo(ts) {
  if (!ts) return '';
  const min = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (min < 1) return '刚刚更新';
  if (min < 60) return `${min} 分钟前更新`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} 小时前更新`;
  return `${Math.floor(h / 24)} 天前更新`;
}

function fmtCountdown(ts) {
  const sec = Math.max(0, Math.round((ts - Date.now()) / 1000));
  if (sec <= 0) return '即将刷新';
  if (sec < 60) return `${sec} 秒后刷新`;
  const m = Math.floor(sec / 60);
  return `${m} 分钟后刷新`;
}

function toLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fmtDate(ts) {
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function fmtDateTime(ts, withDate = true) {
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (!withDate) return hm;
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
}

function fmtAxis(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '';
  const abs = Math.abs(n);
  if (abs >= 100000000) return (n / 100000000).toFixed(abs >= 1000000000 ? 0 : 1).replace(/\.0$/, '') + '亿';
  if (abs >= 10000) return (n / 10000).toFixed(abs >= 100000 ? 0 : 1).replace(/\.0$/, '') + '万';
  return String(Math.round(n));
}

function renderSecurity() {
  if (!el.securityWarn) return;
  const msg = (state && state.securityWarning) || '';
  el.securityWarn.hidden = !msg;
  el.securityWarn.textContent = msg;
}

// ------------------------------------------------------------ render

function renderClock() {
  if (!state) return;

  const pub = state.publishedAt ? new Date(state.publishedAt) : null;
  if (!pub || isNaN(pub.getTime())) {
    el.since.textContent = '等待抓取发布时间…';
    return;
  }

  const ms = Math.max(0, Date.now() - pub.getTime());
  const totalSec = Math.floor(ms / 1000);
  const totalMin = Math.floor(totalSec / 60);
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;

  let text;
  if (totalSec < 3600) {
    text = `${m} 分 ${totalSec % 60} 秒`;
  } else if (d > 0) {
    text = h > 0 ? `${d} 天 ${h} 小时 ${m} 分` : `${d} 天 ${m} 分`;
  } else {
    text = `${h} 小时 ${m} 分`;
  }
  el.since.textContent = `已发布 ${text}`;
}

function primaryValueOf(h, other) {
  if (!h) return null;
  return other ? (h.digg != null ? h.digg : null) : (h.play != null ? h.play : null);
}
// Compact elapsed duration between the same two valid metric points used for the delta.
function fmtRefreshSpan(previous, latest, now = Date.now()) {
  if (![previous, latest, now].every(Number.isFinite) || previous <= 0 ||
      latest <= previous || latest > now) return '';
  const seconds = Math.floor((latest - previous) / 1000);
  if (seconds < 1) return '<1秒';
  if (seconds < 60) return `${seconds}秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}分`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}小时${minutes % 60 ? (minutes % 60) + '分' : ''}`;
  const days = Math.floor(hours / 24);
  if (days > 999) return '>999天';
  return `${days}天${hours % 24 ? (hours % 24) + '小时' : ''}`;
}

function renderStats() {
  if (!state) return;
  const other = state.ownerType === 'other';
  const title = String(state.title || '').trim() || (state.videoId ? '当前作品' : '抖音视频');
  el.currentTitle.textContent = title;
  el.currentTitle.title = title;
  const browserLabel = (state.analysisBrowsers || []).find(b=>b.id === state.analysisBrowser)?.label || '系统默认浏览器';
  const analysisLabel = state.ownerType === 'self' && /^\d{15,22}$/.test(String(state.videoId || ''))
    ? '打开当前作品的官方数据分析（' + browserLabel + '）' : '打开创作者中心数据列表（' + browserLabel + '）';
  el.btnAnalysis.title = analysisLabel;
  el.btnAnalysis.setAttribute('aria-label', '分析：' + analysisLabel);
  const focus = !!state.focusMode;
  el.focusTag.hidden = !focus;
  // 大字主指标：自己的作品是播放量；他人作品公开侧没有播放量，改显示点赞数
  const primary = other ? state.diggCount : state.playCount;
  if (focus) {
    el.play.textContent = '专注中';
    el.play.classList.add('focus');
    el.playUnit.textContent = state.focusReport === 'hourly' ? '每小时汇报' : '每满 100 次汇报';
  } else {
    el.play.classList.remove('focus');
    el.play.textContent = primary == null ? '—' : fmtCount(primary);
    el.playUnit.textContent = other ? '次点赞' : '次播放';
  }
  el.playBtn.title = focus ? '专注模式中已隐藏数字' : '点击查看最近 1000 个采样点的趋势';

  // 三格指标：自己 = 点赞 / 评论 / 粉丝；他人 = 评论 / 收藏 / 分享（点赞已是大字）
  const slots = other
    ? [
        { label: '评论', metric: 'comment', value: state.commentCount, show: state.showDigg !== false, cell: el.cellDigg, num: el.mDigg, lbl: el.lblSlot1 },
        { label: '收藏', metric: 'collect', value: state.collectCount, show: state.showComment !== false, cell: el.cellComment, num: el.mComment, lbl: el.lblSlot2 },
        { label: '分享', metric: 'share', value: state.shareCount, show: state.showFans !== false, cell: el.cellFans, num: el.mFans, lbl: el.lblSlot3 },
      ]
    : [
        { label: '点赞', metric: 'digg', value: state.diggCount, show: state.showDigg !== false, cell: el.cellDigg, num: el.mDigg, lbl: el.lblSlot1 },
        { label: '评论', metric: 'comment', value: state.commentCount, show: state.showComment !== false, cell: el.cellComment, num: el.mComment, lbl: el.lblSlot2 },
        { label: '粉丝', metric: 'follower', value: state.followerCount, show: state.showFans !== false, cell: el.cellFans, num: el.mFans, lbl: el.lblSlot3 },
      ];
  let anyShown = false;
  for (const sl of slots) {
    sl.lbl.textContent = sl.label;
    sl.cell.dataset.metric = sl.metric;
    sl.num.textContent = focus ? '•' : sl.value == null ? '—' : fmtCount(sl.value);
    sl.cell.style.display = sl.show ? '' : 'none';
    if (sl.show) anyShown = true;
  }
  el.metrics.style.display = anyShown ? '' : 'none';

  // 设置里三格开关的文案跟着模式走
  if (el.lblShow1) {
    el.lblShow1.textContent = other ? '评论数' : '点赞数';
    el.lblShow2.textContent = other ? '收藏数' : '评论数';
    el.lblShow3.textContent = other ? '分享数' : '粉丝数';
  }
  if (el.urlHint) {
    el.urlHint.textContent = other
      ? state.webLoggedIn
        ? '他人作品：显示公开的点赞、评论、收藏、分享，播放量仅作者可见'
        : '未登录：只显示公开的点赞、评论、收藏、分享；登录后可看自己作品的播放量'
      : '发布时间和播放量都会在抓取时自动读取';
  }
  if (el.intervalHint) el.intervalHint.style.display = other ? '' : 'none';
  if (el.fFocus) el.fFocus.checked = focus;
  if (el.fFocusReport) el.fFocusReport.value = state.focusReport === 'hourly' ? 'hourly' : 'every100';

  // 较上次：只比本次启动后的刷新记录、当前作品，且主指标确实涨了才显示；专注模式不显示数字
  const sessionStart = Number(state.sessionStart) || 0;
  const hist = (Array.isArray(state.history) ? state.history : []).filter(
    (h) => h && h.t >= sessionStart && (!h.vid || h.vid === state.videoId)
  );
  const points = hist.map((h) => ({ value: primaryValueOf(h, other), time: h.t }))
    .filter((p) => p.value != null);
  const prev = points[points.length - 2];
  const latest = points[points.length - 1];
  const diff = prev && latest ? latest.value - prev.value : 0;
  if (!focus && diff > 0) {
    const span = fmtRefreshSpan(prev.time, latest.time);
    el.delta.textContent = `较上次 +${fmtCount(diff)}${span ? ' · ' + span : ''}`;
    el.delta.title = span ? '两次有效采样之间的时间：' + span : '';
  } else {
    el.delta.textContent = '';
    el.delta.title = '';
  }
  el.delta.className = 'delta';
}

function renderStatus() {
  if (!state) return;
  const st = state.status || { kind: 'idle', msg: '' };
  let text = '';
  switch (st.kind) {
    case 'fetching':
      text = st.msg || '正在抓取播放量…';
      break;
    case 'error':
      text = st.msg || '抓取失败';
      if (state.playUpdatedAt) text += ` · 上次 ${fmtAgo(state.playUpdatedAt)}`;
      break;
    case 'need_login':
      text = st.msg || '未登录抖音 · 点 ⚙ 扫码登录';
      break;
    case 'need_auth':
      text = st.msg || '还需要授权官方接口 · 点 ⚙';
      break;
    case 'need_config':
      text = st.msg || '还没填视频链接 · 点 ⚙ 设置';
      break;
    case 'ok':
    case 'idle':
    default:
      if (state.playUpdatedAt) {
        text = fmtAgo(state.playUpdatedAt);
        if (state.auto) {
          text += state.nextRefreshAt ? ` · ${fmtCountdown(state.nextRefreshAt)}` : '';
        } else {
          text += ' · 自动刷新已关';
        }
      } else if (state.auto && state.nextRefreshAt) {
        text = `等待抓取 · ${fmtCountdown(state.nextRefreshAt)}`;
      } else {
        text = st.msg || '准备就绪';
      }
      break;
  }
  el.dot.className = 'dot ' + st.kind;
  el.statusText.textContent = text;
  el.statusText.title = text;
  el.btnRefresh.classList.toggle('spin', st.kind === 'fetching');
}

// 设置面板里“网页抓取”的登录状态提示
function renderWebAcct() {
  if (!state || !el.webAcctText) return;
  if (!state.webAcctReady) {
    el.webAcctText.textContent = '检查登录状态…';
    el.webAcctRow.classList.remove('online');
    el.webAcctDot.className = 'dot';
    if (el.acctList) el.acctList.hidden = true;
    return;
  }
  if (state.webAuthState === 'unknown' || state.webAuthState === 'required') {
    const label = state.webAuthState === 'required' ? '创作者中心需登录' : '登录状态待确认';
    el.webAcctText.textContent = state.webNickname ? label + '：' + state.webNickname : label;
    el.webAcctRow.classList.remove('online');
    el.webAcctDot.className = 'dot need_login';
  } else if (state.webLoggedIn) {
    el.webAcctText.textContent = state.webNickname ? `已登录：${state.webNickname}` : '已登录抖音网页';
    el.webAcctRow.classList.add('online');
    el.webAcctDot.className = 'dot ok';
  } else {
    el.webAcctText.textContent = '未登录（只看公开数据）';
    el.webAcctRow.classList.remove('online');
    el.webAcctDot.className = 'dot need_login';
  }
  if (el.acctList) el.acctList.hidden = !acctListOpen;
  if (el.btnLogout) el.btnLogout.disabled = !state.accountUid || state.accountUid === 'guest';
}

// ------------------------------------------------------------ 切换账号列表

let acctListOpen = false;
let acctBusy = false;
let knownAccounts = [];

function relistAccounts() {
  if (!el.acctList) return;
  const hasSaved = knownAccounts.some((a) => !a.guest);
  el.acctList.hidden = !acctListOpen || !hasSaved;
  if (!acctListOpen) return;
  el.acctList.innerHTML = '';
  el.acctList.classList.toggle('busy', acctBusy);
  if (!hasSaved) return;

  for (const a of knownAccounts) {
    if (a.guest) continue;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'acct-item' + (a.active ? ' active' : '');
    b.disabled = acctBusy;
    const name = document.createElement('span');
    name.className = 'acct-name';
    name.textContent = a.nickname || `账号 ${String(a.uid).slice(-4)}`;
    const tag = document.createElement('span');
    tag.className = 'acct-tag' + (a.active ? ' current' : '');
    tag.textContent = a.active ? '当前' : '点按切换';
    b.append(name, tag);
    b.addEventListener('click', () => pickAccount(a));
    el.acctList.appendChild(b);
  }
}

async function logoutCurrent() {
  if (acctBusy || !state || !state.accountUid || state.accountUid === 'guest') return;
  const name = state.webNickname || '当前账号';
  if (
    !window.confirm(
      `退出账号「${name}」？\n会清掉这个账号的登录信息，并把它从列表里移除；\n下次再用它需要重新扫码。\n其他账号不受影响。`
    )
  )
    return;
  acctBusy = true;
  relistAccounts();
  try {
    const st = await window.widget.logout();
    if (st) {
      state = st;
      renderAll();
    }
    try {
      knownAccounts = (await window.widget.listAccounts()) || [];
    } catch {
      knownAccounts = [];
    }
    if (!knownAccounts.some((a) => !a.guest)) acctListOpen = false;
  } finally {
    acctBusy = false;
    relistAccounts();
    renderWebAcct();
  }
}

async function toggleAccountList() {
  acctListOpen = !acctListOpen;
  if (acctListOpen) {
    try {
      knownAccounts = (await window.widget.listAccounts()) || [];
    } catch {
      knownAccounts = [];
    }
    // 一个已保存的账号都没有：列表没东西可显示，就不展开了（登录用上面的「扫码登录」）
    if (!knownAccounts.some((a) => !a.guest)) acctListOpen = false;
  }
  relistAccounts();
  renderWebAcct();
}

async function pickAccount(a) {
  if (acctBusy) return;
  if (a.active) {
    acctListOpen = false;
    relistAccounts();
    renderWebAcct();
    return;
  }
  if (!a.guest && !a.hasSession) {
    window.widget.login();
    return;
  }
  acctBusy = true;
  relistAccounts();
  try {
    const res = await window.widget.switchAccount(a.uid);
    if (res && Array.isArray(res.accounts)) knownAccounts = res.accounts;
    if (res && res.state) {
      state = res.state;
      renderAll();
    }
    if (res && res.ok) {
      acctListOpen = false;
    } else if (res && res.needScan) {
      window.widget.login();
    } else if (res && res.error === 'verification_unknown') {
      showToast('账号暂时无法验证，已保留登录信息，请稍后重试', 4000);
    }
  } finally {
    acctBusy = false;
    relistAccounts();
    renderWebAcct();
  }
}

function renderAll() {
  if (!state) return;
  renderClock();
  renderStats();
  renderStatus();
  renderWebAcct();
  renderSecurity();
}

// ------------------------------------------------------------ 趋势面板（按真实采样时间绘制）

const METRIC_LABELS = { play: '播放量', digg: '点赞数', comment: '评论数', follower: '粉丝数', collect: '收藏数', share: '分享数' };

let trendOpen = false;
let trendMetric = 'play';
let trendData = null;
let trendReqSeq = 0;

function trendMetricsForState() {
  if (!state) return ['play'];
  return state.ownerType === 'other' ? ['digg', 'comment', 'collect', 'share'] : ['play', 'digg', 'comment', 'follower'];
}

function primaryMetric() {
  return state && state.ownerType === 'other' ? 'digg' : 'play';
}

function renderTrendTabs() {
  if (!el.trendTabs) return;
  const list = trendMetricsForState();
  el.trendTabs.innerHTML = '';
  el.trendTabs.hidden = list.length <= 1;
  for (const m of list) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'trend-tab' + (m === trendMetric ? ' active' : '');
    b.dataset.metric = m;
    b.textContent = METRIC_LABELS[m] || m;
    b.addEventListener('click', () => {
      if (trendMetric === m) return;
      trendMetric = m;
      trendData = null;
      renderTrendTabs();
      loadTrend(m);
    });
    el.trendTabs.appendChild(b);
  }
}

function openTrend(metric) {
  if (!state) return;
  if (state.focusMode) {
    showToast('专注模式中已隐藏数字，关闭专注模式后可查看趋势');
    return;
  }
  const list = trendMetricsForState();
  trendMetric = list.includes(metric) ? metric : list[0];
  trendData = null;
  trendReqSeq++;
  // 与设置面板互斥
  settingsOpen = false;
  myWorksSeq++; // 取消面板中的过期请求，但保留同账号缓存。
  el.settings.classList.remove('open');
  trendOpen = true;
  el.trend.classList.add('open');
  el.main.style.visibility = 'hidden';
  window.widget.resize(true);
  renderTrendTabs();
  renderTrend();
  loadTrend(trendMetric);
}

function closeTrend() {
  trendOpen = false;
  trendMetric = 'play';
  trendData = null;
  trendReqSeq++; // 让还在路上的旧趋势响应失效
  if (!el.trend) return;
  el.trend.classList.remove('open');
  el.main.style.visibility = 'visible';
  window.widget.resize(false);
}

async function loadTrend(metric) {
  if (!state || !trendOpen) return;
  const seq = ++trendReqSeq;
  const expectUid = state.accountUid;
  const expectVid = state.videoId;
  let res = null;
  try {
    res = await window.widget.getTrend(metric);
  } catch {
    res = null;
  }
  // 防旧请求串写：序号、面板状态、指标、当前账号/作品任一对不上就丢弃
  if (seq !== trendReqSeq) return;
  if (!trendOpen || trendMetric !== metric) return;
  if (!state || !res) return;
  if (state.accountUid !== expectUid || state.videoId !== expectVid) return;
  if (res.accountUid !== state.accountUid || res.videoId !== state.videoId || res.metric !== metric) return;
  trendData = res;
  renderTrend();
}

function buildTrendSvg(points) {
  const NS = 'http://www.w3.org/2000/svg';
  const W = 288;
  // 趋势面板高度固定为展开后的卡片高度：按容器实际高度画图，避免大片留白
  const boxH = el.trendChart ? el.trendChart.clientHeight : 0;
  const H = boxH > 220 ? Math.min(560, Math.round(boxH - 8)) : 400;
  const padL = 40;
  const padR = 10;
  const padT = 14;
  const padB = 24;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', '趋势图');

  const vals = points.map((p) => p.v);
  let minV = Math.min(...vals);
  let maxV = Math.max(...vals);
  if (minV === maxV) {
    const padV = Math.max(1, Math.round(Math.abs(maxV) * 0.05));
    minV -= padV;
    maxV += padV;
  } else {
    const padV = (maxV - minV) * 0.12;
    minV -= padV;
    maxV += padV;
  }
  if (minV < 0) minV = 0;
  const tMin = points[0].t;
  const tMax = points[points.length - 1].t;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const xOf = (t) => (tMax === tMin ? padL + innerW / 2 : padL + ((t - tMin) / (tMax - tMin)) * innerW);
  const yOf = (v) => padT + (1 - (v - minV) / (maxV - minV || 1)) * innerH;

  const add = (tag, attrs, text) => {
    const n = document.createElementNS(NS, tag);
    if (attrs) for (const [k, val] of Object.entries(attrs)) n.setAttribute(k, String(val));
    if (text != null) n.textContent = text;
    svg.appendChild(n);
    return n;
  };

  // 网格与纵轴刻度
  const ticks = [maxV, minV + (maxV - minV) / 2, minV];
  for (const tv of ticks) {
    const y = yOf(tv);
    add('line', { x1: padL, y1: y, x2: W - padR, y2: y, stroke: 'rgba(255,255,255,0.07)', 'stroke-width': 1 });
    add('text', { x: padL - 5, y: y + 3, 'text-anchor': 'end', 'font-size': 8, fill: 'rgba(235,238,246,0.45)' }, fmtAxis(tv));
  }

  // 面积 + 折线
  const pts = points.map((p) => [xOf(p.t), yOf(p.v)]);
  if (pts.length >= 2) {
    const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`).join(' ');
    add('path', {
      d: `${line} L${pts[pts.length - 1][0].toFixed(2)} ${padT + innerH} L${pts[0][0].toFixed(2)} ${padT + innerH} Z`,
      fill: 'rgba(125,211,252,0.10)',
      stroke: 'none',
    });
    add('path', { d: line, fill: 'none', stroke: '#7dd3fc', 'stroke-width': 1.8, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' });
  }
  // 折线保留每个采样点。密集时只稀疏绘制圆点，始终标出最新值。
  let lastMarkerX = -Infinity;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const [x, y] = pts[i];
    const last = i === points.length - 1;
    if (!last && points.length > innerW / 3 && x - lastMarkerX < 3) continue;
    lastMarkerX = x;
    const c = add('circle', {
      cx: x.toFixed(2),
      cy: y.toFixed(2),
      r: last ? 3 : points.length > 50 ? 1.2 : 1.7,
      fill: last ? '#ffffff' : '#7dd3fc',
      stroke: last ? '#7dd3fc' : 'none',
      'stroke-width': last ? 1.5 : 0,
      opacity: last ? 1 : 0.8,
    });
    const t = document.createElementNS(NS, 'title');
    t.textContent = `${fmtDateTime(p.t)} · ${fmtCount(p.v)}`;
    c.appendChild(t);
  }

  // 横轴首尾时间
  add('text', { x: padL, y: H - 7, 'text-anchor': 'start', 'font-size': 8, fill: 'rgba(235,238,246,0.42)' }, fmtDateTime(tMin));
  add('text', { x: W - padR, y: H - 7, 'text-anchor': 'end', 'font-size': 8, fill: 'rgba(235,238,246,0.42)' }, fmtDateTime(tMax));
  return svg;
}

function renderTrend() {
  if (!el.trend) return;
  const label = METRIC_LABELS[trendMetric] || '数据';
  el.trendTitle.textContent = `${label}趋势`;
  el.trendChart.innerHTML = '';
  el.trendStats.innerHTML = '';
  const points = trendData && Array.isArray(trendData.points) ? trendData.points : [];
  if (!points.length) {
    const empty = document.createElement('div');
    empty.className = 'trend-empty';
    empty.textContent = '还没有这个指标的历史点\n刷新几次后会自动记录（最多展示最近 1000 个采样点）';
    el.trendChart.appendChild(empty);
    return;
  }
  el.trendChart.appendChild(buildTrendSvg(points));

  const first = points[0];
  const last = points[points.length - 1];
  const addRow = (k, v, cls) => {
    const row = document.createElement('div');
    row.className = 'trend-stat-row';
    const l = document.createElement('span');
    l.textContent = k;
    const r = document.createElement('span');
    r.className = 'trend-stat-val' + (cls ? ' ' + cls : '');
    r.textContent = v;
    row.append(l, r);
    el.trendStats.appendChild(row);
  };
  addRow('最新', `${fmtCount(last.v)} 次`);
  if (points.length >= 2) {
    const diff = last.v - first.v;
    addRow('区间变化', `${diff >= 0 ? '+' : ''}${fmtCount(diff)} 次`, diff > 0 ? 'up' : diff < 0 ? 'down' : '');
  }
  addRow('数据点', `${points.length} 个${trendData && trendData.limit ? `（上限 ${trendData.limit}）` : ''}`);
  addRow('时间范围', points.length >= 2 ? `${fmtDateTime(first.t)} → ${fmtDateTime(last.t)}` : fmtDateTime(first.t));
}

// ------------------------------------------------------------ 窗内提示 / 里程碑纪念卡

let toastTimer = null;
let milestoneNotice = null;

function showToast(text, ms = 5000) {
  if (!el.toast) return;
  el.toast.textContent = text;
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.toast.hidden = true;
  }, ms);
}

function hideToast() {
  if (!el.toast) return;
  clearTimeout(toastTimer);
  el.toast.hidden = true;
}

function showMilestoneBanner(n) {
  if (!el.milestoneBanner || !n) return;
  milestoneNotice = n;
  el.msTitle.textContent = `播放突破 ${fmtCount(n.milestone)}`;
  el.msSub.textContent = String(n.workTitle || state && state.title || '你的作品达到新里程碑').replace(/\s+/g, ' ').slice(0, 26);
  el.btnSaveCard.textContent = '纪念卡';
  el.btnSaveCard.disabled = false;
  el.milestoneBanner.hidden = false;
  hideToast();
}

function hideMilestoneBanner() {
  milestoneNotice = null;
  if (el.milestoneBanner) el.milestoneBanner.hidden = true;
}

function wrapCanvasText(ctx, text, maxWidth, maxLines) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  const chars = [...clean];
  const lines = [];
  let line = '';
  let consumed = 0;
  for (const ch of chars) {
    const test = line + ch;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      consumed += line.length;
      line = ch;
      if (lines.length >= maxLines) break;
    } else {
      line = test;
    }
  }
  if (line && lines.length < maxLines) {
    lines.push(line);
    consumed += line.length;
  } else if (lines.length >= maxLines && consumed < clean.length) {
    let lastLine = lines[maxLines - 1] || '';
    while (lastLine && ctx.measureText(lastLine + '…').width > maxWidth) lastLine = lastLine.slice(0, -1);
    lines[maxLines - 1] = lastLine + '…';
  }
  return lines;
}

function buildMilestoneCard(n) {
  const W = 720;
  const H = 960;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const font = '-apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';

  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#10131c');
  bg.addColorStop(0.55, '#172033');
  bg.addColorStop(1, '#0b0e16');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const glow = ctx.createRadialGradient(360, 250, 20, 360, 250, 430);
  glow.addColorStop(0, 'rgba(125,211,252,0.22)');
  glow.addColorStop(1, 'rgba(125,211,252,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  ctx.strokeStyle = 'rgba(255,255,255,0.12)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') ctx.roundRect(28, 28, W - 56, H - 56, 28);
  else ctx.rect(28, 28, W - 56, H - 56);
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(235,238,246,0.6)';
  ctx.font = `600 26px ${font}`;
  ctx.fillText('播 放 里 程 碑', 360, 168);

  ctx.fillStyle = 'rgba(125,211,252,0.9)';
  ctx.fillRect(330, 196, 60, 3);

  ctx.fillStyle = '#ffffff';
  ctx.font = `800 118px ${font}`;
  ctx.fillText(fmtCount(n.milestone), 360, 392);
  ctx.fillStyle = 'rgba(235,238,246,0.72)';
  ctx.font = `500 30px ${font}`;
  ctx.fillText('次 播 放', 360, 445);

  const title = String(n.workTitle || state && state.title || '我的作品').replace(/\s+/g, ' ').trim();
  ctx.fillStyle = 'rgba(229,235,255,0.9)';
  ctx.font = `500 25px ${font}`;
  const lines = wrapCanvasText(ctx, title, 580, 2);
  lines.forEach((ln, i) => ctx.fillText(ln, 360, 565 + i * 40));

  ctx.fillStyle = 'rgba(235,238,246,0.5)';
  ctx.font = `400 22px ${font}`;
  ctx.fillText(fmtDateTime(n.at || Date.now()), 360, 712);
  ctx.fillText(`累计播放 ${fmtCount(n.play)} 次`, 360, 754);

  ctx.fillStyle = 'rgba(235,238,246,0.34)';
  ctx.font = `500 20px ${font}`;
  ctx.fillText('抖音计时小窗', 360, 878);
  return canvas.toDataURL('image/png');
}

async function saveMilestoneCard() {
  if (!milestoneNotice || !state) return;
  const n = milestoneNotice;
  el.btnSaveCard.disabled = true;
  el.btnSaveCard.textContent = '保存中…';
  try {
    const dataUrl = buildMilestoneCard(n);
    const res = await window.widget.saveMilestoneCard({
      dataUrl,
      milestone: n.milestone,
      videoId: n.videoId,
    });
    if (res && res.ok) {
      el.btnSaveCard.textContent = '已保存';
      el.msSub.textContent = '纪念卡已保存到本机账号目录 cards 文件夹';
      showToast(`纪念卡已保存\n${res.path}`, 6000);
    } else {
      el.btnSaveCard.disabled = false;
      el.btnSaveCard.textContent = '纪念卡';
      showToast((res && res.error) || '保存失败，请重试', 4000);
    }
  } catch {
    el.btnSaveCard.disabled = false;
    el.btnSaveCard.textContent = '纪念卡';
    showToast('保存失败，请重试', 4000);
  }
}

// ------------------------------------------------------------ 设置

let myWorks = [], myWorksSeq = 0, myWorksKey = '', myWorksSelected = '', urlEditSeq = 0;
const accountKey = s => s ? [s.accountUid, s.worksAccountRevision, s.worksAccountBusy, s.webAcctReady, s.webLoggedIn].join('|') : '';

function renderMyWorks() {
  const query = el.myWorkSearch.value.trim().toLowerCase();
  const items = myWorks.filter(w => !query || String(w.title).toLowerCase().includes(query) || w.videoId.includes(query));
  const first = document.createElement('option');
  first.value = '';
  first.textContent = items.length ? '请选择作品（最新优先）' : (myWorks.length ? '没有匹配作品' : '暂无作品');
  el.myWorkSelect.replaceChildren(first);
  for (const w of items) {
    const o = document.createElement('option');
    o.value = w.videoUrl;
    const d = w.publishedAt ? new Date(w.publishedAt) : null;
    const date = d && !isNaN(d.getTime()) ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}` : '时间未知';
    o.textContent = date + '　' + (w.title || '未命名作品');
    el.myWorkSelect.appendChild(o);
  }
  if (items.some(w => w.videoUrl === myWorksSelected)) el.myWorkSelect.value = myWorksSelected;
  el.myWorkSelect.disabled = !items.length || el.btnSave.disabled;
  el.myWorkSearch.disabled = !myWorks.length;
}

function clearMyWorks() {
  myWorksSeq++;
  myWorks = [];
  myWorksSelected = '';
  myWorksKey = '';
  el.myWorkSearch.value = '';
  renderMyWorks();
  el.btnReloadWorks.disabled = true;
}

async function loadMyWorks() {
  const key = accountKey(state);
  if (myWorksKey !== key) clearMyWorks();
  myWorksKey = key;
  const seq = ++myWorksSeq;
  const stillCurrent = () => settingsOpen && seq === myWorksSeq && key === accountKey(state);
  if (!settingsOpen) return;
  el.btnReloadWorks.disabled = true;
  if (state && state.worksAccountBusy) { el.myWorkStatus.textContent = '正在切换账号…'; return; }
  if (!state || !state.webAcctReady) { el.myWorkStatus.textContent = '正在检查登录状态…'; return; }
  if (!state.webLoggedIn) { el.myWorkStatus.textContent = state.webAuthState === 'unknown' ? '登录状态暂无法确认，请刷新重试' : '请先登录抖音；也可手动填写视频链接'; if(state.webAuthState==='unknown') el.btnReloadWorks.disabled=false; return; }
  const hadList = myWorks.length > 0;
  el.myWorkStatus.textContent = hadList ? '正在刷新作品列表，保留上次结果…' : '正在读取作品列表…';
  const retain = text => { el.myWorkStatus.textContent = text + (hadList ? '，保留上次列表' : ''); };
  try {
    const out = await window.widget.listVideos();
    if (!stillCurrent()) return;
    if (out && out.error === 'need_login') {
      myWorks = []; myWorksSelected = ''; renderMyWorks();
      el.myWorkStatus.textContent = '登录失效，请重新扫码登录';
    } else if (out && out.complete) {
      myWorks = Array.isArray(out.works) ? out.works : [];
      myWorksSelected = myWorks.find(w => w.videoUrl === el.fUrl.value.trim())?.videoUrl || '';
      renderMyWorks();
      el.myWorkStatus.textContent = myWorks.length ? `共 ${myWorks.length} 条作品，选中即切换并抓取` : '当前账号暂无已发布作品';
    } else if (hadList) {
      retain(out?.error === 'access_denied' || out?.error === 'platform_error' ? '创作者中心暂不可访问，可重试' : '刷新未完成，可重试');
    } else if (Array.isArray(out && out.works) && out.works.length) {
      myWorks = out.works;
      myWorksSelected = myWorks.find(w => w.videoUrl === el.fUrl.value.trim())?.videoUrl || '';
      renderMyWorks();
      el.myWorkStatus.textContent = `已读取 ${myWorks.length} 条，列表不完整，可刷新重试`;
    } else {
      const errors = {account_changed:'账号已改变，请刷新', account_changing:'正在切换账号，请稍候', checking_login:'正在检查登录状态',access_denied:'创作者中心暂不可访问',platform_error:'创作者中心暂不可访问',timeout:'读取超时，请重试'};
      retain(errors[out && out.error] || '读取作品失败，请刷新重试');
    }
  } catch {
    if (stillCurrent()) retain('读取作品失败，请刷新重试');
  } finally {
    if (stillCurrent()) el.btnReloadWorks.disabled = false;
  }
}

function fillSettings() {
  if (!state) return;
  el.fUrl.value = state.videoUrl || '';
  el.fAuto.checked = !!state.auto;
  el.fShowDigg.checked = state.showDigg !== false;
  el.fShowComment.checked = state.showComment !== false;
  el.fShowFans.checked = state.showFans !== false;
  el.fInterval.value = String(state.refreshMinutes || 10);
  el.fFocus.checked = !!state.focusMode;
  el.fFocusReport.value = state.focusReport === 'hourly' ? 'hourly' : 'every100';
  el.fLoginItem.checked = !!state.openAtLogin;
  const browsers = state.analysisBrowsers || [{id:'default',label:'系统默认浏览器'}];
  el.fAnalysisBrowser.replaceChildren(...browsers.map(b=>new Option(b.label,b.id)));
  el.fAnalysisBrowser.value = browsers.some(b=>b.id === state.analysisBrowser) ? state.analysisBrowser : 'default';
}

function openSettings() {
  if (trendOpen) {
    trendOpen = false;
    trendData = null;
    trendReqSeq++;
    el.trend.classList.remove('open');
  }
  settingsOpen = true;
  fillSettings();
  if (myWorksKey === accountKey(state)) {
    // 先显示已有缓存，再后台刷新。取消过的未保存选择不能带回来。
    el.myWorkSearch.value = '';
    myWorksSelected = myWorks.find(w => w.videoUrl === el.fUrl.value.trim())?.videoUrl || '';
    renderMyWorks();
  }
  loadMyWorks();
  el.settings.classList.add('open');
  el.main.style.visibility = 'hidden';
  window.widget.resize(true);
}

function closeSettings() {
  settingsOpen = false;
  myWorksSeq++; // 不接收旧面板的返回结果，不清除同账号已拿到的作品。
  acctListOpen = false;
  relistAccounts();
  el.settings.classList.remove('open');
  el.main.style.visibility = 'visible';
  window.widget.resize(false);
}

// ------------------------------------------------------------ events

el.btnRefresh.addEventListener('click', async () => {
  if (state && state.status) {
    if (state.status.kind === 'need_config') {
      openSettings();
      return;
    }
    if (state.status.kind === 'need_login') {
      window.widget.login();
      return;
    }
  }
  await window.widget.refresh();
});

el.btnAnalysis.addEventListener('click', async () => {
  if (el.btnAnalysis.disabled) return;
  el.btnAnalysis.disabled = true;
  el.btnAnalysis.textContent = '打开中…';
  try {
    const r = await window.widget.openCreatorAnalysis();
    if (!r?.ok) showToast(r?.error === 'account_changed' ? '正在切换账号，请稍后重试' : '官方数据分析暂时无法打开，请重试', 4000);
    else if (r.fallback) showToast('所选浏览器不在，已用系统默认浏览器打开', 4000);
  } catch {
    showToast('官方数据分析暂时无法打开，请重试', 4000);
  } finally {
    el.btnAnalysis.disabled = false;
    el.btnAnalysis.textContent = '分析';
  }
});
el.btnSettings.addEventListener('click', openSettings);
el.btnCloseSettings.addEventListener('click', closeSettings);
el.btnReloadWorks.addEventListener('click', loadMyWorks);
el.myWorkSearch.addEventListener('input', renderMyWorks);
el.myWorkSelect.addEventListener('change', () => {
  if (!settingsOpen || el.btnSave.disabled || myWorksKey !== accountKey(state)) return;
  const selected = myWorks.find(w => w.videoUrl === el.myWorkSelect.value);
  if (!selected) return;
  myWorksSelected = selected.videoUrl;
  el.fUrl.value = selected.videoUrl;
  if (selected.videoId === state.videoId) return;
  // 历史作品选择立即保存并抓取，但保持设置页打开，方便继续调整其他设置。
  void saveVideoSettings({keepOpen: true});
});
el.fUrl.addEventListener('input', () => {
  urlEditSeq++;
  myWorksSelected = myWorks.find(w => w.videoUrl === el.fUrl.value.trim())?.videoUrl || '';
  el.myWorkSelect.value = myWorksSelected;
});

// 点击数字展开趋势（专注模式下禁止，避免泄露数字）
el.playBtn.addEventListener('click', () => {
  openTrend(primaryMetric());
});
for (const cell of [el.cellDigg, el.cellComment, el.cellFans]) {
  cell.addEventListener('click', () => {
    if (!state) return;
    const m = cell.dataset.metric;
    if (m) openTrend(m);
  });
}
el.btnCloseTrend.addEventListener('click', closeTrend);

el.btnSaveCard.addEventListener('click', () => {
  saveMilestoneCard();
});
el.btnMsClose.addEventListener('click', hideMilestoneBanner);

el.fFocus.addEventListener('change', async () => {
  const st = await window.widget.setFocus({ on: el.fFocus.checked, report: el.fFocusReport.value });
  if (st) {
    state = st;
    renderAll();
  }
});
el.fFocusReport.addEventListener('change', async () => {
  const st = await window.widget.setFocus({ on: el.fFocus.checked, report: el.fFocusReport.value });
  if (st) {
    state = st;
    renderAll();
  }
});

async function saveVideoSettings({keepOpen = false} = {}) {
  if (!settingsOpen || el.btnSave.disabled) return;
  el.btnSave.disabled = true;
  const draftSeq = urlEditSeq;
  const startKey = accountKey(state);
  const payload = {
    videoUrl: el.fUrl.value.trim(),
    auto: el.fAuto.checked,
    refreshMinutes: Number(el.fInterval.value) || 10,
    ...(myWorksSelected && myWorksSelected === el.fUrl.value.trim() && myWorksKey === accountKey(state)
      ? {worksSelectionRevision: state.worksAccountRevision} : {}),
  };
  if (keepOpen) {
    renderMyWorks();
    el.myWorkStatus.textContent = '正在切换作品并抓取…';
  } else closeSettings();
  try {
    const res = await window.widget.saveVideo(payload);
    if (res && res.state) {
      state = res.state;
      renderAll();
    }
    if (res && (res.invalidLink || res.archiveError || res.stale)) {
      // 无效链接：恢复原配置；自动选择时尊重用户是否已主动关闭面板。
      if (!keepOpen || (settingsOpen && (res.stale || draftSeq === urlEditSeq))) openSettings();
      showToast(res.stale ? '账号或作品已变化，请重新选择' : (res.error || '没识别到视频链接，请检查后重试'), 4500);
    } else if (keepOpen && settingsOpen && startKey === accountKey(state) && res?.saved) {
      // 如果用户在等待中手填其他链接，保留其新输入。
      if (draftSeq === urlEditSeq) {
        el.fUrl.value = state.videoUrl || '';
        myWorksSelected = myWorks.find(w => w.videoUrl === state.videoUrl)?.videoUrl || '';
      }
      el.myWorkStatus.textContent = res.ok ? '已切换并抓取，可继续调整设置' : '已切换，数据待刷新；可继续调整设置';
    }
  } catch {
    if (!keepOpen && !settingsOpen) openSettings();
    if (keepOpen && settingsOpen) el.myWorkStatus.textContent = '切换未完成，请重试';
    showToast('切换未完成，请重试', 4000);
  } finally {
    el.btnSave.disabled = false;
    if (settingsOpen) renderMyWorks();
  }
}
el.btnSave.addEventListener('click', saveVideoSettings);

el.fAuto.addEventListener('change', async () => {
  const st = await window.widget.setAuto(el.fAuto.checked);
  if (st) {
    state = st;
    renderAll();
  }
});

async function saveMetricVisibility() {
  const st = await window.widget.setMetrics({
    showDigg: el.fShowDigg.checked,
    showComment: el.fShowComment.checked,
    showFans: el.fShowFans.checked,
  });
  if (st) {
    state = st;
    renderAll();
  }
}

el.fShowDigg.addEventListener('change', saveMetricVisibility);
el.fShowComment.addEventListener('change', saveMetricVisibility);
el.fShowFans.addEventListener('change', saveMetricVisibility);

el.fInterval.addEventListener('change', async () => {
  const st = await window.widget.setIntervalMin(Number(el.fInterval.value));
  if (st) {
    state = st;
    renderAll();
  }
});

el.fAnalysisBrowser.addEventListener('change', async () => {
  el.fAnalysisBrowser.disabled = true;
  try {
    const st = await window.widget.setAnalysisBrowser(el.fAnalysisBrowser.value);
    if (st) { state = st; renderAll(); }
  } catch { showToast('浏览器设置保存失败，请重试', 4000); }
  finally { el.fAnalysisBrowser.disabled = false; }
});

el.fLoginItem.addEventListener('change', async () => {
  const st = await window.widget.setLoginItem(el.fLoginItem.checked);
  if (st) {
    state = st;
    renderAll();
  }
});

el.btnLogin.addEventListener('click', () => {
  toggleAccountList();
});

el.btnScan.addEventListener('click', () => {
  window.widget.login();
});

el.btnLogout.addEventListener('click', () => {
  logoutCurrent();
});

el.btnQuit.addEventListener('click', () => {
  window.widget.quit();
});

// ------------------------------------------------------------ boot

function applyIncomingState(s) {
  if (!s) return;
  const prev = state;
  const sameCtx = !!prev && prev.accountUid === s.accountUid && prev.videoId === s.videoId;
  state = s;
  if (accountKey(prev) !== accountKey(s)) {
    // 即使设置已关闭，换号或退出登录也立即清理旧账号缓存。
    clearMyWorks();
    if (settingsOpen) {
      if (!prev || prev.accountUid !== s.accountUid || s.worksAccountBusy || !s.webLoggedIn) fillSettings();
      loadMyWorks();
    }
  }
  if (prev && !sameCtx) {
    // 换账号/换作品：旧作品的趋势、里程碑横幅、上一条专注提示立即作废
    hideMilestoneBanner();
    hideToast();
    if (trendOpen) closeTrend();
  } else if (trendOpen) {
    if (!prev || prev.historyCount !== s.historyCount || prev.playUpdatedAt !== s.playUpdatedAt || prev.ownerType !== s.ownerType) {
      loadTrend(trendMetric);
    }
  }
  renderAll();
}

window.widget.onState((s) => {
  applyIncomingState(s);
});

window.widget.onNotice((n) => {
  if (!n) return;
  if (n.kind === 'milestone') {
    showMilestoneBanner(n);
  } else if (n.kind === 'focus') {
    // 系统通知不可用时才在窗内提示
    if (n.via === 'inwindow') showToast(`${n.title}：${n.body}`, 6000);
  } else if (n.kind === 'security') {
    showToast(n.body || n.title || '登录信息提示', 8000);
  }
});

window.widget.onDemoExpanded(() => {
  if (state) {
    openSettings();
  }
});

window.widget.getState().then((s) => {
  applyIncomingState(s);
  setInterval(renderAll, 1000);
});
