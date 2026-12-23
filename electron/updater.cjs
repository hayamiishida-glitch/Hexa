const { app, shell } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const path = require('path');

const ALLOWED_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
]);

const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const USER_AGENT = `Hexa/${app.getVersion()} (${process.platform}; ${process.arch})`;
const MAX_REDIRECTS = 5;

function parseSemver(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^v/i, '');
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

function compareSemver(aRaw, bRaw) {
  const a = parseSemver(aRaw);
  const b = parseSemver(bRaw);
  if (!a || !b) return 0;
  if (a.major !== b.major) return a.major > b.major ? 1 : -1;
  if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1;
  if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1;

  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;

  const len = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < len; i++) {
    const ai = a.prerelease[i];
    const bi = b.prerelease[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    const aNum = /^\d+$/.test(ai);
    const bNum = /^\d+$/.test(bi);
    if (aNum && bNum) {
      const an = Number(ai);
      const bn = Number(bi);
      if (an !== bn) return an > bn ? 1 : -1;
    } else if (aNum !== bNum) {
      return aNum ? -1 : 1;
    } else if (ai !== bi) {
      return ai > bi ? 1 : -1;
    }
  }
  return 0;
}

function validateAllowedUrl(urlString) {
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    throw new Error('Invalid URL');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Only HTTPS update URLs are allowed');
  }
  if (!ALLOWED_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(`Disallowed update host: ${parsed.hostname}`);
  }
  return parsed;
}

function normalizeRepo(input) {
  if (typeof input !== 'string') return '';
  let trimmed = input.trim();
  const urlMatch = trimmed.match(/github\.com[:/]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git|\/)?$/i);
  if (urlMatch) {
    trimmed = urlMatch[1];
  }
  trimmed = trimmed.replace(/^\/+|\/+$/g, '');
  return REPO_PATTERN.test(trimmed) ? trimmed : '';
}

function httpsGetText(urlString, redirects = 0) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = validateAllowedUrl(urlString);
    } catch (err) {
      reject(err);
      return;
    }

    const req = https.get(
      {
        hostname: parsed.hostname,
        path: `${parsed.pathname}${parsed.search}`,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/vnd.github+json',
        },
        timeout: 15000,
      },
      (res) => {
        const code = res.statusCode || 0;
        if (code >= 300 && code < 400 && res.headers.location) {
          res.resume();
          if (redirects >= MAX_REDIRECTS) {
            reject(new Error('Too many redirects while checking for updates'));
            return;
          }
          const nextUrl = new URL(res.headers.location, parsed).toString();
          resolve(httpsGetText(nextUrl, redirects + 1));
          return;
        }
        if (code < 200 || code >= 300) {
          res.resume();
          reject(new Error(`GitHub returned HTTP ${code}`));
          return;
        }
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        res.on('error', reject);
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('Update check timed out'));
    });
    req.on('error', reject);
  });
}

function downloadFileWithProgress(urlString, destPath, onProgress, redirects = 0) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = validateAllowedUrl(urlString);
    } catch (err) {
      reject(err);
      return;
    }

    const req = https.get(
      {
        hostname: parsed.hostname,
        path: `${parsed.pathname}${parsed.search}`,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/octet-stream',
        },
        timeout: 60000,
      },
      (res) => {
        const code = res.statusCode || 0;
        if (code >= 300 && code < 400 && res.headers.location) {
          res.resume();
          if (redirects >= MAX_REDIRECTS) {
            reject(new Error('Too many redirects while downloading update'));
            return;
          }
          const nextUrl = new URL(res.headers.location, parsed).toString();
          resolve(downloadFileWithProgress(nextUrl, destPath, onProgress, redirects + 1));
          return;
        }
        if (code < 200 || code >= 300) {
          res.resume();
          reject(new Error(`Download failed (HTTP ${code})`));
          return;
        }

        const total = Number(res.headers['content-length'] || 0);
        let transferred = 0;
        let lastEmit = 0;
        const hash = crypto.createHash('sha256');
        const tempPath = `${destPath}.part`;
        const fileStream = fs.createWriteStream(tempPath);

        const cleanup = () => {
          try {
            if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
          } catch {
            // ignore cleanup errors
          }
        };

        res.on('data', (chunk) => {
          transferred += chunk.length;
          hash.update(chunk);
          const now = Date.now();
          if (now - lastEmit > 120 || (total > 0 && transferred >= total)) {
            lastEmit = now;
            onProgress({
              transferred,
              total,
              percent: total > 0 ? Math.min(100, Math.round((transferred / total) * 100)) : 0,
            });
          }
        });

        res.pipe(fileStream);

        fileStream.on('finish', () => {
          fileStream.close((closeErr) => {
            if (closeErr) {
              cleanup();
              reject(closeErr);
              return;
            }
            if (transferred === 0) {
              cleanup();
              reject(new Error('Downloaded installer file was empty'));
              return;
            }
            try {
              if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
              fs.renameSync(tempPath, destPath);
              resolve({ filePath: destPath, size: transferred, sha256: hash.digest('hex') });
            } catch (renameErr) {
              cleanup();
              reject(renameErr);
            }
          });
        });

        fileStream.on('error', (err) => {
          cleanup();
          reject(err);
        });
        res.on('error', (err) => {
          fileStream.destroy();
          cleanup();
          reject(err);
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Update download timed out'));
    });
    req.on('error', reject);
  });
}

function selectAssetForPlatform(assets) {
  if (!Array.isArray(assets)) return null;
  const named = assets.filter((a) => a && typeof a.name === 'string' && typeof a.browser_download_url === 'string');

  if (process.platform === 'win32') {
    return (
      named.find((a) => a.name.toLowerCase().endsWith('.exe') && a.name.toLowerCase().includes('x64')) ||
      named.find((a) => a.name.toLowerCase().endsWith('.exe')) ||
      null
    );
  }

  if (process.platform === 'darwin') {
    if (process.arch === 'arm64') {
      return (
        named.find((a) => a.name.toLowerCase().endsWith('.dmg') && a.name.toLowerCase().includes('arm64')) ||
        named.find((a) => a.name.toLowerCase().endsWith('.dmg')) ||
        null
      );
    }
    return (
      named.find(
        (a) =>
          a.name.toLowerCase().endsWith('.dmg') &&
          a.name.toLowerCase().includes('x64') &&
          !a.name.toLowerCase().includes('arm64')
      ) ||
      named.find((a) => a.name.toLowerCase().endsWith('.dmg') && !a.name.toLowerCase().includes('arm64')) ||
      null
    );
  }

  return null;
}

function parseChecksumForFile(checksumText, fileName) {
  if (typeof checksumText !== 'string' || !fileName) return null;
  const lines = checksumText.split(/\r?\n/);
  for (const line of lines) {
    const match = line.trim().match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (match && path.basename(match[2].trim()) === fileName) {
      return match[1].toLowerCase();
    }
  }
  return null;
}

function createUpdater({ getMainWindow, onBeforeQuitForUpdate }) {
  const settingsPath = path.join(app.getPath('userData'), 'updater-settings.json');
  const bundledSourcePath = path.join(__dirname, 'release-source.json');

  let state = {
    status: 'idle', // idle | checking | available | not-available | downloading | downloaded | error | unconfigured
    currentVersion: app.getVersion(),
    latestVersion: null,
    releaseName: null,
    releaseNotes: null,
    releaseUrl: null,
    assetName: null,
    assetSize: null,
    downloadPercent: 0,
    transferredBytes: 0,
    totalBytes: 0,
    downloadedFilePath: null,
    checksumVerified: false,
    platform: process.platform,
    arch: process.arch,
    githubRepo: '',
    autoCheck: true,
    lastCheckedAt: null,
    error: null,
  };

  let downloadInFlight = false;
  let selectedAsset = null;
  let checksumAsset = null;
  let startupTimer = null;
  let pollTimer = null;

  function loadBundledRepo() {
    try {
      if (fs.existsSync(bundledSourcePath)) {
        const data = JSON.parse(fs.readFileSync(bundledSourcePath, 'utf8'));
        return normalizeRepo(data.githubRepo);
      }
    } catch {
      // ignore invalid bundled file
    }
    try {
      const pkgPath = path.join(__dirname, '..', 'package.json');
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        const raw = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url || '';
        return normalizeRepo(raw);
      }
    } catch {
      // ignore
    }
    return '';
  }

  function loadSettings() {
    let saved = {};
    try {
      if (fs.existsSync(settingsPath)) {
        saved = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      }
    } catch {
      saved = {};
    }
    const repo = normalizeRepo(saved.githubRepo) || loadBundledRepo();
    state.githubRepo = repo;
    state.autoCheck = saved.autoCheck !== false;
  }

  function saveSettings() {
    try {
      fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
      fs.writeFileSync(
        settingsPath,
        JSON.stringify({ githubRepo: state.githubRepo, autoCheck: state.autoCheck }, null, 2),
        'utf8'
      );
    } catch {
      // ignore write errors
    }
  }

  function emitState() {
    const win = getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('hexa-updater:state-changed', getSnapshot());
    }
  }

  function getSnapshot() {
    return { ...state };
  }

  function patchState(patch) {
    state = { ...state, ...patch };
    emitState();
    return getSnapshot();
  }

  loadSettings();

  async function checkForUpdates({ silent = false } = {}) {
    if (downloadInFlight || (silent && state.status === 'downloaded')) return getSnapshot();
    const repo = state.githubRepo;
    if (!repo) {
      return patchState({
        status: silent ? 'idle' : 'unconfigured',
        error: silent ? null : 'Set the GitHub repository (owner/repo) to check for releases.',
        lastCheckedAt: new Date().toISOString(),
      });
    }

    patchState({
      status: 'checking',
      error: null,
      downloadPercent: 0,
      transferredBytes: 0,
      totalBytes: 0,
    });

    try {
      const url = `https://api.github.com/repos/${repo}/releases?per_page=30`;
      const raw = await httpsGetText(url);
      const releases = JSON.parse(raw);
      if (!Array.isArray(releases)) {
        throw new Error('Unexpected response from GitHub Releases API');
      }

      // Only consider published releases that ship a matching installer asset for this OS.
      const published = releases.filter(
        (r) => r && !r.draft && typeof r.tag_name === 'string' && Boolean(selectAssetForPlatform(r.assets))
      );
      if (published.length === 0) {
        selectedAsset = null;
        checksumAsset = null;
        return patchState({
          status: 'not-available',
          latestVersion: state.currentVersion,
          lastCheckedAt: new Date().toISOString(),
          error: null,
        });
      }

      // Pick the highest SemVer published release (includes pre-releases like v0.2.0-alpha.2).
      published.sort((a, b) => compareSemver(b.tag_name, a.tag_name));
      const latest = published[0];
      const latestVersion = latest.tag_name.trim().replace(/^v/i, '');
      const cmp = compareSemver(latestVersion, state.currentVersion);

      if (cmp <= 0) {
        selectedAsset = null;
        checksumAsset = null;
        return patchState({
          status: 'not-available',
          latestVersion,
          releaseName: latest.name || latest.tag_name,
          releaseNotes: latest.body || '',
          releaseUrl: latest.html_url || `https://github.com/${repo}/releases`,
          assetName: null,
          assetSize: null,
          downloadedFilePath: null,
          checksumVerified: false,
          lastCheckedAt: new Date().toISOString(),
          error: null,
        });
      }

      const asset = selectAssetForPlatform(latest.assets);
      const sums = Array.isArray(latest.assets)
        ? latest.assets.find((a) => a && typeof a.name === 'string' && a.name.toUpperCase() === 'SHA256SUMS.TXT')
        : null;

      selectedAsset = asset;
      checksumAsset = sums || null;

      return patchState({
        status: 'available',
        latestVersion,
        releaseName: latest.name || latest.tag_name,
        releaseNotes: typeof latest.body === 'string' ? latest.body : '',
        releaseUrl: latest.html_url || `https://github.com/${repo}/releases`,
        assetName: asset ? asset.name : null,
        assetSize: asset ? Number(asset.size || 0) : null,
        downloadedFilePath: null,
        checksumVerified: false,
        lastCheckedAt: new Date().toISOString(),
        error: null,
      });
    } catch (err) {
      if (silent) {
        return patchState({
          status: 'idle',
          lastCheckedAt: new Date().toISOString(),
          error: null,
        });
      }
      return patchState({
        status: 'error',
        lastCheckedAt: new Date().toISOString(),
        error: err?.message || 'Could not reach GitHub to check for updates.',
      });
    }
  }

  async function downloadUpdate() {
    if (downloadInFlight) return getSnapshot();
    if (!selectedAsset || !selectedAsset.browser_download_url) {
      return patchState({
        status: 'error',
        error: 'No matching installer was found for this operating system.',
      });
    }

    downloadInFlight = true;
    const safeName = path.basename(selectedAsset.name);
    const updateDir = path.join(app.getPath('temp'), 'hexa-updates');
    fs.mkdirSync(updateDir, { recursive: true });
    const destPath = path.join(updateDir, safeName);

    patchState({
      status: 'downloading',
      downloadPercent: 0,
      transferredBytes: 0,
      totalBytes: Number(selectedAsset.size || 0),
      error: null,
      checksumVerified: false,
    });

    try {
      const result = await downloadFileWithProgress(
        selectedAsset.browser_download_url,
        destPath,
        ({ transferred, total, percent }) => {
          patchState({
            status: 'downloading',
            transferredBytes: transferred,
            totalBytes: total || Number(selectedAsset.size || 0),
            downloadPercent: percent,
          });
        }
      );

      let checksumVerified = false;
      if (checksumAsset && checksumAsset.browser_download_url) {
        try {
          const sumText = await httpsGetText(checksumAsset.browser_download_url);
          const expected = parseChecksumForFile(sumText, safeName);
          if (expected) {
            if (result.sha256.toLowerCase() !== expected) {
              try {
                fs.unlinkSync(result.filePath);
              } catch {
                // ignore
              }
              throw new Error('Installer checksum verification failed. Please retry the download.');
            }
            checksumVerified = true;
          }
        } catch (sumErr) {
          if (sumErr?.message?.includes('checksum verification failed')) {
            throw sumErr;
          }
        }
      }

      return patchState({
        status: 'downloaded',
        downloadPercent: 100,
        transferredBytes: result.size,
        totalBytes: result.size,
        downloadedFilePath: result.filePath,
        checksumVerified,
        error: null,
      });
    } catch (err) {
      return patchState({
        status: 'error',
        error: err?.message || 'Update download failed.',
      });
    } finally {
      downloadInFlight = false;
    }
  }

  async function installUpdate() {
    const filePath = state.downloadedFilePath;
    if (!filePath || !fs.existsSync(filePath)) {
      return { ok: false, error: 'Downloaded installer file is missing. Please download the update again.' };
    }

    try {
      if (process.platform === 'win32') {
        // Use shell.openPath (ShellExecuteExW) so Windows handles UAC elevation for per-machine NSIS installers
        // instead of child_process.spawn(), which throws EACCES (ERROR_ELEVATION_REQUIRED).
        const openErr = await shell.openPath(filePath);
        if (openErr) {
          try {
            shell.showItemInFolder(filePath);
          } catch {
            // ignore
          }
          return {
            ok: false,
            error: `Could not launch installer automatically (${openErr}). Opened its folder so you can run it directly.`,
          };
        }

        setTimeout(() => {
          try {
            if (typeof onBeforeQuitForUpdate === 'function') {
              onBeforeQuitForUpdate();
            }
          } catch {
            // ignore
          }
          app.quit();
        }, 650);
        return { ok: true, mode: 'installer-launched' };
      }

      // On macOS, open the DMG so Finder mounts it cleanly for drag-to-Applications install.
      const openErr = await shell.openPath(filePath);
      if (openErr) {
        return { ok: false, error: openErr };
      }
      return { ok: true, mode: 'dmg-opened' };
    } catch (err) {
      try {
        shell.showItemInFolder(filePath);
      } catch {
        // ignore
      }
      return { ok: false, error: err?.message || 'Failed to launch the installer.' };
    }
  }

  async function openReleasePage() {
    const target =
      state.releaseUrl || (state.githubRepo ? `https://github.com/${state.githubRepo}/releases` : '');
    if (!target) return { ok: false };
    try {
      validateAllowedUrl(target);
      await shell.openExternal(target);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  function updateConfig({ githubRepo, autoCheck } = {}) {
    if (typeof githubRepo === 'string') {
      const normalized = normalizeRepo(githubRepo);
      if (githubRepo.trim() && !normalized) {
        return { ok: false, error: 'Enter a valid GitHub repository like owner/repo.', state: getSnapshot() };
      }
      state.githubRepo = normalized;
    }
    if (typeof autoCheck === 'boolean') {
      state.autoCheck = autoCheck;
    }
    saveSettings();
    emitState();
    return { ok: true, state: getSnapshot() };
  }

  function stopScheduledChecks() {
    if (startupTimer) {
      clearTimeout(startupTimer);
      startupTimer = null;
    }
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function scheduleStartupCheck() {
    stopScheduledChecks();
    if (!state.autoCheck || !state.githubRepo) return;
    startupTimer = setTimeout(() => {
      startupTimer = null;
      checkForUpdates({ silent: true }).catch(() => {});
    }, 6000);
    if (typeof startupTimer.unref === 'function') startupTimer.unref();

    // Silently re-check every 30 minutes while Hexa stays open; never auto-download or restart.
    pollTimer = setInterval(() => {
      if (!state.autoCheck || !state.githubRepo) return;
      checkForUpdates({ silent: true }).catch(() => {});
    }, 30 * 60 * 1000);
    if (typeof pollTimer.unref === 'function') pollTimer.unref();
  }

  return {
    getState: getSnapshot,
    checkForUpdates,
    downloadUpdate,
    installUpdate,
    openReleasePage,
    updateConfig,
    scheduleStartupCheck,
    stopScheduledChecks,
  };
}

module.exports = { createUpdater, compareSemver, parseSemver, normalizeRepo };
