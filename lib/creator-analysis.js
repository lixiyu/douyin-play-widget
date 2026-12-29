'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const DATA_CENTER = 'https://creator.douyin.com/creator-micro/data-center/content';
const BROWSERS = [
  ['safari', 'Safari', 'Safari.app'], ['chrome', 'Google Chrome', 'Google Chrome.app'],
  ['ego', 'ego lite', 'ego lite.app'], ['edge', 'Microsoft Edge', 'Microsoft Edge.app'],
  ['firefox', 'Firefox', 'Firefox.app'], ['brave', 'Brave', 'Brave Browser.app'],
  ['arc', 'Arc', 'Arc.app'], ['chromium', 'Chromium', 'Chromium.app'],
  ['vivaldi', 'Vivaldi', 'Vivaldi.app'], ['opera', 'Opera', 'Opera.app'],
  ['chrome-canary', 'Chrome Canary', 'Google Chrome Canary.app'],
];
function installedBrowsers(exists = fs.existsSync, dirs = ['/Applications', '/System/Applications', path.join(os.homedir(), 'Applications')]) {
  const out = [{id:'default', label:'系统默认浏览器', appPath:null}];
  for (const [id, label, file] of BROWSERS) {
    const appPath = dirs.map(dir=>path.join(dir,file)).find(p=>exists(p));
    if (appPath) out.push({id, label, appPath});
  }
  return out;
}

function creatorAnalysisUrl({ videoId, ownerType } = {}) {
  const id = String(videoId || '');
  if (ownerType !== 'self' || !/^\d{15,22}$/.test(id)) return DATA_CENTER;
  return 'https://creator.douyin.com/creator-micro/work-management/work-detail/' + id + '?enter_from=item_data';
}

function isCreatorUrl(url) {
  try { return new URL(url).origin === 'https://creator.douyin.com'; }
  catch { return false; }
}

async function openCreatorAnalysis(state, openExternal, options = {}) {
  try {
    const url = creatorAnalysisUrl(state);
    if (!isCreatorUrl(url)) return { ok: false, error: 'invalid_url' };
    const wanted = options.browserId || 'default';
    if (wanted !== 'default') {
      const selected = (options.browsers || installedBrowsers()).find(b => b.id === wanted && b.appPath);
      if (selected && options.openApp) {
        await options.openApp(selected.appPath, url);
        return { ok:true };
      }
      await openExternal(url);
      return {ok:true,fallback:true};
    }
    await openExternal(url);
    return { ok: true };
  } catch { return { ok: false, error: 'open_failed' }; }
}

module.exports = { creatorAnalysisUrl, isCreatorUrl, openCreatorAnalysis, installedBrowsers, DATA_CENTER };
