const { contextBridge, ipcRenderer, webFrame } = require('electron');

contextBridge.exposeInMainWorld('nexhub', {
  isElectron: true,
  whenReady: () => ipcRenderer.invoke('nexhub:when-ready'),
  request: (method, path, body, upload) => ipcRenderer.invoke('nexhub:request', { method, path, body, upload }),
  openUpload: (rel) => ipcRenderer.invoke('nexhub:openUpload', rel),
  openUploadInBrowser: (rel) => ipcRenderer.invoke('nexhub:openUploadInBrowser', rel),
  openLink: (url) => ipcRenderer.invoke('nexhub:openLink', url),
  pickFolder: (defaultPath) => ipcRenderer.invoke('nexhub:pickFolder', defaultPath),
  getDataDir: () => ipcRenderer.invoke('nexhub:getDataDir'),
  openDataDir: () => ipcRenderer.invoke('nexhub:openDataDir'),
  getVersion: () => ipcRenderer.invoke('nexhub:getVersion'),
  getUpdateState: () => ipcRenderer.invoke('nexhub:update:state'),
  checkForUpdates: () => ipcRenderer.invoke('nexhub:update:check'),
  downloadUpdate: () => ipcRenderer.invoke('nexhub:update:download'),
  installUpdate: () => ipcRenderer.invoke('nexhub:update:install'),
  openReleases: () => ipcRenderer.invoke('nexhub:update:openReleases'),
  getUpdateSettings: () => ipcRenderer.invoke('nexhub:update:settings'),
  updateUpdateSettings: (patch) => ipcRenderer.invoke('nexhub:update:set-settings', patch),
  dismissWhatsNew: () => ipcRenderer.invoke('nexhub:update:dismiss-whats-new'),
  setZoomFactor: (factor) => webFrame.setZoomFactor(factor),
  lang: {
    getState: () => ipcRenderer.invoke('nexhub:lang:state'),
    setMode: (mode) => ipcRenderer.invoke('nexhub:lang:set-mode', mode),
    onChanged: (callback) => {
      if (typeof callback !== 'function') return () => {};
      const listener = (event, payload) => callback(payload);
      ipcRenderer.on('nexhub:lang:changed', listener);
      return () => ipcRenderer.removeListener('nexhub:lang:changed', listener);
    }
  },
  onScriptEvent: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (event, payload) => callback(payload);
    ipcRenderer.on('nexhub:script:event', listener);
    return () => ipcRenderer.removeListener('nexhub:script:event', listener);
  },
  onUpdateEvent: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (event, payload) => callback(payload);
    ipcRenderer.on('nexhub:update:event', listener);
    return () => ipcRenderer.removeListener('nexhub:update:event', listener);
  },
  onNavigate: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (event, payload) => callback(payload);
    ipcRenderer.on('nexhub:navigate', listener);
    return () => ipcRenderer.removeListener('nexhub:navigate', listener);
  },
  onQuickCaptureSaved: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (event, payload) => callback(payload);
    ipcRenderer.on('nexhub:quick-capture:saved', listener);
    return () => ipcRenderer.removeListener('nexhub:quick-capture:saved', listener);
  },
  onApiPresence: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (event, payload) => callback(payload);
    ipcRenderer.on('nexhub:api:presence', listener);
    return () => ipcRenderer.removeListener('nexhub:api:presence', listener);
  },
  notifications: {
    state: () => ipcRenderer.invoke('nexhub:notifications:state'),
    list: () => ipcRenderer.invoke('nexhub:notifications:list'),
    update: (patch) => ipcRenderer.invoke('nexhub:notifications:update', patch),
    markRead: (id) => ipcRenderer.invoke('nexhub:notifications:read', id),
    markAllRead: () => ipcRenderer.invoke('nexhub:notifications:read-all'),
    clear: () => ipcRenderer.invoke('nexhub:notifications:clear'),
    check: () => ipcRenderer.invoke('nexhub:notifications:check'),
    onEvent: (callback) => {
      if (typeof callback !== 'function') return () => {};
      const listener = (event, payload) => callback(payload);
      ipcRenderer.on('nexhub:notification', listener);
      return () => ipcRenderer.removeListener('nexhub:notification', listener);
    }
  }
});
