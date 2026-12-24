const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('hexaWindow', {
  isDesktop: true,
  minimize: () => ipcRenderer.invoke('hexa-window:minimize'),
  toggleMaximize: () => ipcRenderer.invoke('hexa-window:toggle-maximize'),
  isMaximized: () => ipcRenderer.invoke('hexa-window:is-maximized'),
  close: () => ipcRenderer.invoke('hexa-window:close'),
  forceClose: () => ipcRenderer.invoke('hexa-window:force-close'),
  onMaximizeChange: (callback) => {
    const listener = (_event, maximized) => callback(Boolean(maximized));
    ipcRenderer.on('hexa-window:maximize-changed', listener);
    return () => ipcRenderer.removeListener('hexa-window:maximize-changed', listener);
  },
  onCloseRequested: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('hexa-window:close-requested', listener);
    return () => ipcRenderer.removeListener('hexa-window:close-requested', listener);
  },
});

contextBridge.exposeInMainWorld('hexaStorage', {
  getConfig: () => ipcRenderer.invoke('hexa-storage:get-config'),
  scanStartup: () => ipcRenderer.invoke('hexa-storage:scan-startup'),
  listProjects: () => ipcRenderer.invoke('hexa-storage:list-projects'),
  saveProject: (project) => ipcRenderer.invoke('hexa-storage:save-project', project),
  loadProject: (filePath) => ipcRenderer.invoke('hexa-storage:load-project', filePath),
  deleteProject: (filePath) => ipcRenderer.invoke('hexa-storage:delete-project', filePath),
  listPresets: () => ipcRenderer.invoke('hexa-storage:list-presets'),
  savePreset: (preset) => ipcRenderer.invoke('hexa-storage:save-preset', preset),
  deletePreset: (id, scope) => ipcRenderer.invoke('hexa-storage:delete-preset', id, scope),
  pickFolder: (kind, moveExisting = true) => ipcRenderer.invoke('hexa-storage:pick-folder', kind, moveExisting),
  resetFolders: () => ipcRenderer.invoke('hexa-storage:reset-folders'),
  openFolder: (kind) => ipcRenderer.invoke('hexa-storage:open-folder', kind),
  clearCache: () => ipcRenderer.invoke('hexa-storage:clear-cache'),
  listSamples: () => ipcRenderer.invoke('hexa-storage:list-samples'),
  saveSamples: (items) => ipcRenderer.invoke('hexa-storage:save-samples', items),
  readAudioFile: (filePath) => ipcRenderer.invoke('hexa-storage:read-audio-file', filePath),
  pickAudioFiles: () => ipcRenderer.invoke('hexa-storage:pick-audio-files'),
  relocateSample: (name) => ipcRenderer.invoke('hexa-storage:relocate-sample', name),
});

contextBridge.exposeInMainWorld('hexaPlugins', {
  getState: () => ipcRenderer.invoke('hexa-plugins:get-state'),
  scan: () => ipcRenderer.invoke('hexa-plugins:scan'),
  setFormats: (formats) => ipcRenderer.invoke('hexa-plugins:set-formats', formats),
  addFolder: () => ipcRenderer.invoke('hexa-plugins:add-folder'),
  addFile: () => ipcRenderer.invoke('hexa-plugins:add-file'),
  removeFolder: (folderPath) => ipcRenderer.invoke('hexa-plugins:remove-folder', folderPath),
  togglePlugin: (id, enabled) => ipcRenderer.invoke('hexa-plugins:toggle-plugin', id, enabled),
});

contextBridge.exposeInMainWorld('hexaSystem', {
  getStats: () => ipcRenderer.invoke('hexa-system:get-stats'),
});

contextBridge.exposeInMainWorld('hexaVst', {
  getStatus: () => ipcRenderer.invoke('hexa-vst:status'),
  loadPlugin: (opts) => ipcRenderer.invoke('hexa-vst:load', opts),
  unloadPlugin: (instanceId) => ipcRenderer.invoke('hexa-vst:unload', instanceId),
  processBlock: (opts) => ipcRenderer.invoke('hexa-vst:process-block', opts),
  sendMidi: (instanceId, events) => ipcRenderer.invoke('hexa-vst:send-midi', instanceId, events),
  setParam: (instanceId, paramId, value) => ipcRenderer.invoke('hexa-vst:set-param', instanceId, paramId, value),
  getParams: (instanceId) => ipcRenderer.invoke('hexa-vst:get-params', instanceId),
  openEditor: (instanceId) => ipcRenderer.invoke('hexa-vst:open-editor', instanceId),
  closeEditor: (instanceId) => ipcRenderer.invoke('hexa-vst:close-editor', instanceId),
  getState: (instanceId) => ipcRenderer.invoke('hexa-vst:get-state', instanceId),
  setState: (instanceId, stateBase64) => ipcRenderer.invoke('hexa-vst:set-state', instanceId, stateBase64),
  scanNativePlugins: (folders) => ipcRenderer.invoke('hexa-vst:scan-native', folders),
  listAudioDevices: () => ipcRenderer.invoke('hexa-vst:list-audio-devices'),
  listMidiDevices: () => ipcRenderer.invoke('hexa-vst:list-midi-devices'),
  setAudioDevice: (opts) => ipcRenderer.invoke('hexa-vst:set-audio-device', opts),
  openAudioControlPanel: () => ipcRenderer.invoke('hexa-vst:open-audio-control-panel'),
  setLiveTrack: (instanceId, enabled, monitor) =>
    ipcRenderer.invoke('hexa-vst:set-live-track', instanceId, enabled, monitor),
  setNativeMonitor: (enabled) => ipcRenderer.invoke('hexa-vst:set-native-monitor', enabled),
  startNativeRecording: (filePath) => ipcRenderer.invoke('hexa-vst:start-native-recording', filePath),
  stopNativeRecording: () => ipcRenderer.invoke('hexa-vst:stop-native-recording'),
  getNativeMeters: () => ipcRenderer.invoke('hexa-vst:get-native-meters'),
  getDiagnostics: () => ipcRenderer.invoke('hexa-vst:get-diagnostics'),
  onDeviceReset: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('hexa-vst:device-reset', listener);
    return () => ipcRenderer.removeListener('hexa-vst:device-reset', listener);
  },
  onDiagnostic: (callback) => {
    const listener = (_event, entry) => callback(entry);
    ipcRenderer.on('hexa-vst:diagnostic', listener);
    return () => ipcRenderer.removeListener('hexa-vst:diagnostic', listener);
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

contextBridge.exposeInMainWorld('hexaPacks', {
  getPacksDir: () => ipcRenderer.invoke('hexa-packs:get-dir'),
  listInstalledPacks: () => ipcRenderer.invoke('hexa-packs:list'),
  openPacksFolder: () => ipcRenderer.invoke('hexa-packs:open-folder'),
  downloadFromUrl: (url, packName) => ipcRenderer.invoke('hexa-packs:download', url, packName),
  cancelDownload: () => ipcRenderer.invoke('hexa-packs:cancel'),
  importLocalZip: () => ipcRenderer.invoke('hexa-packs:import-local'),
  onProgress: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('hexa-packs:progress', listener);
    return () => ipcRenderer.removeListener('hexa-packs:progress', listener);
  },
});

contextBridge.exposeInMainWorld('hexaSoundBanks', {
  list: () => ipcRenderer.invoke('hexa-soundbanks:list'),
  downloadCorePack: (customManifestUrl) => ipcRenderer.invoke('hexa-soundbanks:download-core', customManifestUrl),
  cancelDownload: () => ipcRenderer.invoke('hexa-soundbanks:cancel'),
  importLocalFile: () => ipcRenderer.invoke('hexa-soundbanks:import'),
  openFolder: () => ipcRenderer.invoke('hexa-soundbanks:open-folder'),
  onProgress: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('hexa-soundbanks:progress', listener);
    return () => ipcRenderer.removeListener('hexa-soundbanks:progress', listener);
  },
});

