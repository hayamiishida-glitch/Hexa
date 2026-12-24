#!/usr/bin/env node
/**
 * Fetches free, permissively licensed offline studio SoundFonts and packages
 * them into release/Hexa-SoundBanks-Core.zip for distribution on Hugging Face Hub
 * and GitHub Releases fallback:
 *   - FluidR3_GM.sf2      (MIT License, ~141.5 MB)
 *   - GeneralUser-GS.sf2  (Permissive GeneralUser GS License, ~30.8 MB)
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import JSZip from 'jszip';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const cacheDir = path.join(rootDir, 'native', 'soundbanks-cache');
const releaseDir = path.join(rootDir, 'release');
const outZip = path.join(releaseDir, 'Hexa-SoundBanks-Core.zip');
const outMeta = path.join(releaseDir, 'soundbanks-meta.json');

const SOURCES = [
  {
    fileName: 'FluidR3_GM.sf2',
    url: 'https://github.com/pianobooster/fluid-soundfont/releases/download/v3.1/FluidR3_GM.sf2',
    minBytes: 100 * 1024 * 1024,
    license: 'MIT License (Frank Wen / pianobooster/fluid-soundfont)',
  },
  {
    fileName: 'GeneralUser-GS.sf2',
    url: 'https://raw.githubusercontent.com/mrbumpy409/GeneralUser-GS/main/GeneralUser-GS.sf2',
    minBytes: 20 * 1024 * 1024,
    license: 'GeneralUser GS License v2.0 (S. Christian Collins, free for music & software distribution)',
  },
];

function validateSf2Header(buf, name, minBytes) {
  if (!Buffer.isBuffer(buf) || buf.length < minBytes) {
    throw new Error(`${name} is smaller than expected (${buf?.length ?? 0} bytes).`);
  }
  const riff = buf.subarray(0, 4).toString('ascii');
  const sfbk = buf.subarray(8, 12).toString('ascii');
  if (riff !== 'RIFF' || sfbk !== 'sfbk') {
    throw new Error(`${name} is not a valid SoundFont2 RIFF/sfbk file.`);
  }
}

async function fetchFile(entry, force) {
  const dest = path.join(cacheDir, entry.fileName);
  if (!force && fs.existsSync(dest)) {
    try {
      const existing = fs.readFileSync(dest);
      validateSf2Header(existing, entry.fileName, entry.minBytes);
      console.log(`[fetch-soundbanks] Cached ${entry.fileName} (${(existing.length / 1048576).toFixed(1)} MB)`);
      return { ...entry, buffer: existing };
    } catch {
      // re-fetch corrupted cache
    }
  }

  console.log(`[fetch-soundbanks] Downloading ${entry.fileName} from ${entry.url}...`);
  const res = await fetch(entry.url, {
    headers: { 'User-Agent': 'Hexa-Studio-Build/1.0' },
    redirect: 'follow',
  });
  if (!res.ok) {
    throw new Error(`Failed downloading ${entry.fileName}: HTTP ${res.status}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  validateSf2Header(buf, entry.fileName, entry.minBytes);
  const tmp = `${dest}.tmp`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, dest);
  console.log(`[fetch-soundbanks] Downloaded ${entry.fileName} (${(buf.length / 1048576).toFixed(1)} MB)`);
  return { ...entry, buffer: buf };
}

async function main() {
  const force = process.argv.includes('--force');
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(releaseDir, { recursive: true });

  if (!force && fs.existsSync(outZip) && fs.existsSync(outMeta)) {
    const stat = fs.statSync(outZip);
    if (stat.size > 120 * 1024 * 1024) {
      console.log(`[fetch-soundbanks] Using existing ${outZip} (${(stat.size / 1048576).toFixed(1)} MB)`);
      return;
    }
  }

  const zip = new JSZip();
  const manifestBanks = [];

  for (const src of SOURCES) {
    const downloaded = await fetchFile(src, force);
    zip.file(src.fileName, downloaded.buffer);
    manifestBanks.push({
      fileName: src.fileName,
      bytes: downloaded.buffer.length,
      sha256: crypto.createHash('sha256').update(downloaded.buffer).digest('hex'),
      license: src.license,
      sourceUrl: src.url,
    });
  }

  const licenseNotice = [
    'Hexa Studio Core Offline SoundBanks',
    '==================================',
    '',
    ...manifestBanks.map(
      (b) => `- ${b.fileName} (${(b.bytes / 1048576).toFixed(1)} MB)\n  License: ${b.license}\n  Upstream: ${b.sourceUrl}\n  SHA-256: ${b.sha256}`
    ),
    '',
  ].join('\n');

  zip.file('LICENSE-SoundBanks.txt', licenseNotice);

  // Use STORE (no re-compression wait) since SF2 PCM samples are large; fast zip build & extraction
  console.log('[fetch-soundbanks] Packing Hexa-SoundBanks-Core.zip...');
  const zipBuf = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 3 },
  });

  const tmpZip = `${outZip}.tmp`;
  fs.writeFileSync(tmpZip, zipBuf);
  fs.renameSync(tmpZip, outZip);

  const zipSha = crypto.createHash('sha256').update(zipBuf).digest('hex');
  const meta = {
    fileName: 'Hexa-SoundBanks-Core.zip',
    bytes: zipBuf.length,
    sha256: zipSha,
    banks: manifestBanks,
    builtAt: new Date().toISOString(),
  };
  fs.writeFileSync(outMeta, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  console.log(`[fetch-soundbanks] Ready: ${outZip} (${(zipBuf.length / 1048576).toFixed(1)} MB, sha256=${zipSha})`);
}

main().catch((err) => {
  console.error(`[fetch-soundbanks] ERROR: ${err.message}`);
  process.exit(1);
});
