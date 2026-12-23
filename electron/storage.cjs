const { app, dialog, shell } = require('electron');
const fs = require('fs');
const path = require('path');

function getDefaultBaseDir() {
  try {
    return path.join(app.getPath('documents'), 'Hexa Studio');
  } catch {
    return path.join(app.getPath('userData'), 'Hexa Studio');
  }
}

function getDefaultPaths() {
  const base = getDefaultBaseDir();
  return {
    baseDir: base,
    projectsDir: path.join(base, 'Projects'),
    presetsDir: path.join(base, 'Presets'),
    cacheDir: path.join(base, 'Cache'),
  };
}

function getConfigPath() {
  return path.join(app.getPath('userData'), 'hexa-storage-config.json');
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function safeSlug(name, fallback = 'untitled') {
  const cleaned = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
}

function isInsideDir(filePath, parentDir) {
  const resolvedFile = path.resolve(filePath);
  const resolvedParent = path.resolve(parentDir);
  return resolvedFile === resolvedParent || resolvedFile.startsWith(resolvedParent + path.sep);
}

function readConfigFile() {
  try {
    const cfgPath = getConfigPath();
    if (!fs.existsSync(cfgPath)) return {};
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeConfigFile(cfg) {
  try {
    ensureDir(path.dirname(getConfigPath()));
    fs.writeFileSync(getConfigPath(), JSON.stringify(cfg, null, 2), 'utf8');
  } catch {
    // ignore
  }
}

function copyDirRecursive(src, dest) {
  if (!fs.existsSync(src)) return 0;
  if (path.resolve(src) === path.resolve(dest)) return 0;
  ensureDir(dest);
  let movedCount = 0;
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      movedCount += copyDirRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      if (!fs.existsSync(destPath)) {
        fs.copyFileSync(srcPath, destPath);
        movedCount += 1;
      }
    }
  }
  return movedCount;
}

function getDirStats(dirPath) {
  let fileCount = 0;
  let totalBytes = 0;
  if (!fs.existsSync(dirPath)) return { fileCount: 0, totalBytes: 0 };
  const walk = (d) => {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        fileCount += 1;
        try {
          totalBytes += fs.statSync(full).size;
        } catch {
          // ignore
        }
      }
    }
  };
  walk(dirPath);
  return { fileCount, totalBytes };
}

function createStorageManager({ getMainWindow }) {
  function getResolvedConfig() {
    const defaults = getDefaultPaths();
    const saved = readConfigFile();
    const projectsDir =
      typeof saved.projectsDir === 'string' && saved.projectsDir.trim()
        ? path.resolve(saved.projectsDir)
        : defaults.projectsDir;
    const presetsDir =
      typeof saved.presetsDir === 'string' && saved.presetsDir.trim()
        ? path.resolve(saved.presetsDir)
        : defaults.presetsDir;
    const cacheDir =
      typeof saved.cacheDir === 'string' && saved.cacheDir.trim()
        ? path.resolve(saved.cacheDir)
        : defaults.cacheDir;

    ensureDir(projectsDir);
    ensureDir(path.join(presetsDir, 'instruments'));
    ensureDir(path.join(presetsDir, 'effects'));
    ensureDir(cacheDir);

    return {
      defaultBaseDir: defaults.baseDir,
      projectsDir,
      presetsDir,
      cacheDir,
      defaults,
      stats: {
        projects: getDirStats(projectsDir),
        presets: getDirStats(presetsDir),
        cache: getDirStats(cacheDir),
      },
    };
  }

  function listProjects() {
    const { projectsDir } = getResolvedConfig();
    const items = [];
    let entries = [];
    try {
      entries = fs.readdirSync(projectsDir, { withFileTypes: true });
    } catch {
      return items;
    }

    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (!entry.name.endsWith('.hexa.json') && !entry.name.endsWith('.json')) continue;
      const fullPath = path.join(projectsDir, entry.name);
      try {
        const stat = fs.statSync(fullPath);
        const raw = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
        if (!raw || !Array.isArray(raw.tracks) || typeof raw.bpm !== 'number') continue;
        items.push({
          id: String(raw.id || entry.name),
          name: String(raw.name || entry.name.replace(/\.hexa\.json$|\.json$/i, '')),
          fileName: entry.name,
          filePath: fullPath,
          bpm: raw.bpm,
          timeSignature: Array.isArray(raw.timeSignature) ? raw.timeSignature : [4, 4],
          trackCount: raw.tracks.length,
          clipCount: raw.tracks.reduce(
            (sum, tr) => sum + (Array.isArray(tr.clips) ? tr.clips.length : 0),
            0
          ),
          updatedAt: Number(raw.updatedAt) || stat.mtimeMs,
          sizeBytes: stat.size,
        });
      } catch {
        // skip unreadable/corrupted file
      }
    }

    items.sort((a, b) => b.updatedAt - a.updatedAt);
    return items;
  }

  function saveProject(project) {
    if (!project || typeof project !== 'object' || !Array.isArray(project.tracks)) {
      return { ok: false, error: 'Invalid project data.' };
    }
    const { projectsDir } = getResolvedConfig();
    ensureDir(projectsDir);

    const shortId = safeSlug(String(project.id || 'proj').slice(-8), 'proj');
    const nameSlug = safeSlug(project.name, 'untitled-project');
    const fileName = `${nameSlug}--${shortId}.hexa.json`;
    const filePath = path.join(projectsDir, fileName);

    // If an older file exists with the same project id under a previous name, remove it cleanly
    try {
      for (const entry of fs.readdirSync(projectsDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.hexa.json')) continue;
        if (entry.name === fileName) continue;
        const otherPath = path.join(projectsDir, entry.name);
        try {
          const parsed = JSON.parse(fs.readFileSync(otherPath, 'utf8'));
          if (parsed && parsed.id === project.id) {
            fs.unlinkSync(otherPath);
          }
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }

    const payload = {
      ...project,
      updatedAt: Date.now(),
    };
    const tmpPath = `${filePath}.tmp`;
    try {
      fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmpPath, filePath);
      return { ok: true, filePath, fileName, updatedAt: payload.updatedAt };
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
      return { ok: false, error: err?.message || 'Failed to save project file.' };
    }
  }

  function loadProject(filePath) {
    const { projectsDir } = getResolvedConfig();
    if (!filePath || typeof filePath !== 'string') {
      return { ok: false, error: 'Missing file path.' };
    }
    const resolved = path.resolve(filePath);
    if (!isInsideDir(resolved, projectsDir)) {
      return { ok: false, error: 'Project file must reside inside the configured Projects folder.' };
    }
    try {
      const raw = JSON.parse(fs.readFileSync(resolved, 'utf8'));
      if (!raw || !Array.isArray(raw.tracks) || typeof raw.bpm !== 'number') {
        return { ok: false, error: 'Selected file is not a valid Hexa project.' };
      }
      return { ok: true, project: raw, filePath: resolved };
    } catch (err) {
      return { ok: false, error: err?.message || 'Failed to read project file.' };
    }
  }

  function deleteProject(filePath) {
    const { projectsDir } = getResolvedConfig();
    if (!filePath || typeof filePath !== 'string') {
      return { ok: false, error: 'Missing file path.' };
    }
    const resolved = path.resolve(filePath);
    if (!isInsideDir(resolved, projectsDir)) {
      return { ok: false, error: 'Cannot delete file outside the Projects folder.' };
    }
    try {
      if (fs.existsSync(resolved)) {
        fs.unlinkSync(resolved);
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || 'Failed to delete project file.' };
    }
  }

  function listPresets() {
    const { presetsDir } = getResolvedConfig();
    const out = [];
    for (const scope of ['instruments', 'effects']) {
      const dir = path.join(presetsDir, scope);
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(dir, entry.name), 'utf8'));
          if (parsed && parsed.id && parsed.name && parsed.category && parsed.data) {
            out.push(parsed);
          }
        } catch {
          // skip corrupt preset
        }
      }
    }
    out.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    return out;
  }

  function savePreset(preset) {
    if (!preset || !preset.id || !preset.name || !preset.scope || !preset.category || !preset.data) {
      return { ok: false, error: 'Invalid preset payload.' };
    }
    const scopeDir = preset.scope === 'instrument' ? 'instruments' : 'effects';
    const { presetsDir } = getResolvedConfig();
    const dir = path.join(presetsDir, scopeDir);
    ensureDir(dir);

    const fileName = `${safeSlug(preset.category, 'vst')}--${safeSlug(preset.name, 'preset')}--${safeSlug(String(preset.id).slice(-6), 'id')}.json`;
    const filePath = path.join(dir, fileName);
    const payload = { ...preset, createdAt: preset.createdAt || Date.now() };
    try {
      fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8');
      return { ok: true, preset: payload, filePath };
    } catch (err) {
      return { ok: false, error: err?.message || 'Failed to write preset file.' };
    }
  }

  function deletePreset(id, scope) {
    const scopeDir = scope === 'instrument' ? 'instruments' : 'effects';
    const { presetsDir } = getResolvedConfig();
    const dir = path.join(presetsDir, scopeDir);
    if (!fs.existsSync(dir)) return { ok: true };
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
        const full = path.join(dir, entry.name);
        try {
          const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
          if (parsed && parsed.id === id) {
            fs.unlinkSync(full);
          }
        } catch {
          // ignore
        }
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || 'Failed to delete preset.' };
    }
  }

  async function pickAndMoveFolder(kind, moveExisting = true) {
    const validKinds = ['projects', 'presets', 'cache'];
    if (!validKinds.includes(kind)) {
      return { ok: false, error: 'Invalid folder category.' };
    }
    const win = getMainWindow();
    const current = getResolvedConfig();
    const keyMap = {
      projects: 'projectsDir',
      presets: 'presetsDir',
      cache: 'cacheDir',
    };
    const titleMap = {
      projects: 'Select Hexa Studio Projects Folder',
      presets: 'Select Hexa Studio Custom Presets Folder',
      cache: 'Select Hexa Studio Cache Folder',
    };
    const cfgKey = keyMap[kind];
    const oldDir = current[cfgKey];

    const result = await dialog.showOpenDialog(win || undefined, {
      title: titleMap[kind],
      defaultPath: oldDir,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
      return { ok: false, canceled: true };
    }

    const nextDir = path.resolve(result.filePaths[0]);
    try {
      ensureDir(nextDir);
      // Verify writable
      const probe = path.join(nextDir, `.hexa-write-check-${Date.now()}`);
      fs.writeFileSync(probe, 'ok', 'utf8');
      fs.unlinkSync(probe);
    } catch {
      return { ok: false, error: 'Selected folder is not writable.' };
    }

    let movedCount = 0;
    if (moveExisting && path.resolve(oldDir) !== nextDir) {
      try {
        movedCount = copyDirRecursive(oldDir, nextDir);
      } catch {
        // continue with new folder even if partial copy
      }
    }

    const saved = readConfigFile();
    saved[cfgKey] = nextDir;
    writeConfigFile(saved);

    return {
      ok: true,
      movedCount,
      config: getResolvedConfig(),
    };
  }

  function resetFolders() {
    writeConfigFile({});
    return { ok: true, config: getResolvedConfig() };
  }

  async function openFolder(kind) {
    const cfg = getResolvedConfig();
    const target =
      kind === 'projects'
        ? cfg.projectsDir
        : kind === 'presets'
        ? cfg.presetsDir
        : kind === 'cache'
        ? cfg.cacheDir
        : cfg.defaultBaseDir;
    ensureDir(target);
    const err = await shell.openPath(target);
    return { ok: !err, error: err || undefined, path: target };
  }

  function clearCache() {
    const { cacheDir } = getResolvedConfig();
    let removed = 0;
    try {
      for (const entry of fs.readdirSync(cacheDir, { withFileTypes: true })) {
        const full = path.join(cacheDir, entry.name);
        try {
          fs.rmSync(full, { recursive: true, force: true });
          removed += 1;
        } catch {
          // ignore locked files
        }
      }
    } catch {
      // ignore
    }
    return { ok: true, removed, config: getResolvedConfig() };
  }

  function scanStartup() {
    const cfg = getResolvedConfig();
    const projects = listProjects();
    const presets = listPresets();
    return {
      ok: true,
      version: app.getVersion(),
      config: cfg,
      projectCount: projects.length,
      presetCount: presets.length,
      cacheBytes: cfg.stats.cache.totalBytes,
    };
  }

  return {
    getResolvedConfig,
    listProjects,
    saveProject,
    loadProject,
    deleteProject,
    listPresets,
    savePreset,
    deletePreset,
    pickAndMoveFolder,
    resetFolders,
    openFolder,
    clearCache,
    scanStartup,
  };
}

module.exports = { createStorageManager };
