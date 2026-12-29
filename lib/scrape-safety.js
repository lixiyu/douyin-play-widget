'use strict';

// A background browser reads pages; it must never hand custom URLs to macOS.
// The deliberate system-browser action is handled separately by main-process shell.openExternal.
function safeNavigation(url) {
  try {
    const u = new URL(url);
    return ['http:', 'https:', 'data:', 'blob:'].includes(u.protocol) ||
      (u.protocol === 'about:' && ['blank','srcdoc'].includes(u.pathname));
  } catch { return false; }
}
function protectScrapeSession(ses, log = ()=>{}) {
  const permitted = permission => {
    if (permission === 'openExternal') { log('blocked external protocol permission'); return false; }
    return true;
  };
  ses.setPermissionCheckHandler((_wc, permission) => permitted(permission));
  ses.setPermissionRequestHandler((_wc, permission, callback) => callback(permitted(permission)));
}
function protectScrapeWindow(w, log = ()=>{}) {
  w.webContents.setWindowOpenHandler(() => ({action:'deny'}));
  for (const name of ['will-navigate','will-frame-navigate','will-redirect']) {
    w.webContents.on(name,(event, legacyUrl)=>{
      const url = event.url || legacyUrl;
      if (!safeNavigation(url)) { event.preventDefault(); log('blocked external navigation'); }
    });
  }
}
module.exports={safeNavigation,protectScrapeSession,protectScrapeWindow};
