#!/usr/bin/env node
/**
 * Fetches official Windows runtime prerequisites needed by Hexa Studio & 3rd-party VSTs:
 *   1. Microsoft Visual C++ 2015-2022 x64 Redistributable -> native/runtime/vc_redist.x64.exe
 *   2. FlexASIO (MIT Open-Source ASIO Driver)              -> native/asio-driver/FlexASIO-Setup.exe
 */

import { execFileSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const runtimeDir = path.join(rootDir, 'native', 'runtime');
const vcOut = path.join(runtimeDir, 'vc_redist.x64.exe');
const vcMeta = path.join(runtimeDir, 'vcredist-meta.json');

const VCREDIST_URL = 'https://aka.ms/vs/17/release/vc_redist.x64.exe';
const MIN_VC_BYTES = 10 * 1024 * 1024; // ~24 MB

function validatePe(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < MIN_VC_BYTES) {
    throw new Error(`vc_redist.x64.exe unexpectedly small (${buf?.length ?? 0} bytes).`);
  }
  if (buf[0] !== 0x4d || buf[1] !== 0x5a) {
    throw new Error('vc_redist.x64.exe missing Windows PE MZ header.');
  }
}

async function fetchVcRedist(force = false) {
  fs.mkdirSync(runtimeDir, { recursive: true });
  if (!force && fs.existsSync(vcOut) && fs.existsSync(vcMeta)) {
    try {
      const existing = fs.readFileSync(vcOut);
      validatePe(existing);
      const meta = JSON.parse(fs.readFileSync(vcMeta, 'utf8'));
      console.log(
        `[fetch-runtime-deps] Using cached vc_redist.x64.exe (${(existing.length / 1048576).toFixed(2)} MB, sha256=${meta.sha256?.slice(0, 12)}...)`
      );
      return;
    } catch {
      // re-fetch if invalid
    }
  }

  console.log(`[fetch-runtime-deps] Downloading Microsoft VC++ 2015-2022 x64 Runtime from ${VCREDIST_URL}...`);
  const res = await fetch(VCREDIST_URL, {
    headers: { 'User-Agent': 'Hexa-Studio-Build/1.0' },
    redirect: 'follow',
  });
  if (!res.ok) {
    throw new Error(`Failed downloading vc_redist.x64.exe: HTTP ${res.status} ${res.statusText}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  validatePe(buf);

  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const tmp = `${vcOut}.tmp`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, vcOut);
  fs.writeFileSync(
    vcMeta,
    `${JSON.stringify(
      {
        name: 'Microsoft Visual C++ 2015-2022 Redistributable (x64)',
        url: VCREDIST_URL,
        bytes: buf.length,
        sha256,
        fetchedAt: new Date().toISOString(),
      },
      null,
      2
    )}\n`,
    'utf8'
  );
  console.log(`[fetch-runtime-deps] Ready: ${vcOut} (${(buf.length / 1048576).toFixed(2)} MB, sha256=${sha256})`);
}

async function main() {
  const force = process.argv.includes('--force');
  const skipVc = process.argv.includes('--skip-vcredist');

  execFileSync(process.execPath, [path.join(__dirname, 'fetch-flexasio.mjs'), ...(force ? ['--force'] : [])], {
    stdio: 'inherit',
  });

  if (!skipVc) {
    await fetchVcRedist(force);
  }
}

main().catch((err) => {
  console.error(`[fetch-runtime-deps] ERROR: ${err.message}`);
  process.exit(1);
});
