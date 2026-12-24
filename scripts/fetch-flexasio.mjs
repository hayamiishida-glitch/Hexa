#!/usr/bin/env node
/**
 * Fetches the official, open-source FlexASIO (MIT License) installer
 * from GitHub Releases (https://github.com/dechamps/FlexASIO) for bundling
 * inside the Hexa Studio Windows NSIS installer.
 *
 * Output:
 *   native/asio-driver/FlexASIO-Setup.exe
 *   native/asio-driver/flexasio-meta.json
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const outDir = path.join(rootDir, 'native', 'asio-driver');
const outExe = path.join(outDir, 'FlexASIO-Setup.exe');
const outMeta = path.join(outDir, 'flexasio-meta.json');

// Official MIT-licensed FlexASIO GitHub repository & pinned verified fallback
const GITHUB_REPO = 'dechamps/FlexASIO';
const PINNED_FALLBACK = {
  tag: 'flexasio-1.10b',
  version: '1.10b',
  name: 'FlexASIO-1.10b.exe',
  url: 'https://github.com/dechamps/FlexASIO/releases/download/flexasio-1.10b/FlexASIO-1.10b.exe',
};

const MIN_EXE_BYTES = 400 * 1024; // FlexASIO Inno installer is ~3–6 MB

function buildHeaders(accept = 'application/vnd.github+json') {
  const headers = {
    'User-Agent': 'Hexa-Studio-Build/1.0 (+https://github.com/HexaDAW/Hexa)',
    Accept: accept,
  };
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function resolveLatestFlexAsioAsset() {
  try {
    const apiUrl = `https://api.github.com/repos/${GITHUB_REPO}/releases?per_page=8`;
    const res = await fetch(apiUrl, { headers: buildHeaders() });
    if (!res.ok) {
      throw new Error(`GitHub API HTTP ${res.status}`);
    }
    const releases = await res.json();
    if (!Array.isArray(releases)) {
      throw new Error('Unexpected GitHub releases payload');
    }
    for (const rel of releases) {
      if (!rel || rel.draft || rel.prerelease) continue;
      const assets = Array.isArray(rel.assets) ? rel.assets : [];
      const exeAsset = assets.find(
        (a) =>
          a &&
          typeof a.name === 'string' &&
          /^FlexASIO-[0-9].*\.exe$/i.test(a.name) &&
          typeof a.browser_download_url === 'string' &&
          a.browser_download_url.startsWith('https://')
      );
      if (exeAsset) {
        const verMatch = exeAsset.name.match(/^FlexASIO-(.+)\.exe$/i);
        return {
          tag: rel.tag_name || 'latest',
          version: verMatch ? verMatch[1] : rel.tag_name || 'latest',
          name: exeAsset.name,
          url: exeAsset.browser_download_url,
          publishedAt: rel.published_at || null,
          source: 'github-latest-api',
        };
      }
    }
  } catch (err) {
    console.warn(`[fetch-flexasio] GitHub API lookup fell back to pinned release: ${err.message}`);
  }
  return {
    ...PINNED_FALLBACK,
    publishedAt: null,
    source: 'pinned-fallback',
  };
}

function validatePeExecutable(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < MIN_EXE_BYTES) {
    throw new Error(`Downloaded FlexASIO installer is too small (${buf?.length ?? 0} bytes).`);
  }
  // Must start with 'MZ' Windows PE DOS header
  if (buf[0] !== 0x4d || buf[1] !== 0x5a) {
    throw new Error('Downloaded FlexASIO file is not a valid Windows executable (missing MZ header).');
  }
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });

  // Skip network download if valid cached installer already exists and --force is not passed
  const force = process.argv.includes('--force');
  if (!force && fs.existsSync(outExe) && fs.existsSync(outMeta)) {
    try {
      const existing = fs.readFileSync(outExe);
      validatePeExecutable(existing);
      const meta = JSON.parse(fs.readFileSync(outMeta, 'utf8'));
      console.log(
        `[fetch-flexasio] Using cached ${meta.name || 'FlexASIO-Setup.exe'} (${(existing.length / 1048576).toFixed(2)} MB, sha256=${meta.sha256?.slice(0, 12)}...)`
      );
      return;
    } catch {
      // Re-download if cache is invalid
    }
  }

  const target = await resolveLatestFlexAsioAsset();
  console.log(`[fetch-flexasio] Downloading ${target.name} from ${target.url} (${target.source})...`);

  const res = await fetch(target.url, {
    headers: buildHeaders('application/octet-stream'),
    redirect: 'follow',
  });
  if (!res.ok) {
    throw new Error(`Failed to download ${target.url}: HTTP ${res.status} ${res.statusText}`);
  }

  const arrayBuf = await res.arrayBuffer();
  const buf = Buffer.from(arrayBuf);
  validatePeExecutable(buf);

  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const tmpExe = `${outExe}.tmp`;
  fs.writeFileSync(tmpExe, buf);
  fs.renameSync(tmpExe, outExe);

  const meta = {
    driver: 'FlexASIO',
    license: 'MIT',
    repository: `https://github.com/${GITHUB_REPO}`,
    tag: target.tag,
    version: target.version,
    name: target.name,
    url: target.url,
    bytes: buf.length,
    sha256,
    fetchedAt: new Date().toISOString(),
  };
  fs.writeFileSync(outMeta, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');

  console.log(
    `[fetch-flexasio] Ready: ${outExe} (${(buf.length / 1048576).toFixed(2)} MB, sha256=${sha256})`
  );
}

main().catch((err) => {
  console.error(`[fetch-flexasio] ERROR: ${err.message}`);
  process.exit(1);
});
