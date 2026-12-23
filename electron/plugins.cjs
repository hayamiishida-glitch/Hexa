const { app, dialog } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

function getPluginsConfigPath() {
  return path.join(app.getPath('userData'), 'hexa-plugins-config.json');
}

function getDefaultFormats() {
  return {
    vst2: true,
    vst3: true,
    au: process.platform === 'darwin',
    aax: true,
  };
}

function readPluginConfig() {
  const defaults = {
    enabledFormats: getDefaultFormats(),
    customPaths: [],
    disabledIds: [],
    plugins: [],
    lastScannedAt: null,
  };
  try {
    const cfgPath = getPluginsConfigPath();
    if (!fs.existsSync(cfgPath)) return defaults;
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return defaults;
    return {
      enabledFormats: { ...defaults.enabledFormats, ...(parsed.enabledFormats || {}) },
      customPaths: Array.isArray(parsed.customPaths)
        ? parsed.customPaths.filter((p) => typeof p === 'string' && p.trim())
        : [],
      disabledIds: Array.isArray(parsed.disabledIds)
        ? parsed.disabledIds.filter((id) => typeof id === 'string')
        : [],
      plugins: Array.isArray(parsed.plugins) ? parsed.plugins : [],
      lastScannedAt: typeof parsed.lastScannedAt === 'number' ? parsed.lastScannedAt : null,
    };
  } catch {
    return defaults;
  }
}

function writePluginConfig(cfg) {
  try {
    fs.mkdirSync(path.dirname(getPluginsConfigPath()), { recursive: true });
    fs.writeFileSync(getPluginsConfigPath(), JSON.stringify(cfg, null, 2), 'utf8');
  } catch {
    // ignore
  }
}

function getStandardLocations() {
  const home = os.homedir();
  const docsHexaPlugins = (() => {
    try {
      return path.join(app.getPath('documents'), 'Hexa Studio', 'Plugins');
    } catch {
      return path.join(home, 'Documents', 'Hexa Studio', 'Plugins');
    }
  })();

  const locations = [];
  const add = (dirPath, formats, source = 'system') => {
    if (!dirPath) return;
    locations.push({ path: path.resolve(dirPath), formats, source });
  };

  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const commonFiles = process.env.CommonProgramFiles || path.join(pf, 'Common Files');
    const commonFiles86 = process.env['CommonProgramFiles(x86)'] || path.join(pf86, 'Common Files');
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');

    add(path.join(commonFiles, 'VST3'), ['vst3'], 'system');
    add(path.join(commonFiles86, 'VST3'), ['vst3'], 'system');
    add(path.join(localAppData, 'Programs', 'Common', 'VST3'), ['vst3'], 'system');

    add(path.join(pf, 'VSTPlugins'), ['vst2'], 'system');
    add(path.join(pf, 'Steinberg', 'VstPlugins'), ['vst2'], 'system');
    add(path.join(pf86, 'VSTPlugins'), ['vst2'], 'system');
    add(path.join(pf86, 'Steinberg', 'VstPlugins'), ['vst2'], 'system');
    add(path.join(commonFiles, 'VST2'), ['vst2'], 'system');

    add(path.join(commonFiles, 'Avid', 'Audio', 'Plug-Ins'), ['aax'], 'system');
  } else if (process.platform === 'darwin') {
    add('/Library/Audio/Plug-Ins/VST3', ['vst3'], 'system');
    add(path.join(home, 'Library/Audio/Plug-Ins/VST3'), ['vst3'], 'system');
    add('/Library/Audio/Plug-Ins/VST', ['vst2'], 'system');
    add(path.join(home, 'Library/Audio/Plug-Ins/VST'), ['vst2'], 'system');
    add('/Library/Audio/Plug-Ins/Components', ['au'], 'system');
    add(path.join(home, 'Library/Audio/Plug-Ins/Components'), ['au'], 'system');
    add('/Library/Application Support/Avid/Audio/Plug-Ins', ['aax'], 'system');
  } else {
    add('/usr/lib/vst3', ['vst3'], 'system');
    add('/usr/local/lib/vst3', ['vst3'], 'system');
    add(path.join(home, '.vst3'), ['vst3'], 'system');
    add('/usr/lib/vst', ['vst2'], 'system');
    add('/usr/local/lib/vst', ['vst2'], 'system');
    add(path.join(home, '.vst'), ['vst2'], 'system');
    add(path.join(home, '.lxvst'), ['vst2'], 'system');
  }

  // App dependency / bundled plugin directories
  if (process.resourcesPath) {
    add(path.join(process.resourcesPath, 'plugins'), ['vst2', 'vst3', 'au', 'aax'], 'dependency');
  }
  add(path.join(app.getAppPath(), 'plugins'), ['vst2', 'vst3', 'au', 'aax'], 'dependency');
  add(docsHexaPlugins, ['vst2', 'vst3', 'au', 'aax'], 'dependency');

  return locations;
}

function tryReadVst3Vendor(bundlePath, fallbackVendor) {
  try {
    const infoPath = path.join(bundlePath, 'Contents', 'Resources', 'moduleinfo.json');
    if (fs.existsSync(infoPath)) {
      const info = JSON.parse(fs.readFileSync(infoPath, 'utf8'));
      if (info && typeof info.FactoryInfo?.Vendor === 'string' && info.FactoryInfo.Vendor.trim()) {
        return info.FactoryInfo.Vendor.trim();
      }
      if (info && typeof info.Name === 'string' && info.Name.trim()) {
        return fallbackVendor;
      }
    }
  } catch {
    // ignore malformed moduleinfo.json
  }
  return fallbackVendor;
}

function getBundleSize(targetPath) {
  try {
    const stat = fs.statSync(targetPath);
    if (stat.isFile()) return stat.size;
    // Quick shallow size for bundles
    let total = 0;
    const stack = [targetPath];
    let visited = 0;
    while (stack.length > 0 && visited < 40) {
      const cur = stack.pop();
      visited += 1;
      for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
        const full = path.join(cur, entry.name);
        if (entry.isFile()) {
          total += fs.statSync(full).size;
        } else if (entry.isDirectory()) {
          stack.push(full);
        }
      }
    }
    return total;
  } catch {
    return 0;
  }
}

function cleanPluginName(fileName) {
  return fileName
    .replace(/\.(vst3|vst|dll|so|component|aaxplugin)$/i, '')
    .trim();
}

function inferVendorFromPath(fullPath, rootDir) {
  const rel = path.relative(rootDir, fullPath);
  const parts = rel.split(path.sep).filter(Boolean);
  if (parts.length > 1) {
    return parts[0];
  }
  return 'External VST';
}

function createPluginManager() {
  function getState() {
    const cfg = readPluginConfig();
    const disabledSet = new Set(cfg.disabledIds);
    const standardLocations = getStandardLocations().map((loc) => ({
      ...loc,
      exists: fs.existsSync(loc.path),
    }));
    const customLocations = cfg.customPaths.map((dirPath) => ({
      path: dirPath,
      exists: fs.existsSync(dirPath),
    }));
    const plugins = cfg.plugins.map((plugin) => ({
      ...plugin,
      enabled: !disabledSet.has(plugin.id),
    }));
    return {
      enabledFormats: cfg.enabledFormats,
      customPaths: cfg.customPaths,
      customLocations,
      standardLocations,
      plugins,
      lastScannedAt: cfg.lastScannedAt,
    };
  }

  function scanPlugins() {
    const cfg = readPluginConfig();
    const enabledFormats = cfg.enabledFormats;
    const disabledSet = new Set(cfg.disabledIds);

    const searchRoots = [
      ...getStandardLocations(),
      ...cfg.customPaths.map((p) => ({
        path: path.resolve(p),
        formats: ['vst2', 'vst3', 'au', 'aax'],
        source: 'custom',
      })),
    ];

    const seenPaths = new Set();
    const found = [];

    const matchesFormat = (entryName, allowedFormats) => {
      const lower = entryName.toLowerCase();
      if (lower.endsWith('.vst3') && enabledFormats.vst3 && allowedFormats.includes('vst3')) return 'VST3';
      if (lower.endsWith('.component') && enabledFormats.au && allowedFormats.includes('au')) return 'AU';
      if (lower.endsWith('.aaxplugin') && enabledFormats.aax && allowedFormats.includes('aax')) return 'AAX';
      if (
        enabledFormats.vst2 &&
        allowedFormats.includes('vst2') &&
        (lower.endsWith('.vst') ||
          (process.platform === 'win32' && lower.endsWith('.dll')) ||
          (process.platform === 'linux' && lower.endsWith('.so')))
      ) {
        return 'VST2';
      }
      return null;
    };

    const walk = (dirPath, rootDir, allowedFormats, source, depth) => {
      if (depth > 4 || !fs.existsSync(dirPath)) return;
      let entries;
      try {
        entries = fs.readdirSync(dirPath, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of entries) {
        const fullPath = path.join(dirPath, entry.name);
        const norm = fullPath.toLowerCase();
        const detectedFormat = matchesFormat(entry.name, allowedFormats);

        if (detectedFormat) {
          if (!seenPaths.has(norm)) {
            seenPaths.add(norm);
            const id = `ext_${Buffer.from(norm).toString('base64').replace(/[^a-z0-9]/gi, '').slice(0, 20)}`;
            const baseVendor = inferVendorFromPath(fullPath, rootDir);
            const vendor =
              detectedFormat === 'VST3' && entry.isDirectory()
                ? tryReadVst3Vendor(fullPath, baseVendor)
                : baseVendor;
            found.push({
              id,
              name: cleanPluginName(entry.name),
              format: detectedFormat,
              vendor,
              filePath: fullPath,
              source,
              enabled: !disabledSet.has(id),
              sizeBytes: getBundleSize(fullPath),
            });
          }
          // Bundle directories like .vst3/.component/.aaxplugin should not be walked internally
          continue;
        }

        if (entry.isDirectory()) {
          // Skip common non-plugin support directories
          const skipName = entry.name.toLowerCase();
          if (skipName === 'node_modules' || skipName === '.git' || skipName === 'resources') continue;
          walk(fullPath, rootDir, allowedFormats, source, depth + 1);
        }
      }
    };

    for (const loc of searchRoots) {
      walk(loc.path, loc.path, loc.formats, loc.source, 0);
    }

    found.sort((a, b) => a.name.localeCompare(b.name));
    cfg.plugins = found;
    cfg.lastScannedAt = Date.now();
    writePluginConfig(cfg);

    return { ok: true, state: getState() };
  }

  function setFormats(partialFormats) {
    const cfg = readPluginConfig();
    cfg.enabledFormats = {
      ...cfg.enabledFormats,
      ...(partialFormats && typeof partialFormats === 'object' ? partialFormats : {}),
    };
    writePluginConfig(cfg);
    return scanPlugins();
  }

  async function addCustomFolder(getMainWindow) {
    const win = getMainWindow();
    const res = await dialog.showOpenDialog(win || undefined, {
      title: 'Select Custom VST / Plugin Folder',
      properties: ['openDirectory'],
    });
    if (res.canceled || !res.filePaths || res.filePaths.length === 0) {
      return { ok: false, canceled: true };
    }
    const chosen = path.resolve(res.filePaths[0]);
    const cfg = readPluginConfig();
    if (!cfg.customPaths.some((p) => path.resolve(p).toLowerCase() === chosen.toLowerCase())) {
      cfg.customPaths.push(chosen);
      writePluginConfig(cfg);
    }
    return scanPlugins();
  }

  async function addPluginFile(getMainWindow) {
    const win = getMainWindow();
    const res = await dialog.showOpenDialog(win || undefined, {
      title: 'Select VST / VST3 / AU Plugin File',
      properties: ['openFile'],
      filters: [
        { name: 'VST Plugins', extensions: ['vst3', 'vst', 'dll', 'component', 'so', 'aaxplugin'] },
        { name: 'All Files', extensions: ['*'] }
      ]
    });
    if (res.canceled || !res.filePaths || res.filePaths.length === 0) {
      return { ok: false, canceled: true };
    }
    const chosen = path.resolve(res.filePaths[0]);
    const cfg = readPluginConfig();
    const entryName = path.basename(chosen);
    const norm = chosen.toLowerCase();
    const id = `ext_${Buffer.from(norm).toString('base64').replace(/[^a-z0-9]/gi, '').slice(0, 20)}`;
    const format = entryName.toLowerCase().endsWith('.vst3') ? 'VST3' : entryName.toLowerCase().endsWith('.component') ? 'AU' : entryName.toLowerCase().endsWith('.aaxplugin') ? 'AAX' : 'VST2';
    
    if (!cfg.plugins.some(p => p.filePath.toLowerCase() === norm)) {
      cfg.plugins.push({
        id,
        name: cleanPluginName(entryName),
        format,
        vendor: 'Custom VST',
        filePath: chosen,
        source: 'custom',
        enabled: true,
        sizeBytes: getBundleSize(chosen),
      });
      writePluginConfig(cfg);
    }
    return { ok: true, state: getState() };
  }

  function removeCustomFolder(folderPath) {
    const cfg = readPluginConfig();
    const target = path.resolve(String(folderPath || '')).toLowerCase();
    cfg.customPaths = cfg.customPaths.filter((p) => path.resolve(p).toLowerCase() !== target);
    writePluginConfig(cfg);
    return scanPlugins();
  }

  function togglePluginEnabled(id, enabled) {
    const cfg = readPluginConfig();
    const nextDisabled = new Set(cfg.disabledIds);
    if (enabled) {
      nextDisabled.delete(id);
    } else {
      nextDisabled.add(id);
    }
    cfg.disabledIds = Array.from(nextDisabled);
    writePluginConfig(cfg);
    return { ok: true, state: getState() };
  }

  return {
    getState,
    scanPlugins,
    setFormats,
    addCustomFolder,
    addPluginFile,
    removeCustomFolder,
    togglePluginEnabled,
  };
}

module.exports = { createPluginManager };
