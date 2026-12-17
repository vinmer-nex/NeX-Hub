const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nexhubPanel', {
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
    ipcRenderer.on('browser:panel:data', listener);
    return () => ipcRenderer.removeListener('browser:panel:data', listener);
  },
  onHighlight: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (event, payload) => callback(payload);
    ipcRenderer.on('browser:panel:highlight', listener);
    return () => ipcRenderer.removeListener('browser:panel:highlight', listener);
  },
  action: (payload) => ipcRenderer.send('browser:panel:action', payload || {}),
  resize: (height) => ipcRenderer.send('browser:panel:resize', height),
  close: () => ipcRenderer.send('browser:panel:action', { type: 'close' })
});
