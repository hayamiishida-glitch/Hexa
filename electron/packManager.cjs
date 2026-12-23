const { dialog, shell } = require('electron');
const fs = require('fs');
const https = require('https');
const net = require('net');
const path = require('path');
const { execFile } = require('child_process');

const AUDIO_EXT_RE = /\.(wav|mp3|ogg|flac|aac|m4a|aiff|aif|webm|opus)$/i;
const MAX_REDIRECTS = 5;
const MAX_PACK_BYTES = 5 * 1024 * 1024 * 1024; // 5 GB safety cap
const MAX_EXTRACTED_FILES = 25000;

function safeSlug(name, fallback = 'drum-pack') {
  const cleaned = String(name || '')
    .toLowerCase()
    .replace(/\.zip$/i, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function isInsideDir(targetPath, baseDir) {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedBase = path.resolve(baseDir);
  return resolvedTarget.startsWith(resolvedBase + path.sep);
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
    if (norm.startsWith('::ffff:')) {
      return isPrivateOrLoopbackIp(norm.slice(7));
    }
    return false;
  }
  return false;
}

function validatePackUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error('Please enter a valid HTTPS .zip URL.');
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid URL format.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Only HTTPS URLs are allowed for drum pack downloads.');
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
    throw new Error('Downloads from local or private network addresses are blocked.');
  }
  return parsed;
}

function derivePackName(urlOrPath) {
  try {
    const raw = String(urlOrPath || '');
    const base = path.basename(raw.split('?')[0].split('#')[0]).replace(/\.zip$/i, '').trim();
    if (!base) return 'Drum Pack';
    return base
      .replace(/[-_]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 64);
  } catch {
    return 'Drum Pack';
  }
}

function collectAudioFiles(dirPath, rootDir, out = []) {
  if (!fs.existsSync(dirPath)) return out;
  let entries;
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (out.length >= MAX_EXTRACTED_FILES) break;
    if (entry.name.startsWith('.') || entry.name === '__MACOSX') continue;
    const full = path.join(dirPath, entry.name);
    if (!isInsideDir(full, rootDir)) continue;
    if (entry.isDirectory()) {
      collectAudioFiles(full, rootDir, out);
    } else if (entry.isFile() && AUDIO_EXT_RE.test(entry.name)) {
      try {
        const stat = fs.statSync(full);
        const rel = path.relative(rootDir, full);
        const baseName = entry.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
        out.push({
          filePath: full,
          name: baseName || entry.name,
          relativePath: rel,
          sizeBytes: stat.size,
        });
      } catch {
        // skip unreadable file
      }
    }
  }
  return out;
}

function getDirStats(dirPath) {
  let audioCount = 0;
  let totalBytes = 0;
  const walk = (d) => {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === '__MACOSX') continue;
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && AUDIO_EXT_RE.test(entry.name)) {
        audioCount += 1;
        try {
          totalBytes += fs.statSync(full).size;
        } catch {
          // ignore
        }
      }
    }
  };
  walk(dirPath);
  return { audioCount, totalBytes };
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
          reject(new Error((stderr || err.message || 'Extraction failed.').trim().slice(0, 240)));
        } else {
          resolve();
        }
      }
    );
  });
}

function validateZipEntriesPosix(zipPath) {
  return new Promise((resolve, reject) => {
    execFile(
      'unzip',
      ['-Z1', zipPath],
      { timeout: 60 * 1000, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error((stderr || err.message || 'Could not inspect zip archive.').trim().slice(0, 240)));
          return;
        }
        const lines = String(stdout || '')
          .split(/\r?\n/)
          .filter(Boolean);
        if (lines.length > MAX_EXTRACTED_FILES) {
          reject(new Error('Archive exceeds maximum file count.'));
          return;
        }
        for (const entry of lines) {
          if (
            entry.startsWith('/') ||
            entry.startsWith('\\') ||
            /^[A-Za-z]:/.test(entry) ||
            entry.split(/[\\/]+/).includes('..')
          ) {
            reject(new Error('Blocked unsafe path inside archive.'));
            return;
          }
        }
        resolve();
      }
    );
  });
}

function extractZipPosix(zipPath, destDir) {
  return validateZipEntriesPosix(zipPath).then(
    () =>
      new Promise((resolve, reject) => {
        ensureDir(destDir);
        execFile(
          'unzip',
          ['-o', '-q', zipPath, '-d', destDir],
          { timeout: 10 * 60 * 1000, maxBuffer: 4 * 1024 * 1024 },
          (err, _stdout, stderr) => {
            if (err) {
              reject(new Error((stderr || err.message || 'Extraction failed.').trim().slice(0, 240)));
            } else {
              resolve();
            }
          }
        );
      })
  );
}

function extractZipSafe(zipPath, destDir) {
  if (process.platform === 'win32') {
    return extractZipWindows(zipPath, destDir);
  }
  return extractZipPosix(zipPath, destDir);
}

function createPackManager({ storageManager, getMainWindow }) {
  let activeRequest = null;
  let activeCancelFlag = false;
  let activeTempFile = null;

  function getSamplesRoot() {
    const cfg = storageManager.getResolvedConfig();
    return path.join(path.dirname(cfg.presetsDir), 'Samples');
  }

  function getPacksDir() {
    const dir = path.join(getSamplesRoot(), 'Packs');
    ensureDir(dir);
    return dir;
  }

  function emitProgress(payload) {
    try {
      const win = getMainWindow();
      if (win && !win.isDestroyed()) {
        win.webContents.send('hexa-packs:progress', payload);
      }
    } catch {
      // ignore closed window
    }
  }

  function listInstalledPacks() {
    const packsDir = getPacksDir();
    const out = [];
    let entries = [];
    try {
      entries = fs.readdirSync(packsDir, { withFileTypes: true });
    } catch {
      return out;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const full = path.join(packsDir, entry.name);
      const stats = getDirStats(full);
      out.push({
        id: entry.name,
        name: entry.name.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
        folderPath: full,
        audioCount: stats.audioCount,
        totalBytes: stats.totalBytes,
      });
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  async function openPacksFolder() {
    const dir = getPacksDir();
    const err = await shell.openPath(dir);
    return { ok: !err, error: err || undefined, path: dir };
  }

  function cancelDownload() {
    activeCancelFlag = true;
    if (activeRequest) {
      try {
        activeRequest.destroy(new Error('Download canceled by user.'));
      } catch {
        // ignore
      }
      activeRequest = null;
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
      packName: '',
      bytesDownloaded: 0,
      totalBytes: 0,
      percent: 0,
      message: 'Download canceled.',
    });
    return { ok: true };
  }

  function streamHttpsToFile(urlStr, destFile, packName, redirectDepth = 0) {
    return new Promise((resolve, reject) => {
      if (activeCancelFlag) {
        reject(new Error('Download canceled by user.'));
        return;
      }
      if (redirectDepth > MAX_REDIRECTS) {
        reject(new Error('Too many redirects while downloading pack.'));
        return;
      }
      let parsed;
      try {
        parsed = validatePackUrl(urlStr);
      } catch (err) {
        reject(err);
        return;
      }

      const req = https.get(
        parsed,
        {
          headers: {
            'User-Agent': 'Hexa-DAW-Pack-Manager',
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
            streamHttpsToFile(nextUrl, destFile, packName, redirectDepth + 1)
              .then(resolve)
              .catch(reject);
            return;
          }

          if (status < 200 || status >= 300) {
            res.resume();
            reject(new Error(`Server responded with HTTP ${status}.`));
            return;
          }

          const totalBytes = Number(res.headers['content-length'] || 0) || 0;
          if (totalBytes > MAX_PACK_BYTES) {
            res.resume();
            reject(new Error('Pack exceeds the 5 GB download safety limit.'));
            return;
          }

          ensureDir(path.dirname(destFile));
          const fileStream = fs.createWriteStream(destFile);
          let bytesDownloaded = 0;
          let lastEmit = 0;

          res.on('data', (chunk) => {
            if (activeCancelFlag) {
              req.destroy(new Error('Download canceled by user.'));
              return;
            }
            bytesDownloaded += chunk.length;
            if (bytesDownloaded > MAX_PACK_BYTES) {
              req.destroy(new Error('Pack exceeds the 5 GB download safety limit.'));
              return;
            }
            const now = Date.now();
            if (now - lastEmit >= 120) {
              lastEmit = now;
              const percent = totalBytes > 0 ? Math.min(99, Math.round((bytesDownloaded / totalBytes) * 100)) : 0;
              emitProgress({
                stage: 'downloading',
                packName,
                bytesDownloaded,
                totalBytes,
                percent,
                message: 'Downloading drum pack…',
              });
            }
          });

          res.pipe(fileStream);

          fileStream.on('finish', () => {
            fileStream.close(() => {
              activeRequest = null;
              resolve({ bytesDownloaded, totalBytes: totalBytes || bytesDownloaded });
            });
          });

          const onFail = (err) => {
            activeRequest = null;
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

      activeRequest = req;
      req.on('timeout', () => {
        req.destroy(new Error('Download timed out.'));
      });
      req.on('error', (err) => {
        activeRequest = null;
        reject(err);
      });
    });
  }

  async function installExtractedZip(zipPath, rawPackName) {
    const packsDir = getPacksDir();
    const packName = (rawPackName || derivePackName(zipPath) || 'Drum Pack').trim();
    const slug = safeSlug(packName, 'drum-pack');
    const destDir = path.resolve(packsDir, slug);

    if (!isInsideDir(destDir, packsDir)) {
      throw new Error('Invalid destination pack folder.');
    }

    emitProgress({
      stage: 'extracting',
      packName,
      bytesDownloaded: 0,
      totalBytes: 0,
      percent: 100,
      message: `Extracting "${packName}"…`,
    });

    await extractZipSafe(zipPath, destDir);

    emitProgress({
      stage: 'indexing',
      packName,
      bytesDownloaded: 0,
      totalBytes: 0,
      percent: 100,
      message: 'Indexing audio samples…',
    });

    const audioFiles = collectAudioFiles(destDir, destDir);
    if (audioFiles.length === 0) {
      throw new Error('No supported audio files (.wav, .mp3, .ogg, .flac, .aiff) were found in this archive.');
    }

    emitProgress({
      stage: 'done',
      packName,
      bytesDownloaded: 0,
      totalBytes: 0,
      percent: 100,
      extractedCount: audioFiles.length,
      message: `Installed "${packName}" (${audioFiles.length} samples)`,
    });

    return {
      ok: true,
      packName,
      folderPath: destDir,
      samples: audioFiles,
    };
  }

  async function downloadPackFromUrl(rawUrl, optionalName) {
    if (activeRequest) {
      return { ok: false, error: 'A drum pack download is already in progress.' };
    }
    activeCancelFlag = false;

    const cfg = storageManager.getResolvedConfig();
    const packName = (typeof optionalName === 'string' && optionalName.trim())
      ? optionalName.trim().slice(0, 64)
      : derivePackName(rawUrl);
    const tempZip = path.join(cfg.cacheDir, `hexa-pack-${Date.now()}.zip`);
    activeTempFile = tempZip;

    try {
      validatePackUrl(rawUrl);
      emitProgress({
        stage: 'downloading',
        packName,
        bytesDownloaded: 0,
        totalBytes: 0,
        percent: 0,
        message: `Starting download for "${packName}"…`,
      });

      await streamHttpsToFile(rawUrl, tempZip, packName);
      if (activeCancelFlag) {
        return { ok: false, canceled: true, error: 'Download canceled.' };
      }

      const result = await installExtractedZip(tempZip, packName);
      return result;
    } catch (err) {
      const msg = err?.message || 'Failed to download drum pack.';
      emitProgress({
        stage: activeCancelFlag ? 'canceled' : 'error',
        packName,
        bytesDownloaded: 0,
        totalBytes: 0,
        percent: 0,
        message: msg,
      });
      return { ok: false, canceled: activeCancelFlag, error: msg };
    } finally {
      activeRequest = null;
      activeTempFile = null;
      try {
        if (fs.existsSync(tempZip)) fs.rmSync(tempZip, { force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  }

  async function importLocalPackZip() {
    const win = getMainWindow();
    const res = await dialog.showOpenDialog(win || undefined, {
      title: 'Import Drum Pack (.zip)',
      properties: ['openFile'],
      filters: [{ name: 'Drum Pack Archive', extensions: ['zip'] }],
    });
    if (res.canceled || !res.filePaths || res.filePaths.length === 0) {
      return { ok: false, canceled: true };
    }
    const zipPath = res.filePaths[0];
    try {
      return await installExtractedZip(zipPath, derivePackName(zipPath));
    } catch (err) {
      const msg = err?.message || 'Failed to import drum pack.';
      emitProgress({
        stage: 'error',
        packName: derivePackName(zipPath),
        bytesDownloaded: 0,
        totalBytes: 0,
        percent: 0,
        message: msg,
      });
      return { ok: false, error: msg };
    }
  }

  return {
    getPacksDir,
    listInstalledPacks,
    openPacksFolder,
    downloadPackFromUrl,
    cancelDownload,
    importLocalPackZip,
  };
}

module.exports = { createPackManager };
