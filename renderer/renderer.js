'use strict';

const $ = (id) => document.getElementById(id);

const el = {
  main: $('main'),
  settings: $('settings'),
  since: $('since'),
  play: $('play'),
  playUnit: $('play-unit'),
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
  btnSettings: $('btn-settings'),
  btnCloseSettings: $('btn-close-settings'),
  fUrl: $('f-url'),
  fAuto: $('f-auto'),
  fShowDigg: $('f-show-digg'),
  fShowComment: $('f-show-comment'),
  fShowFans: $('f-show-fans'),
  fInterval: $('f-interval'),
  fLoginItem: $('f-login-item'),
  btnSave: $('btn-save'),
  btnLogin: $('btn-login'),
  btnScan: $('btn-scan'),
  acctList: $('acct-list'),
  webAcctRow: $('web-acct-row'),
  webAcctDot: $('web-acct-dot'),
  webAcctText: $('web-acct-text'),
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

function renderStats() {
  if (!state) return;
  const other = state.ownerType === 'other';
  // 大字主指标：自己的作品是播放量；他人作品公开侧没有播放量，改显示点赞数
  const primary = other ? state.diggCount : state.playCount;
  el.play.textContent = primary == null ? '—' : fmtCount(primary);
  el.playUnit.textContent = other ? '次点赞' : '次播放';

  // 三格指标：自己 = 点赞 / 评论 / 粉丝；他人 = 评论 / 收藏 / 分享（点赞已是大字）
  const slots = other
    ? [
        { label: '评论', value: state.commentCount, show: state.showDigg !== false, cell: el.cellDigg, num: el.mDigg, lbl: el.lblSlot1 },
        { label: '收藏', value: state.collectCount, show: state.showComment !== false, cell: el.cellComment, num: el.mComment, lbl: el.lblSlot2 },
        { label: '分享', value: state.shareCount, show: state.showFans !== false, cell: el.cellFans, num: el.mFans, lbl: el.lblSlot3 },
      ]
    : [
        { label: '点赞', value: state.diggCount, show: state.showDigg !== false, cell: el.cellDigg, num: el.mDigg, lbl: el.lblSlot1 },
        { label: '评论', value: state.commentCount, show: state.showComment !== false, cell: el.cellComment, num: el.mComment, lbl: el.lblSlot2 },
        { label: '粉丝', value: state.followerCount, show: state.showFans !== false, cell: el.cellFans, num: el.mFans, lbl: el.lblSlot3 },
      ];
  let anyShown = false;
  for (const sl of slots) {
    sl.lbl.textContent = sl.label;
    sl.num.textContent = sl.value == null ? '—' : fmtCount(sl.value);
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

  // 较上次：只比本次启动后的刷新记录，且主指标确实涨了才显示
  const sessionStart = Number(state.sessionStart) || 0;
  const hist = (Array.isArray(state.history) ? state.history : []).filter((h) => h && h.t >= sessionStart);
  const vals = hist.map((h) => primaryValueOf(h, other)).filter((v) => v != null);
  let diff = 0;
  if (vals.length >= 2) diff = vals[vals.length - 1] - vals[vals.length - 2];
  if (diff > 0) {
    el.delta.textContent = `较上次 +${fmtCount(diff)}`;
  } else {
    el.delta.textContent = '';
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
  if (state.webLoggedIn) {
    el.webAcctText.textContent = state.webNickname ? `已登录：${state.webNickname}` : '已登录抖音网页';
    el.webAcctRow.classList.add('online');
    el.webAcctDot.className = 'dot ok';
  } else {
    el.webAcctText.textContent = '未登录（只看公开数据）';
    el.webAcctRow.classList.remove('online');
    el.webAcctDot.className = 'dot need_login';
  }
  if (el.acctList) el.acctList.hidden = !acctListOpen;
}

// ------------------------------------------------------------ 切换账号列表

let acctListOpen = false;
let acctBusy = false;
let knownAccounts = [];

function relistAccounts() {
  if (!el.acctList) return;
  el.acctList.hidden = !acctListOpen;
  if (!acctListOpen) return;
  el.acctList.innerHTML = '';
  el.acctList.classList.toggle('busy', acctBusy);

  const cur = knownAccounts.find((a) => a.active);
  const loggedIn = !!cur && !cur.guest;
  const hasSaved = knownAccounts.some((a) => !a.guest);

  // 列表头：退出当前账号（只清这个账号的 cookie 并把它从列表移除）
  if (hasSaved) {
    const head = document.createElement('div');
    head.className = 'acct-head';
    const title = document.createElement('span');
    title.className = 'acct-head-title';
    title.textContent = '已保存的账号';
    const out = document.createElement('button');
    out.type = 'button';
    out.className = 'acct-logout';
    out.textContent = '退出';
    out.title = loggedIn
      ? `退出当前账号${cur.nickname ? '：' + cur.nickname : ''}（清除它的登录 cookie）`
      : '当前是未登录模式，没有可退出的账号';
    out.disabled = acctBusy || !loggedIn;
    out.addEventListener('click', () => logoutCurrent(cur));
    head.append(title, out);
    el.acctList.appendChild(head);
  }

  for (const a of knownAccounts) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'acct-item' + (a.active ? ' active' : '');
    b.disabled = acctBusy;
    const name = document.createElement('span');
    name.className = 'acct-name';
    name.textContent = a.nickname || `账号 ${String(a.uid).slice(-4)}`;
    const tag = document.createElement('span');
    tag.className = 'acct-tag' + (a.active ? ' current' : '');
    tag.textContent = a.active ? '当前' : a.guest ? '公开数据' : '点按切换';
    b.append(name, tag);
    b.addEventListener('click', () => pickAccount(a));
    el.acctList.appendChild(b);
  }
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'acct-item acct-item-add';
  add.disabled = acctBusy;
  add.textContent = '＋ 扫码登录其他账号';
  add.addEventListener('click', () => window.widget.login());
  el.acctList.appendChild(add);
}

async function logoutCurrent(cur) {
  if (acctBusy || !cur || cur.guest) return;
  const name = cur.nickname || `账号 ${String(cur.uid).slice(-4)}`;
  if (
    !window.confirm(
      `退出账号「${name}」？\n清除这个账号的登录 cookie，并从账号列表里移除；下次再用它需要重新扫码。\n其他账号不受影响，未登录也能继续看公开数据。`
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
}

// ------------------------------------------------------------ settings

function fillSettings() {
  if (!state) return;
  el.fUrl.value = state.videoUrl || '';
  el.fAuto.checked = !!state.auto;
  el.fShowDigg.checked = state.showDigg !== false;
  el.fShowComment.checked = state.showComment !== false;
  el.fShowFans.checked = state.showFans !== false;
  el.fInterval.value = String(state.refreshMinutes || 10);
  el.fLoginItem.checked = !!state.openAtLogin;
}

function openSettings() {
  settingsOpen = true;
  fillSettings();
  el.settings.classList.add('open');
  el.main.style.visibility = 'hidden';
  window.widget.resize(true);
}

function closeSettings() {
  settingsOpen = false;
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

el.btnSettings.addEventListener('click', openSettings);
el.btnCloseSettings.addEventListener('click', closeSettings);

el.btnSave.addEventListener('click', async () => {
  const payload = {
    videoUrl: el.fUrl.value.trim(),
    auto: el.fAuto.checked,
    refreshMinutes: Number(el.fInterval.value) || 10,
  };
  state = { ...state, ...payload };
  closeSettings();
  el.btnSave.disabled = true;
  try {
    const res = await window.widget.saveVideo(payload);
    if (res && res.state) {
      state = res.state;
      renderAll();
    }
  } finally {
    el.btnSave.disabled = false;
  }
});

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

el.btnQuit.addEventListener('click', () => {
  window.widget.quit();
});

// ------------------------------------------------------------ boot

window.widget.onState((s) => {
  state = s;
  renderAll();
});

window.widget.onDemoExpanded(() => {
  if (state) {
    openSettings();
  }
});

window.widget.getState().then((s) => {
  state = s;
  renderAll();
  setInterval(renderAll, 1000);
});
