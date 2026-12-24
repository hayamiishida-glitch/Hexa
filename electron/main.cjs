const { app, BrowserWindow, Menu, dialog, ipcMain, powerSaveBlocker, session, shell, systemPreferences } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createUpdater } = require('./updater.cjs');
const { createStorageManager } = require('./storage.cjs');
const { createPluginManager } = require('./plugins.cjs');
const { createVstBridgeManager } = require('./vstBridge.cjs');
const { createPackManager } = require('./packManager.cjs');
const { createSoundBankManager } = require('./soundbanks.cjs');

app.setName('Hexa');
// Allow Web Audio playback and previews without gesture blocks in the desktop app.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('enable-web-midi');
app.commandLine.appendSwitch('use-winrt-midi-api');

// Prevent OS/Chromium throttling so audio DSP keep rock-solid timing; keep AudioServiceSandbox
// enabled so Chromium audio stream glitches never take down the renderer process.
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-ipc-flooding-protection');
app.commandLine.appendSwitch(
  'disable-features',
  'WebRtcAllowInputVolumeAdjustment,CalculateNativeWinOcclusion'
);

// Unlock full PC GPU hardware acceleration (discrete GPU on hybrid laptops, zero-copy raster)
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('force_high_performance_gpu');
app.commandLine.appendSwitch('enable-unsafe-webgpu');

let mainWindow = null;
let updater = null;
let storageManager = null;
let pluginManager = null;
let vstBridgeManager = null;
let packManager = null;
let soundBankManager = null;
let allowForceClose = false;
let powerSaveBlockerId = null;
const isMac = process.platform === 'darwin';

function getSystemStats() {
  const cpuCount = Math.max(1, os.cpus().length);
  let hexaCpuSum = 0;
  let hexaWorkingSetKB = 0;

  try {
    const metrics = app.getAppMetrics();
    for (const proc of metrics) {
      if (proc && proc.cpu && Number.isFinite(proc.cpu.percentCPUUsage)) {
        hexaCpuSum += Math.max(0, proc.cpu.percentCPUUsage);
      }
      if (proc && proc.memory && Number.isFinite(proc.memory.workingSetSize)) {
        hexaWorkingSetKB += Math.max(0, proc.memory.workingSetSize);
      }
    }
  } catch {
    hexaCpuSum = Math.max(0, process.getCPUUsage().percentCPUUsage || 0);
    hexaWorkingSetKB = Math.round(process.memoryUsage().rss / 1024);
  }

  const appMemoryMB = Math.round(hexaWorkingSetKB / 1024);
  const totalMemMB = Math.round(os.totalmem() / (1024 * 1024));
  const hexaCpuPercent = Math.round(hexaCpuSum / cpuCount);

  return {
    cpuPercent: Math.max(0, Math.min(100, hexaCpuPercent)),
    ramUsedMB: appMemoryMB,
    ramTotalMB: totalMemMB,
    ramPercent: totalMemMB > 0 ? Math.min(100, Math.round((appMemoryMB / totalMemMB) * 100)) : 0,
    appMemoryMB,
  };
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function getAppIcon() {
  const iconFile = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
  if (app.isPackaged) {
    const resourceIcon = path.join(process.resourcesPath, 'icons', iconFile);
    if (fs.existsSync(resourceIcon)) {
      return resourceIcon;
    }
  }
  return path.join(__dirname, 'icons', iconFile);
}

function showLoadError(title, detail) {
  try {
    dialog.showErrorBox(title, detail);
  } catch {
    // Fallback if dialog is unavailable during teardown
  }
}

function setupAppMenu() {
  if (!isMac) {
    Menu.setApplicationMenu(null);
    return;
  }

  app.setAboutPanelOptions({
    applicationName: 'Hexa',
    applicationVersion: app.getVersion(),
    copyright: 'Copyright © 2026 Hexa Studio',
  });

  const template = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        {
          label: 'Check for Updates…',
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('hexa-updater:open-updates');
            }
            if (updater) {
              updater.checkForUpdates({ silent: false }).catch(() => {});
            }
          },
        },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { role: 'close' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  const iconPath = getAppIcon();

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    frame: false,
    backgroundColor: '#0b0d10',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      spellcheck: false,
      devTools: true,
    },
  });

  if (!isMac) {
    mainWindow.removeMenu();
  }

  let shown = false;
  const revealWindow = () => {
    if (shown) return;
    shown = true;
    clearTimeout(fallbackShowTimer);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
    }
  };

  // Fallback in case 'ready-to-show' does not fire on specific GPU/driver combinations.
  const fallbackShowTimer = setTimeout(revealWindow, 3000);

  mainWindow.once('ready-to-show', revealWindow);

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    revealWindow();
    showLoadError(
      'Hexa failed to load',
      `Unable to load interface (${errorCode}: ${errorDescription}).\n${validatedURL || ''}`
    );
  });

  mainWindow.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace && vstBridgeManager && vstBridgeManager.resetSession) {
      vstBridgeManager.resetSession().catch(() => {});
    }
  });

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit') return;
    console.error('[Hexa Main] Renderer gone:', details);
    if (vstBridgeManager && vstBridgeManager.resetSession) {
      vstBridgeManager.resetSession().catch(() => {});
    }
    showLoadError(
      'Hexa renderer stopped',
      `The audio workstation interface stopped unexpectedly (${details.reason}). Please restart Hexa.`
    );
  });

  mainWindow.on('maximize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('hexa-window:maximize-changed', true);
    }
  });

  mainWindow.on('unmaximize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('hexa-window:maximize-changed', false);
    }
  });

  mainWindow.on('close', (event) => {
    if (allowForceClose || !mainWindow || mainWindow.isDestroyed()) return;
    event.preventDefault();
    mainWindow.webContents.send('hexa-window:close-requested');
  });

  mainWindow.on('closed', () => {
    clearTimeout(fallbackShowTimer);
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });

  const devUrl = process.env.HEXA_DEV_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl).catch((err) => {
      revealWindow();
      showLoadError('Hexa failed to start', `Could not connect to ${devUrl}\n${err?.message || err}`);
    });
  } else {
    const entryHtml = path.join(__dirname, '..', 'dist', 'index.html');
    mainWindow.loadFile(entryHtml).catch((err) => {
      revealWindow();
      showLoadError('Hexa failed to start', `Could not load ${entryHtml}\n${err?.message || err}`);
    });
  }
}

if (hasSingleInstanceLock) {
  app.whenReady().then(async () => {
    // Elevate main process priority & prevent CPU core parking/suspension during DAW sessions
    try {
      if (os.setPriority && os.constants?.priority?.PRIORITY_HIGH !== undefined) {
        os.setPriority(process.pid, os.constants.priority.PRIORITY_HIGH);
      }
    } catch {
      // Ignore if OS policy forbids raising priority
    }
    try {
      powerSaveBlockerId = powerSaveBlocker.start('prevent-app-suspension');
    } catch {
      powerSaveBlockerId = null;
    }

    if (isMac && systemPreferences.askForMediaAccess) {
      systemPreferences.askForMediaAccess('microphone').catch(() => {});
    }

    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      if (
        permission === 'media' ||
        permission === 'audioCapture' ||
        permission === 'clipboard-sanitized-write' ||
        permission === 'clipboard-read' ||
        permission === 'midi' ||
        permission === 'midiSysex'
      ) {
        callback(true);
      } else {
        callback(false);
      }
    });

    session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
      return (
        permission === 'media' ||
        permission === 'audioCapture' ||
        permission === 'midi' ||
        permission === 'midiSysex' ||
        permission === 'clipboard-sanitized-write'
      );
    });

    ipcMain.handle('hexa-window:minimize', () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
    });

    ipcMain.handle('hexa-window:toggle-maximize', () => {
      if (!mainWindow || mainWindow.isDestroyed()) return false;
      if (mainWindow.isMaximized()) {
        mainWindow.unmaximize();
        return false;
      }
      mainWindow.maximize();
      return true;
    });

    ipcMain.handle('hexa-window:is-maximized', () => {
      if (!mainWindow || mainWindow.isDestroyed()) return false;
      return mainWindow.isMaximized();
    });

    ipcMain.handle('hexa-window:close', () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
    });

    ipcMain.handle('hexa-window:force-close', () => {
      allowForceClose = true;
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
    });

    storageManager = createStorageManager({ getMainWindow: () => mainWindow });

    ipcMain.handle('hexa-storage:get-config', () => storageManager.getResolvedConfig());
    ipcMain.handle('hexa-storage:scan-startup', () => storageManager.scanStartup());
    ipcMain.handle('hexa-storage:list-projects', () => storageManager.listProjects());
    ipcMain.handle('hexa-storage:save-project', (_event, project) => storageManager.saveProject(project));
    ipcMain.handle('hexa-storage:load-project', (_event, filePath) => storageManager.loadProject(filePath));
    ipcMain.handle('hexa-storage:delete-project', (_event, filePath) => storageManager.deleteProject(filePath));
    ipcMain.handle('hexa-storage:list-presets', () => storageManager.listPresets());
    ipcMain.handle('hexa-storage:save-preset', (_event, preset) => storageManager.savePreset(preset));
    ipcMain.handle('hexa-storage:delete-preset', (_event, id, scope) => storageManager.deletePreset(id, scope));
    ipcMain.handle('hexa-storage:pick-folder', (_event, kind, moveExisting) =>
      storageManager.pickAndMoveFolder(kind, moveExisting)
    );
    ipcMain.handle('hexa-storage:reset-folders', () => storageManager.resetFolders());
    ipcMain.handle('hexa-storage:open-folder', (_event, kind) => storageManager.openFolder(kind));
    ipcMain.handle('hexa-storage:clear-cache', () => storageManager.clearCache());
    ipcMain.handle('hexa-storage:list-samples', () => storageManager.listSamples());
    ipcMain.handle('hexa-storage:save-samples', (_event, items) => storageManager.saveSamples(items));
    ipcMain.handle('hexa-storage:read-audio-file', (_event, filePath) => storageManager.readAudioFile(filePath));
    ipcMain.handle('hexa-storage:pick-audio-files', () => storageManager.pickAudioFiles());
    ipcMain.handle('hexa-storage:relocate-sample', (_event, name) => storageManager.relocateSample(name));

    packManager = createPackManager({ storageManager, getMainWindow: () => mainWindow });
    ipcMain.handle('hexa-packs:get-dir', () => packManager.getPacksDir());
    ipcMain.handle('hexa-packs:list', () => packManager.listInstalledPacks());
    ipcMain.handle('hexa-packs:open-folder', () => packManager.openPacksFolder());
    ipcMain.handle('hexa-packs:download', (_event, url, packName) => packManager.downloadPackFromUrl(url, packName));
    ipcMain.handle('hexa-packs:cancel', () => packManager.cancelDownload());
    ipcMain.handle('hexa-packs:import-local', () => packManager.importLocalPackZip());

    soundBankManager = createSoundBankManager({ storageManager, getMainWindow: () => mainWindow });
    ipcMain.handle('hexa-soundbanks:list', () => soundBankManager.listSoundBanks());
    ipcMain.handle('hexa-soundbanks:download-core', (_event, customUrl) =>
      soundBankManager.downloadCorePack(customUrl)
    );
    ipcMain.handle('hexa-soundbanks:cancel', () => soundBankManager.cancelDownload());
    ipcMain.handle('hexa-soundbanks:import', () => soundBankManager.importLocalFile());
    ipcMain.handle('hexa-soundbanks:open-folder', () => soundBankManager.openFolder());

    pluginManager = createPluginManager();
    ipcMain.handle('hexa-plugins:get-state', () => pluginManager.getState());
    ipcMain.handle('hexa-plugins:scan', () => pluginManager.scanPlugins());
    ipcMain.handle('hexa-plugins:set-formats', (_event, formats) => pluginManager.setFormats(formats));
    ipcMain.handle('hexa-plugins:add-folder', () => pluginManager.addCustomFolder(() => mainWindow));
    ipcMain.handle('hexa-plugins:add-file', () => pluginManager.addPluginFile(() => mainWindow));
    ipcMain.handle('hexa-plugins:remove-folder', (_event, folderPath) => pluginManager.removeCustomFolder(folderPath));
    ipcMain.handle('hexa-plugins:toggle-plugin', (_event, id, enabled) => pluginManager.togglePluginEnabled(id, enabled));


    ipcMain.handle('hexa-system:get-stats', () => getSystemStats());

    const getMainHwndHex = () => {
      try {
        if (!mainWindow || mainWindow.isDestroyed()) return '';
        const buf = mainWindow.getNativeWindowHandle();
        if (!buf || buf.length < 4) return '';
        if (buf.length >= 8) {
          return buf.readBigUInt64LE(0).toString(16);
        }
        return buf.readUInt32LE(0).toString(16);
      } catch {
        return '';
      }
    };

    vstBridgeManager = createVstBridgeManager();
    vstBridgeManager.setEventListener((evt) => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (evt?.event === 'device_reset') {
        mainWindow.webContents.send('hexa-vst:device-reset', evt.payload || {});
      } else if (evt?.event === 'diagnostic') {
        mainWindow.webContents.send('hexa-vst:diagnostic', evt.entry || {});
      }
    });
    ipcMain.handle('hexa-vst:status', () => vstBridgeManager.getStatus());
    ipcMain.handle('hexa-vst:load', (_e, opts) => vstBridgeManager.loadPlugin(opts));
    ipcMain.handle('hexa-vst:unload', (_e, instanceId) => vstBridgeManager.unloadPlugin(instanceId));
    ipcMain.handle('hexa-vst:process-block', (_e, opts) => vstBridgeManager.processBlock(opts));
    ipcMain.handle('hexa-vst:send-midi', (_e, instanceId, events) => vstBridgeManager.sendMidi(instanceId, events));
    ipcMain.handle('hexa-vst:set-param', (_e, instanceId, paramId, value) =>
      vstBridgeManager.setParam(instanceId, paramId, value)
    );
    ipcMain.handle('hexa-vst:get-params', (_e, instanceId) => vstBridgeManager.getParams(instanceId));
    ipcMain.handle('hexa-vst:open-editor', (_e, instanceId) =>
      vstBridgeManager.openEditor(instanceId, getMainHwndHex())
    );
    ipcMain.handle('hexa-vst:close-editor', (_e, instanceId) => vstBridgeManager.closeEditor(instanceId));
    ipcMain.handle('hexa-vst:get-state', (_e, instanceId) => vstBridgeManager.getState(instanceId));
    ipcMain.handle('hexa-vst:set-state', (_e, instanceId, stateBase64) =>
      vstBridgeManager.setState(instanceId, stateBase64)
    );
    ipcMain.handle('hexa-vst:scan-native', (_e, folders) => vstBridgeManager.scanNativePlugins(folders));
    ipcMain.handle('hexa-vst:list-audio-devices', () => vstBridgeManager.listAudioDevices());
    ipcMain.handle('hexa-vst:list-midi-devices', () => vstBridgeManager.listMidiDevices());
    ipcMain.handle('hexa-vst:set-audio-device', (_e, opts) => vstBridgeManager.setAudioDevice(opts));
    ipcMain.handle('hexa-vst:open-audio-control-panel', () => vstBridgeManager.openAudioControlPanel());
    ipcMain.handle('hexa-vst:set-live-track', (_e, instanceId, enabled, monitor) =>
      vstBridgeManager.setLiveTrack(instanceId, enabled, monitor)
    );
    ipcMain.handle('hexa-vst:set-native-monitor', (_e, enabled) => vstBridgeManager.setNativeMonitor(enabled));
    ipcMain.handle('hexa-vst:start-native-recording', (_e, filePath) =>
      vstBridgeManager.startNativeRecording(filePath)
    );
    ipcMain.handle('hexa-vst:stop-native-recording', () => vstBridgeManager.stopNativeRecording());
    ipcMain.handle('hexa-vst:get-native-meters', () => vstBridgeManager.getNativeMeters());
    ipcMain.handle('hexa-vst:get-diagnostics', () => vstBridgeManager.getDiagnostics());

    updater = createUpdater({
      getMainWindow: () => mainWindow,
      onBeforeQuitForUpdate: () => {
        allowForceClose = true;
        if (updater && updater.stopScheduledChecks) updater.stopScheduledChecks();
        if (vstBridgeManager) vstBridgeManager.shutdown();
      },
    });

    ipcMain.handle('hexa-updater:get-state', () => updater.getState());
    ipcMain.handle('hexa-updater:check', () => updater.checkForUpdates({ silent: false }));
    ipcMain.handle('hexa-updater:download', () => updater.downloadUpdate());
    ipcMain.handle('hexa-updater:install', () => updater.installUpdate());
    ipcMain.handle('hexa-updater:open-release', () => updater.openReleasePage());
    ipcMain.handle('hexa-updater:update-config', (_event, cfg) => updater.updateConfig(cfg));

    setupAppMenu();
    // Ensure native C++ VST hosts (JUCE Hexa Native Host & hexa-vst-bridge) are running before the UI starts
    try {
      const hostStatus = await vstBridgeManager.prestart();
      console.log('[Hexa VST] Startup hosts:', hostStatus);
    } catch (err) {
      console.warn('[Hexa VST] Prestart warning:', err?.message || err);
    }
    createWindow();
    updater.scheduleStartupCheck();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  });

  app.on('before-quit', () => {
    if (powerSaveBlockerId !== null && powerSaveBlocker.isStarted(powerSaveBlockerId)) {
      powerSaveBlocker.stop(powerSaveBlockerId);
      powerSaveBlockerId = null;
    }
    if (updater && updater.stopScheduledChecks) updater.stopScheduledChecks();
    if (vstBridgeManager) vstBridgeManager.shutdown();
  });

  app.on('will-quit', () => {
    if (powerSaveBlockerId !== null && powerSaveBlocker.isStarted(powerSaveBlockerId)) {
      powerSaveBlocker.stop(powerSaveBlockerId);
      powerSaveBlockerId = null;
    }
    if (updater && updater.stopScheduledChecks) updater.stopScheduledChecks();
    if (vstBridgeManager) vstBridgeManager.shutdown();
  });

  app.on('window-all-closed', () => {
    if (!isMac) {
      app.quit();
    }
  });
}
