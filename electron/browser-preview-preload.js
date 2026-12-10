const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nexhubPreview', {
  onData: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (event, payload) => callback(payload);
    ipcRenderer.on('browser:preview:data', listener);
    return () => ipcRenderer.removeListener('browser:preview:data', listener);
  }
});
