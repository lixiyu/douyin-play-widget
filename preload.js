'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('widget', {
  getState: () => ipcRenderer.invoke('get-state'),
  onState: (cb) => ipcRenderer.on('state', (_e, s) => cb(s)),
  onDemoExpanded: (cb) => ipcRenderer.on('demo-expanded', () => cb()),
  listVideos: () => ipcRenderer.invoke('list-videos'),
  openCreatorAnalysis: () => ipcRenderer.invoke('open-creator-analysis'),
  setAnalysisBrowser: (id) => ipcRenderer.invoke('set-analysis-browser', id),
  saveVideo: (payload) => ipcRenderer.invoke('save-video', payload),
  setManualPlay: (n) => ipcRenderer.invoke('manual-play', n),
  refresh: () => ipcRenderer.invoke('refresh'),
  login: () => ipcRenderer.invoke('login'),
  logout: () => ipcRenderer.invoke('logout'),
  listAccounts: () => ipcRenderer.invoke('list-accounts'),
  switchAccount: (uid) => ipcRenderer.invoke('switch-account', uid),
  setAuto: (b) => ipcRenderer.invoke('set-auto', b),
  setMetrics: (m) => ipcRenderer.invoke('set-metrics', m),
  getTrend: (metric) => ipcRenderer.invoke('get-trend', metric),
  saveMilestoneCard: (payload) => ipcRenderer.invoke('save-milestone-card', payload),
  setFocus: (payload) => ipcRenderer.invoke('set-focus', payload),
  onNotice: (cb) => ipcRenderer.on('notice', (_e, n) => cb(n)),
  setIntervalMin: (m) => ipcRenderer.invoke('set-interval', m),
  setLoginItem: (b) => ipcRenderer.invoke('set-login-item', b),
  saveOpen: (payload) => ipcRenderer.invoke('save-open', payload),
  startAuth: () => ipcRenderer.invoke('start-auth'),
  disconnectOpen: () => ipcRenderer.invoke('disconnect-open'),
  setSource: (m) => ipcRenderer.invoke('set-source', m),
  resize: (expanded) => ipcRenderer.invoke('resize', expanded),
  quit: () => ipcRenderer.invoke('quit'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
});
