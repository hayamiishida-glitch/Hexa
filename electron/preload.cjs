const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('hexaWindow', {
  isDesktop: true,
  minimize: () => ipcRenderer.invoke('hexa-window:minimize'),
  toggleMaximize: () => ipcRenderer.invoke('hexa-window:toggle-maximize'),
  isMaximized: () => ipcRenderer.invoke('hexa-window:is-maximized'),
  close: () => ipcRenderer.invoke('hexa-window:close'),
  onMaximizeChange: (callback) => {
    const listener = (_event, maximized) => callback(Boolean(maximized));
    ipcRenderer.on('hexa-window:maximize-changed', listener);
    return () => ipcRenderer.removeListener('hexa-window:maximize-changed', listener);
  },
});
