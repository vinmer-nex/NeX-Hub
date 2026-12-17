const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nexhubPreview', {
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
  onData: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (event, payload) => callback(payload);
    ipcRenderer.on('browser:preview:data', listener);
    return () => ipcRenderer.removeListener('browser:preview:data', listener);
  }
});
