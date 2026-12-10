const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nexhubQuickCapture', {
  getContext: () => ipcRenderer.invoke('nexhub:quick-capture:context'),
  submit: (payload) => ipcRenderer.invoke('nexhub:quick-capture:submit', payload),
  close: () => ipcRenderer.invoke('nexhub:quick-capture:close'),
  openMain: (payload) => ipcRenderer.invoke('nexhub:quick-capture:open-main', payload),
  onShow: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = () => callback();
    ipcRenderer.on('quick-capture:show', listener);
    return () => ipcRenderer.removeListener('quick-capture:show', listener);
  }
});
