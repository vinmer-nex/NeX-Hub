const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  if (typeof callback !== 'function') return () => {};
  const listener = (event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('nexhubBrowser', {
  // Навигация
  navigate: (url) => ipcRenderer.send('browser:navigate', url),
  back: () => ipcRenderer.send('browser:back'),
  forward: () => ipcRenderer.send('browser:forward'),
  reload: () => ipcRenderer.send('browser:reload'),
  stop: () => ipcRenderer.send('browser:stop'),
  retry: () => ipcRenderer.send('browser:retry'),
  proceedUnsafe: () => ipcRenderer.send('browser:proceedUnsafe'),
  copyUrl: () => ipcRenderer.send('browser:copyUrl'),
  openExternal: () => ipcRenderer.send('browser:openExternal'),
  toggleDevTools: () => ipcRenderer.send('browser:toggleDevTools'),

  // Вкладки
  newTab: () => ipcRenderer.send('browser:newTab'),
  closeTab: (id) => ipcRenderer.send('browser:closeTab', id),
  activateTab: (id) => ipcRenderer.send('browser:activateTab', id),
  moveTab: (fromId, toId, after) => ipcRenderer.send('browser:moveTab', fromId, toId, !!after),
  reopenTab: () => ipcRenderer.send('browser:reopenTab'),
  tabMuted: (id, muted) => ipcRenderer.send('browser:tab:setMuted', id, !!muted),
  chromeHeight: (height) => ipcRenderer.send('browser:chromeHeight', height),
  tabContextMenu: (id, anchor) => ipcRenderer.send('browser:tab:context', id, anchor || null),
  tabPreview: (payload) => ipcRenderer.send('browser:tab:preview', payload || {}),

  // Масштаб и поиск по странице
  zoom: (op) => ipcRenderer.send('browser:zoom', op),
  find: (query, options) => ipcRenderer.send('browser:find', query, options || {}),
  stopFind: () => ipcRenderer.send('browser:find:stop'),
  onFindResult: (callback) => subscribe('browser:find:result', callback),
  onFindClosed: (callback) => subscribe('browser:find:closed', callback),

  // Стартовая страница
  newTabData: () => ipcRenderer.invoke('browser:newtab:data'),

  // Выпадающая панель
  openPanel: (kind, query, anchor) => ipcRenderer.invoke('browser:panel:open', kind, query, anchor),
  closePanel: () => ipcRenderer.send('browser:panel:close'),
  highlightSuggestion: (index) => ipcRenderer.send('browser:panel:highlight', index),

  // Закладки и история
  bookmarksList: (query) => ipcRenderer.invoke('browser:bookmarks:list', query),
  toggleBookmark: (payload) => ipcRenderer.invoke('browser:bookmarks:toggle', payload),
  removeBookmark: (id) => ipcRenderer.invoke('browser:bookmarks:remove', id),
  historyList: (query) => ipcRenderer.invoke('browser:history:list', query),
  removeHistory: (id) => ipcRenderer.invoke('browser:history:remove', id),
  clearHistory: () => ipcRenderer.invoke('browser:history:clear'),

  // Настройки браузера
  getPreferences: () => ipcRenderer.invoke('browser:prefs:get'),
  setPreferences: (prefs) => ipcRenderer.invoke('browser:prefs:set', prefs),

  // Загрузки
  downloadsList: () => ipcRenderer.invoke('browser:downloads:list'),
  downloadsAction: (id, op) => ipcRenderer.invoke('browser:downloads:action', { id, op }),

  // События
  onState: (callback) => subscribe('browser:state', callback),
  onTabs: (callback) => subscribe('browser:tabs', callback),
  onCommand: (callback) => subscribe('browser:command', callback),
  onPanelClosed: (callback) => subscribe('browser:panel:closed', callback),
  onSuggestions: (callback) => subscribe('browser:suggestions:update', callback),
  onNotice: (callback) => subscribe('browser:notice', callback),
  onDownloads: (callback) => subscribe('browser:downloads', callback)
});
