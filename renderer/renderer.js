'use strict';

const $ = (id) => document.getElementById(id);

const el = {
  main: $('main'),
  settings: $('settings'),
  since: $('since'),
  play: $('play'),
  delta: $('delta'),
  metrics: $('metrics'),
  cellDigg: $('cell-digg'),
  cellComment: $('cell-comment'),
  cellFans: $('cell-fans'),
  mDigg: $('m-digg'),
  mComment: $('m-comment'),
  mFans: $('m-fans'),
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
  btnLogout: $('btn-logout'),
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

function renderStats() {
  if (!state) return;

  if (state.playCount == null) {
    el.play.textContent = '—';
  } else {
    el.play.textContent = fmtCount(state.playCount);
  }

  el.mDigg.textContent = state.diggCount == null ? '—' : fmtCount(state.diggCount);
  el.mComment.textContent = state.commentCount == null ? '—' : fmtCount(state.commentCount);
  el.mFans.textContent = state.followerCount == null ? '—' : fmtCount(state.followerCount);

  const showDigg = state.showDigg !== false;
  const showComment = state.showComment !== false;
  const showFans = state.showFans !== false;
  el.cellDigg.style.display = showDigg ? '' : 'none';
  el.cellComment.style.display = showComment ? '' : 'none';
  el.cellFans.style.display = showFans ? '' : 'none';
  el.metrics.style.display = showDigg || showComment || showFans ? '' : 'none';

  // 只比较本次启动后的刷新记录：本次运行里已有两次以上刷新、且播放量确实涨了，才显示「较上次 +N」
  const sessionStart = Number(state.sessionStart) || 0;
  const hist = (Array.isArray(state.history) ? state.history : []).filter((h) => h && h.t >= sessionStart);
  let diff = 0;
  if (hist.length >= 2) {
    diff = hist[hist.length - 1].play - hist[hist.length - 2].play;
  }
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
    return;
  }
  if (state.webLoggedIn) {
    el.webAcctText.textContent = state.webNickname ? `已登录：${state.webNickname}` : '已登录抖音网页';
    el.webAcctRow.classList.add('online');
    el.webAcctDot.className = 'dot ok';
    el.btnLogin.textContent = '重新扫码登录 / 切换账号';
    el.btnLogout.disabled = false;
  } else {
    el.webAcctText.textContent = '未登录';
    el.webAcctRow.classList.remove('online');
    el.webAcctDot.className = 'dot need_login';
    el.btnLogin.textContent = '扫码登录抖音网页';
    el.btnLogout.disabled = true;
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
  window.widget.login();
});

el.btnLogout.addEventListener('click', async () => {
  if (!window.confirm('退出当前抖音登录？\n小窗会停止抓取，已保存的账号数据仍保留；重新扫码可登录其他账号。')) return;
  const st = await window.widget.logout();
  if (st) {
    state = st;
    renderAll();
  }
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
