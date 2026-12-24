const { dialog, shell } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const net = require('net');
const path = require('path');
const { execFile } = require('child_process');

const SOUNDBANK_EXT_RE = /\.(sf2|sf3)$/i;
const MAX_REDIRECTS = 6;
const MAX_ZIP_BYTES = 4 * 1024 * 1024 * 1024;
const MAX_EXTRACTED_FILES = 1000;

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function isPrivateOrLoopbackIp(ip) {
  const version = net.isIP(ip);
  if (version === 4) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 0 || parts[0] === 10 || parts[0] === 127) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] >= 224) return true;
    return false;
  }
  if (version === 6) {
    const norm = ip.toLowerCase();
    if (norm === '::1' || norm === '::') return true;
    if (norm.startsWith('fc') || norm.startsWith('fd') || norm.startsWith('fe80')) return true;
    if (norm.startsWith('::ffff:')) return isPrivateOrLoopbackIp(norm.slice(7));
    return false;
  }
  return false;
}

function validateHttpsUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error('Please enter a valid HTTPS URL.');
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid URL format.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Only HTTPS URLs are allowed.');
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    isPrivateOrLoopbackIp(host)
  ) {
    throw new Error('Local or private network addresses are blocked.');
  }
  return parsed;
}

function httpsGetText(urlString, redirects = 0) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = validateHttpsUrl(urlString);
    } catch (err) {
      reject(err);
      return;
    }

    const req = https.get(
      {
        hostname: parsed.hostname,
        path: `${parsed.pathname}${parsed.search}`,
        headers: {
          'User-Agent': 'Hexa-Studio-SoundBanks/1.0',
          Accept: 'application/json',
        },
        timeout: 15000,
      },
      (res) => {
        const code = res.statusCode || 0;
        if (code >= 300 && code < 400 && res.headers.location) {
          res.resume();
          if (redirects >= MAX_REDIRECTS) {
            reject(new Error('Too many redirects while loading mirrors.json.'));
            return;
          }
          const nextUrl = new URL(res.headers.location, parsed).toString();
          resolve(httpsGetText(nextUrl, redirects + 1));
          return;
        }
        if (code < 200 || code >= 300) {
          res.resume();
          reject(new Error(`Mirror returned HTTP ${code}.`));
          return;
        }
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total > 4 * 1024 * 1024) {
            req.destroy(new Error('Manifest exceeds 4 MB size limit.'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        res.on('error', reject);
      }
    );
    req.on('timeout', () => req.destroy(new Error('Manifest request timed out.')));
    req.on('error', reject);
  });
}

function extractZipWindows(zipPath, destDir) {
  return new Promise((resolve, reject) => {
    const psScript = [
      '$ErrorActionPreference = "Stop"',
      'Add-Type -AssemblyName System.IO.Compression.FileSystem',
      '$zipPath = [System.IO.Path]::GetFullPath($env:HEXA_ZIP_PATH)',
      '$destRoot = [System.IO.Path]::GetFullPath($env:HEXA_DEST_DIR)',
      'if (-not $destRoot.EndsWith([System.IO.Path]::DirectorySeparatorChar)) { $destRoot += [System.IO.Path]::DirectorySeparatorChar }',
      'New-Item -ItemType Directory -Force -Path $destRoot | Out-Null',
      '$zip = [System.IO.Compression.ZipFile]::OpenRead($zipPath)',
      'try {',
      '  $count = 0',
      '  foreach ($entry in $zip.Entries) {',
      '    if ($entry.FullName.StartsWith("__MACOSX/") -or [string]::IsNullOrEmpty($entry.Name)) { continue }',
      '    $count++',
      `    if ($count -gt ${MAX_EXTRACTED_FILES}) { throw "Archive exceeds maximum file count." }`,
      '    $target = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($destRoot, $entry.FullName))',
      '    if (-not $target.StartsWith($destRoot, [System.StringComparison]::OrdinalIgnoreCase)) { throw "Blocked unsafe path inside archive." }',
      '    $parent = [System.IO.Path]::GetDirectoryName($target)',
      '    if ($parent) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }',
      '    [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $true)',
      '  }',
      '} finally { $zip.Dispose() }',
    ].join('; ');

    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      {
        env: {
          ...process.env,
          HEXA_ZIP_PATH: zipPath,
          HEXA_DEST_DIR: destDir,
        },
        windowsHide: true,
        timeout: 10 * 60 * 1000,
        maxBuffer: 4 * 1024 * 1024,
      },
      (err, _stdout, stderr) => {
        if (err) {
          reject(new Error((stderr || err.message || 'SoundBank extraction failed.').trim().slice(0, 240)));
        } else {
          resolve();
        }
      }
    );
  });
}

function extractZipPosix(zipPath, destDir) {
  return new Promise((resolve, reject) => {
    execFile('unzip', ['-Z1', zipPath], { timeout: 60000, maxBuffer: 8 * 1024 * 1024 }, (listErr, stdout, listStderr) => {
      if (listErr) {
        reject(new Error((listStderr || listErr.message || 'Could not inspect SoundBank archive.').trim().slice(0, 240)));
        return;
      }
      const lines = String(stdout || '').split(/\r?\n/).filter(Boolean);
      if (lines.length > MAX_EXTRACTED_FILES) {
        reject(new Error('Archive exceeds maximum file count.'));
        return;
      }
      for (const entry of lines) {
        if (entry.startsWith('/') || entry.startsWith('\\') || /^[A-Za-z]:/.test(entry) || entry.split(/[\\/]+/).includes('..')) {
          reject(new Error('Blocked unsafe path inside archive.'));
          return;
        }
      }
      ensureDir(destDir);
      execFile('unzip', ['-o', '-q', zipPath, '-d', destDir], { timeout: 10 * 60 * 1000 }, (err, _o, stderr) => {
        if (err) {
          reject(new Error((stderr || err.message || 'SoundBank extraction failed.').trim().slice(0, 240)));
        } else {
          resolve();
        }
      });
    });
  });
}

function extractZipSafe(zipPath, destDir) {
  return process.platform === 'win32' ? extractZipWindows(zipPath, destDir) : extractZipPosix(zipPath, destDir);
}

function createSoundBankManager({ storageManager, getMainWindow }) {
  let activeReq = null;
  let activeCancelFlag = false;
  let activeTempFile = null;

  function getUserSoundBanksDir() {
    const cfg = storageManager.getResolvedConfig();
    const baseDir = path.dirname(cfg.projectsDir);
    const dir = path.join(baseDir, 'SoundBanks');
    ensureDir(dir);
    return dir;
  }

  function getSystemSoundBanksDir() {
    if (process.platform === 'win32') {
      const programData = process.env.ProgramData || 'C:\\ProgramData';
      return path.join(programData, 'Hexa Studio', 'SoundBanks');
    }
    return '';
  }

  function loadBundledManifest() {
    const candidates = [
      process.resourcesPath ? path.join(process.resourcesPath, 'mirrors.json') : '',
      path.join(__dirname, '..', 'mirrors.json'),
    ].filter(Boolean);
    for (const p of candidates) {
      try {
        if (fs.existsSync(p)) {
          return JSON.parse(fs.readFileSync(p, 'utf8'));
        }
      } catch {
        // ignore invalid json
      }
    }
    return null;
  }

  function emitProgress(payload) {
    try {
      const win = getMainWindow();
      if (win && !win.isDestroyed()) {
        win.webContents.send('hexa-soundbanks:progress', payload);
      }
    } catch {
      // ignore closed window
    }
  }

  function listSoundBanks() {
    const userDir = getUserSoundBanksDir();
    const sysDir = getSystemSoundBanksDir();
    const searchDirs = [userDir, sysDir].filter((d) => Boolean(d && fs.existsSync(d)));
    const seenNames = new Set();
    const banks = [];

    for (const dir of searchDirs) {
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isFile() || !SOUNDBANK_EXT_RE.test(entry.name)) continue;
        const key = entry.name.toLowerCase();
        if (seenNames.has(key)) continue;
        seenNames.add(key);
        const fullPath = path.join(dir, entry.name);
        try {
          const stat = fs.statSync(fullPath);
          banks.push({
            id: entry.name,
            name: entry.name.replace(/\.(sf2|sf3)$/i, '').replace(/[_-]+/g, ' ').trim(),
            fileName: entry.name,
            filePath: fullPath,
            sizeBytes: stat.size,
            ext: path.extname(entry.name).toLowerCase(),
            scope: dir === sysDir ? 'system' : 'user',
          });
        } catch {
          // ignore unreadable file
        }
      }
    }

    banks.sort((a, b) => a.name.localeCompare(b.name));
    const manifest = loadBundledManifest();
    const corePkg = manifest?.packages?.soundbanks_core || null;

    return {
      ok: true,
      userDir,
      systemDir: sysDir,
      banks,
      corePack: corePkg
        ? {
            name: corePkg.name || 'Offline Studio SoundBanks',
            fileName: corePkg.fileName || 'Hexa-SoundBanks-Core.zip',
            bytes: Number(corePkg.bytes || 0),
            sha256: typeof corePkg.sha256 === 'string' ? corePkg.sha256 : '',
            mirrors: Array.isArray(corePkg.mirrors) ? corePkg.mirrors : [],
          }
        : null,
    };
  }

  function cancelDownload() {
    activeCancelFlag = true;
    if (activeReq) {
      try {
        activeReq.destroy(new Error('SoundBank download canceled.'));
      } catch {
        // ignore
      }
      activeReq = null;
    }
    if (activeTempFile) {
      try {
        fs.rmSync(activeTempFile, { force: true });
      } catch {
        // ignore
      }
      activeTempFile = null;
    }
    emitProgress({
      stage: 'canceled',
      bytesDownloaded: 0,
      totalBytes: 0,
      percent: 0,
      mirrorLabel: '',
      message: 'Download canceled.',
    });
    return { ok: true };
  }

  function streamHttpsToFile(urlStr, destFile, mirrorLabel, redirectDepth = 0) {
    return new Promise((resolve, reject) => {
      if (activeCancelFlag) {
        reject(new Error('Download canceled.'));
        return;
      }
      if (redirectDepth > MAX_REDIRECTS) {
        reject(new Error('Too many redirects while downloading SoundBanks.'));
        return;
      }
      let parsed;
      try {
        parsed = validateHttpsUrl(urlStr);
      } catch (err) {
        reject(err);
        return;
      }

      const req = https.get(
        parsed,
        {
          headers: {
            'User-Agent': 'Hexa-Studio-SoundBanks/1.0',
            Accept: 'application/zip, application/octet-stream, */*',
          },
          timeout: 30000,
        },
        (res) => {
          const status = res.statusCode || 0;
          if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
            res.resume();
            let nextUrl;
            try {
              nextUrl = new URL(res.headers.location, parsed).toString();
            } catch {
              reject(new Error('Invalid redirect URL.'));
              return;
            }
            streamHttpsToFile(nextUrl, destFile, mirrorLabel, redirectDepth + 1).then(resolve).catch(reject);
            return;
          }
          if (status < 200 || status >= 300) {
            res.resume();
            reject(new Error(`${mirrorLabel} returned HTTP ${status}.`));
            return;
          }

          const totalBytes = Number(res.headers['content-length'] || 0) || 0;
          if (totalBytes > MAX_ZIP_BYTES) {
            res.resume();
            reject(new Error('SoundBank archive exceeds safety size cap.'));
            return;
          }

          ensureDir(path.dirname(destFile));
          const fileStream = fs.createWriteStream(destFile);
          const hash = crypto.createHash('sha256');
          let bytesDownloaded = 0;
          let lastEmit = 0;

          res.on('data', (chunk) => {
            if (activeCancelFlag) {
              req.destroy(new Error('Download canceled.'));
              return;
            }
            bytesDownloaded += chunk.length;
            if (bytesDownloaded > MAX_ZIP_BYTES) {
              req.destroy(new Error('SoundBank archive exceeds safety size cap.'));
              return;
            }
            hash.update(chunk);
            const now = Date.now();
            if (now - lastEmit >= 120) {
              lastEmit = now;
              const percent = totalBytes > 0 ? Math.min(99, Math.round((bytesDownloaded / totalBytes) * 100)) : 0;
              emitProgress({
                stage: 'downloading',
                bytesDownloaded,
                totalBytes,
                percent,
                mirrorLabel,
                message: `Downloading SoundBanks from ${mirrorLabel}…`,
              });
            }
          });

          res.pipe(fileStream);

          fileStream.on('finish', () => {
            fileStream.close(() => {
              activeReq = null;
              resolve({
                bytesDownloaded,
                totalBytes: totalBytes || bytesDownloaded,
                sha256: hash.digest('hex').toLowerCase(),
              });
            });
          });

          const onFail = (err) => {
            activeReq = null;
            fileStream.destroy();
            try {
              fs.rmSync(destFile, { force: true });
            } catch {
              // ignore
            }
            reject(err);
          };
          res.on('error', onFail);
          fileStream.on('error', onFail);
        }
      );
      activeReq = req;
      req.on('timeout', () => req.destroy(new Error('SoundBank download timed out.')));
      req.on('error', (err) => {
        activeReq = null;
        reject(err);
      });
    });
  }

  async function downloadCorePack(customManifestUrl) {
    if (activeReq) {
      return { ok: false, error: 'A SoundBank download is already running.' };
    }
    activeCancelFlag = false;

    const cfg = storageManager.getResolvedConfig();
    const userDir = getUserSoundBanksDir();
    const tempZip = path.join(cfg.cacheDir, `hexa-soundbanks-${Date.now()}.zip`);
    activeTempFile = tempZip;

    try {
      let manifest = loadBundledManifest();
      if (typeof customManifestUrl === 'string' && customManifestUrl.trim()) {
        validateHttpsUrl(customManifestUrl.trim());
        const remoteText = await httpsGetText(customManifestUrl.trim());
        manifest = JSON.parse(remoteText);
      } else if (Array.isArray(manifest?.manifestUrls) && manifest.manifestUrls[0]) {
        try {
          const remoteText = await httpsGetText(manifest.manifestUrls[0]);
          const parsedRemote = JSON.parse(remoteText);
          if (parsedRemote?.packages?.soundbanks_core?.mirrors?.length) {
            manifest = parsedRemote;
          }
        } catch {
          // keep bundled manifest if offline or unreachable
        }
      }

      const sbPkg = manifest?.packages?.soundbanks_core;
      const mirrors = Array.isArray(sbPkg?.mirrors) ? sbPkg.mirrors.filter((m) => m && typeof m.url === 'string') : [];
      if (mirrors.length === 0) {
        throw new Error('No SoundBank mirrors configured in mirrors.json.');
      }

      const expectedSha = typeof sbPkg.sha256 === 'string' ? sbPkg.sha256.trim().toLowerCase() : '';
      let downloaded = null;
      let lastErr = null;

      for (const mirror of mirrors) {
        if (activeCancelFlag) break;
        const label = mirror.label || 'Mirror';
        emitProgress({
          stage: 'downloading',
          bytesDownloaded: 0,
          totalBytes: Number(sbPkg.bytes || 0),
          percent: 0,
          mirrorLabel: label,
          message: `Connecting to ${label}…`,
        });
        try {
          const res = await streamHttpsToFile(mirror.url, tempZip, label);
          if (expectedSha && res.sha256 !== expectedSha) {
            fs.rmSync(tempZip, { force: true });
            throw new Error(`Checksum mismatch from ${label}. Trying next mirror…`);
          }
          downloaded = { ...res, label };
          break;
        } catch (err) {
          lastErr = err;
          if (activeCancelFlag) break;
        }
      }

      if (activeCancelFlag) {
        return { ok: false, canceled: true, error: 'Download canceled.' };
      }
      if (!downloaded) {
        throw lastErr || new Error('All SoundBank mirrors failed.');
      }

      emitProgress({
        stage: 'extracting',
        bytesDownloaded: downloaded.bytesDownloaded,
        totalBytes: downloaded.totalBytes,
        percent: 100,
        mirrorLabel: downloaded.label,
        message: 'Extracting SoundFonts cleanly…',
      });

      await extractZipSafe(tempZip, userDir);
      const state = listSoundBanks();

      emitProgress({
        stage: 'done',
        bytesDownloaded: downloaded.bytesDownloaded,
        totalBytes: downloaded.totalBytes,
        percent: 100,
        mirrorLabel: downloaded.label,
        message: `Installed ${state.banks.length} SoundBank file(s).`,
      });

      return { ok: true, state };
    } catch (err) {
      const msg = err?.message || 'SoundBank download failed.';
      emitProgress({
        stage: activeCancelFlag ? 'canceled' : 'error',
        bytesDownloaded: 0,
        totalBytes: 0,
        percent: 0,
        mirrorLabel: '',
        message: msg,
      });
      return { ok: false, canceled: activeCancelFlag, error: msg };
    } finally {
      activeReq = null;
      activeTempFile = null;
      try {
        if (fs.existsSync(tempZip)) fs.rmSync(tempZip, { force: true });
      } catch {
        // ignore
      }
    }
  }

  async function importLocalFile() {
    const win = getMainWindow();
    const res = await dialog.showOpenDialog(win || undefined, {
      title: 'Import SoundFont (.sf2 / .sf3)',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'SoundFont Banks', extensions: ['sf2', 'sf3'] }],
    });
    if (res.canceled || !res.filePaths || res.filePaths.length === 0) {
      return { ok: false, canceled: true };
    }
    const userDir = getUserSoundBanksDir();
    let imported = 0;
    for (const src of res.filePaths) {
      if (!SOUNDBANK_EXT_RE.test(src)) continue;
      const dest = path.join(userDir, path.basename(src));
      fs.copyFileSync(src, dest);
      imported += 1;
    }
    return { ok: true, imported, state: listSoundBanks() };
  }

  async function openFolder() {
    const sysDir = getSystemSoundBanksDir();
    const userDir = getUserSoundBanksDir();
    const target = sysDir && fs.existsSync(sysDir) && fs.readdirSync(sysDir).some((f) => SOUNDBANK_EXT_RE.test(f))
      ? sysDir
      : userDir;
    const err = await shell.openPath(target);
    return { ok: !err, error: err || undefined, path: target };
  }

  return {
    listSoundBanks,
    downloadCorePack,
    cancelDownload,
    importLocalFile,
    openFolder,
  };
}

module.exports = { createSoundBankManager };
