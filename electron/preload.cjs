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

contextBridge.exposeInMainWorld('hexaUpdater', {
  getState: () => ipcRenderer.invoke('hexa-updater:get-state'),
  checkForUpdates: () => ipcRenderer.invoke('hexa-updater:check'),
  downloadUpdate: () => ipcRenderer.invoke('hexa-updater:download'),
  installUpdate: () => ipcRenderer.invoke('hexa-updater:install'),
  openReleasePage: () => ipcRenderer.invoke('hexa-updater:open-release'),
  updateConfig: (cfg) => ipcRenderer.invoke('hexa-updater:update-config', cfg),
  onStateChange: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('hexa-updater:state-changed', listener);
    return () => ipcRenderer.removeListener('hexa-updater:state-changed', listener);
  },
  onOpenUpdates: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('hexa-updater:open-updates', listener);
    return () => ipcRenderer.removeListener('hexa-updater:open-updates', listener);
  },
});
