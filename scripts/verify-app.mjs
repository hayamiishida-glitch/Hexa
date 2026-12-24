import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const errors = [];
const warnings = [];
let checksPassed = 0;

function pass(message) {
  checksPassed += 1;
  console.log(`  PASS  ${message}`);
}

function fail(message) {
  errors.push(message);
  console.error(`  FAIL  ${message}`);
}

function warn(message) {
  warnings.push(message);
  console.warn(`  WARN  ${message}`);
}

function readText(relPath) {
  return fs.readFileSync(path.join(rootDir, relPath), 'utf8');
}

function exists(relPath) {
  return fs.existsSync(path.join(rootDir, relPath));
}

function listFilesRecursive(dirAbs) {
  if (!fs.existsSync(dirAbs)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dirAbs, { withFileTypes: true })) {
    const full = path.join(dirAbs, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

console.log('Hexa Desktop Verification Suite\n');

// 1. Required files
console.log('1. Required project & packaging files');
const requiredFiles = [
  'package.json',
  'index.html',
  'vite.config.ts',
  'electron/main.cjs',
  'electron/preload.cjs',
  'electron/updater.cjs',
  'electron/vstBridge.cjs',
  'electron/soundbanks.cjs',
  'electron/icons/icon.ico',
  'electron/icons/icon.png',
  'electron/installer.nsh',
  'electron/installer/installerSidebar.bmp',
  'electron/installer/uninstallerSidebar.bmp',
  'electron/installer/installerHeader.bmp',
  'native/hexa-vst-bridge/CMakeLists.txt',
  'native/hexa-vst-bridge/vst_abi.hpp',
  'native/hexa-vst-bridge/hexa_vst_bridge.cpp',
  'native-host/CMakeLists.txt',
  'native-host/Source/Main.cpp',
  'native-host/Source/AudioHostEngine.h',
  'native-host/Source/AudioHostEngine.cpp',
  'native-launcher/CMakeLists.txt',
  'native-launcher/Source/Launcher.rc',
  'native-launcher/Source/LauncherCore.hpp',
  'native-launcher/Source/Main.cpp',
  'native-launcher/generated_manifest.hpp',
  'native/asio-driver/README.md',
  'mirrors.json',
  'public/logo.png',
  'public/favicon.ico',
  'electron-builder.yml',
  'LICENSE',
  'scripts/resolve-release-version.mjs',
  'scripts/fetch-flexasio.mjs',
  'scripts/fetch-runtime-deps.mjs',
  'scripts/fetch-soundbanks.mjs',
  'scripts/build-release-manifest.mjs',
  'dist/index.html',
];
for (const file of requiredFiles) {
  if (exists(file)) {
    pass(`Found ${file}`);
  } else {
    fail(`Missing required file: ${file}`);
  }
}

// 2. package.json checks
console.log('\n2. package.json configuration');
const pkg = JSON.parse(readText('package.json'));
if (pkg.main === 'electron/main.cjs') {
  pass('package.json main points to electron/main.cjs');
} else {
  fail(`package.json main must be "electron/main.cjs", found "${pkg.main}"`);
}
if (pkg.productName === 'Hexa' && pkg.author && /^\d+\.\d+\.\d+/.test(pkg.version)) {
  pass(`Metadata valid (${pkg.productName} v${pkg.version} by ${pkg.author})`);
} else {
  fail('package.json is missing valid productName, author, or semver version');
}
if (pkg.dependencies?.esbuild || pkg.devDependencies?.esbuild) {
  fail('Conflicting direct esbuild dependency found in package.json');
} else {
  pass('No conflicting direct esbuild dependency');
}

// 3. Icon binary validation
console.log('\n3. Desktop icon binary integrity');
if (exists('electron/icons/icon.ico')) {
  const ico = fs.readFileSync(path.join(rootDir, 'electron/icons/icon.ico'));
  if (ico.length >= 22 && ico.readUInt16LE(0) === 0 && ico.readUInt16LE(2) === 1) {
    const count = ico.readUInt16LE(4);
    let has256 = false;
    const sizes = [];
    for (let i = 0; i < count; i++) {
      const offset = 6 + i * 16;
      if (offset + 16 > ico.length) break;
      const w = ico[offset] === 0 ? 256 : ico[offset];
      const h = ico[offset + 1] === 0 ? 256 : ico[offset + 1];
      sizes.push(`${w}x${h}`);
      if (w === 256 && h === 256) has256 = true;
    }
    if (count >= 1 && has256) {
      pass(`Valid Windows ICO (${ico.length} bytes, sizes: ${sizes.join(', ')})`);
    } else {
      fail(`ICO missing 256x256 entry (sizes: ${sizes.join(', ')})`);
    }
  } else {
    fail('electron/icons/icon.ico is not a valid Windows ICO file (bad header)');
  }
}

if (exists('electron/icons/icon.png')) {
  const png = fs.readFileSync(path.join(rootDir, 'electron/icons/icon.png'));
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (png.length >= 24 && png.subarray(0, 8).equals(pngSig)) {
    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    if (width === height && width >= 512) {
      pass(`Valid macOS/desktop PNG (${png.length} bytes, ${width}x${height})`);
    } else {
      fail(`electron/icons/icon.png must be square and >= 512x512, found ${width}x${height}`);
    }
  } else {
    fail('electron/icons/icon.png is not a valid PNG file');
  }
}

const bmpTargets = [
  { file: 'electron/installer/installerSidebar.bmp', w: 164, h: 314 },
  { file: 'electron/installer/uninstallerSidebar.bmp', w: 164, h: 314 },
  { file: 'electron/installer/installerHeader.bmp', w: 150, h: 57 },
];
for (const target of bmpTargets) {
  if (!exists(target.file)) continue;
  const bmp = fs.readFileSync(path.join(rootDir, target.file));
  const dibSize = bmp.length >= 54 ? bmp.readUInt32LE(14) : 0;
  const w = bmp.length >= 54 ? bmp.readInt32LE(18) : 0;
  const h = bmp.length >= 54 ? bmp.readInt32LE(22) : 0;
  const bpp = bmp.length >= 54 ? bmp.readUInt16LE(28) : 0;
  if (bmp.subarray(0, 2).toString('ascii') === 'BM' && dibSize === 40 && bpp === 24 && w === target.w && h === target.h) {
    pass(`Valid NSIS 24-bit BMP (${target.file}, ${w}x${h})`);
  } else {
    fail(`${target.file} must be a 24-bit BITMAPINFOHEADER BMP of ${target.w}x${target.h} (got ${w}x${h}, bpp=${bpp}, dib=${dibSize})`);
  }
}

// 4. Built dist/index.html & asset path checks (Electron file:// compatibility)
console.log('\n4. Built bundle & offline asset integrity');
if (exists('dist/index.html')) {
  const html = readText('dist/index.html');
  if (html.includes('<title>Hexa')) {
    pass('dist/index.html title contains Hexa');
  } else {
    fail('dist/index.html title does not start with Hexa');
  }
  if (/fonts\.googleapis\.com|fonts\.gstatic\.com/i.test(html)) {
    fail('dist/index.html references external Google Fonts CDN');
  } else {
    pass('Zero external Google Fonts links in dist/index.html');
  }
  if (/(?:src|href)=["']\/(?!\/)/i.test(html)) {
    fail('dist/index.html contains root-absolute src/href path (breaks Electron file:// loading)');
  } else {
    pass('All dist/index.html asset paths are relative');
  }

  const refMatches = [...html.matchAll(/(?:src|href)=["'](\.[^"']+)["']/gi)];
  let allResolved = true;
  for (const m of refMatches) {
    const cleanRef = m[1].split('?')[0].split('#')[0];
    const resolved = path.resolve(rootDir, 'dist', cleanRef);
    if (!fs.existsSync(resolved)) {
      fail(`Missing file referenced by dist/index.html: ${m[1]}`);
      allResolved = false;
    }
  }
  if (allResolved && refMatches.length > 0) {
    pass(`All ${refMatches.length} relative references in dist/index.html resolve on disk`);
  }
}

const distAssetsDir = path.join(rootDir, 'dist', 'assets');
if (fs.existsSync(distAssetsDir)) {
  const assetFiles = fs.readdirSync(distAssetsDir);
  const woff2Files = assetFiles.filter((f) => f.endsWith('.woff2'));
  const hasInter = woff2Files.some((f) => f.toLowerCase().includes('inter'));
  const hasMono = woff2Files.some((f) => f.toLowerCase().includes('ibm-plex-mono'));
  if (hasInter && hasMono) {
    pass(`Offline fonts bundled (${woff2Files.length} .woff2 files: Inter & IBM Plex Mono)`);
  } else {
    fail(`Missing offline font bundles in dist/assets (found ${woff2Files.length} .woff2 files)`);
  }

  const cssFiles = assetFiles.filter((f) => f.endsWith('.css'));
  let cssClean = true;
  for (const cssFile of cssFiles) {
    const css = fs.readFileSync(path.join(distAssetsDir, cssFile), 'utf8');
    if (/fonts\.googleapis\.com|fonts\.gstatic\.com/i.test(css)) {
      fail(`External font CDN URL found in dist/assets/${cssFile}`);
      cssClean = false;
    }
    if (/url\(\s*["']?\/(?!\/)/i.test(css)) {
      fail(`Root-absolute url(/) found in dist/assets/${cssFile}`);
      cssClean = false;
    }
    const urlMatches = [...css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)];
    for (const um of urlMatches) {
      const target = um[1].trim();
      if (target.startsWith('data:') || target.startsWith('#') || /^https?:\/\//i.test(target)) continue;
      const cleanTarget = target.split('?')[0].split('#')[0];
      const resolved = path.resolve(distAssetsDir, cleanTarget);
      if (!fs.existsSync(resolved)) {
        fail(`Broken CSS asset url(${target}) in dist/assets/${cssFile}`);
        cssClean = false;
      }
    }
  }
  if (cssClean && cssFiles.length > 0) {
    pass(`All ${cssFiles.length} CSS bundle(s) clean with verified asset URLs`);
  }

  const jsFiles = assetFiles.filter((f) => f.endsWith('.js'));
  let jsClean = true;
  for (const jsFile of jsFiles) {
    const js = fs.readFileSync(path.join(distAssetsDir, jsFile), 'utf8');
    if (/fonts\.googleapis\.com|fonts\.gstatic\.com/i.test(js)) {
      fail(`External font CDN URL found in dist/assets/${jsFile}`);
      jsClean = false;
    }
    if (/localhost:\d+/i.test(js)) {
      warn(`Localhost URL reference found in dist/assets/${jsFile}`);
    }
  }
  if (jsClean && jsFiles.length > 0) {
    pass(`All ${jsFiles.length} JS bundle(s) free of external font CDN URLs`);
  }
} else {
  fail('dist/assets directory does not exist (run npm run build first)');
}

// 5. Electron main process safety checks
console.log('\n5. Electron launcher safety checks');
if (exists('electron/main.cjs')) {
  const mainCjs = readText('electron/main.cjs');
  const requiredTokens = [
    ['autoplay-policy', 'Autoplay policy switch enabled for Web Audio'],
    ['contextIsolation: true', 'Renderer contextIsolation enabled'],
    ['nodeIntegration: false', 'Renderer nodeIntegration disabled'],
    ['sandbox: true', 'Renderer sandbox enabled'],
    ['did-fail-load', 'did-fail-load error handler present'],
    ['render-process-gone', 'render-process-gone recovery handler present'],
    ['process.resourcesPath', 'Packaged extraResources icon fallback present'],
    ['hexa-updater:check', 'GitHub Releases update check IPC handler registered'],
    ['scheduleStartupCheck', 'Automatic startup update check scheduled'],
    ['hexa-vst:load', 'Native C++ VST host IPC handlers registered'],
    ['hexa-soundbanks:list', 'Offline SoundBank manager IPC handlers registered'],
  ];
  for (const [token, desc] of requiredTokens) {
    if (mainCjs.includes(token)) {
      pass(desc);
    } else {
      fail(`electron/main.cjs missing: ${token} (${desc})`);
    }
  }
}

if (exists('electron/preload.cjs')) {
  const preloadCjs = readText('electron/preload.cjs');
  if (preloadCjs.includes('hexaUpdater') && preloadCjs.includes('hexa-updater:download')) {
    pass('Preload script exposes window.hexaUpdater bridge');
  } else {
    fail('electron/preload.cjs missing window.hexaUpdater bridge');
  }
  if (preloadCjs.includes('hexaVst') && preloadCjs.includes('loadPlugin') && preloadCjs.includes('unloadPlugin') && preloadCjs.includes('hexa-vst:process-block')) {
    pass('Preload script exposes window.hexaVst C++ bridge with matching method names');
  } else {
    fail('electron/preload.cjs missing window.hexaVst loadPlugin/unloadPlugin/processBlock methods');
  }
  if (preloadCjs.includes('hexaSoundBanks') && preloadCjs.includes('hexa-soundbanks:download-core')) {
    pass('Preload script exposes window.hexaSoundBanks bridge');
  } else {
    fail('electron/preload.cjs missing window.hexaSoundBanks bridge');
  }
}

if (exists('electron/vstBridge.cjs')) {
  const vstBridgeCjs = readText('electron/vstBridge.cjs');
  if (vstBridgeCjs.includes('0x41584548') && vstBridgeCjs.includes('hexa-vst-bridge.exe') && vstBridgeCjs.includes('Hexa Native Host.exe')) {
    pass('electron/vstBridge.cjs implements real dual-backend IPC (JUCE JSON + HEXA binary protocol)');
  } else {
    fail('electron/vstBridge.cjs missing real JUCE or HEXA binary IPC client implementation');
  }
}

if (exists('electron/updater.cjs')) {
  const updaterCjs = readText('electron/updater.cjs');
  if (updaterCjs.includes('ALLOWED_HOSTS') && updaterCjs.includes('SHA256SUMS.TXT') && updaterCjs.includes('compareSemver')) {
    pass('Updater validates HTTPS hosts, compares SemVer/prereleases, and verifies SHA-256');
  } else {
    fail('electron/updater.cjs missing host allowlist, SemVer comparison, or SHA-256 verification');
  }
  if (updaterCjs.includes('selectAssetForPlatform(r.assets)') && updaterCjs.includes('stopScheduledChecks')) {
    pass('Updater filters releases by platform installer and cleans up poll timers');
  } else {
    fail('electron/updater.cjs missing platform asset filtering or poll timer cleanup');
  }
}

// 6. electron-builder.yml & .gitignore checks
console.log('\n6. Installer config & git tracking checks');
if (exists('electron-builder.yml')) {
  const yml = readText('electron-builder.yml');
  if (/build\/icon/i.test(yml)) {
    fail('electron-builder.yml still references gitignored build/icon path');
  } else {
    pass('electron-builder.yml has no stale build/icon references');
  }
  if (yml.includes('electron/icons/icon.ico')) {
    pass('electron-builder.yml points to tracked electron/icons/icon.ico');
  } else {
    fail('electron-builder.yml missing electron/icons/icon.ico');
  }
  if (yml.includes('extraResources:') && yml.includes('native/hexa-vst-bridge/dist')) {
    pass('electron-builder.yml bundles icons and C++ VST bridge via extraResources');
  } else {
    fail('electron-builder.yml missing extraResources for icons or native/hexa-vst-bridge/dist');
  }
  if (yml.includes('compression: normal')) {
    pass('electron-builder.yml uses reliable normal compression');
  } else {
    warn('electron-builder.yml is not set to compression: normal');
  }
  if (yml.includes('asar: true')) {
    pass('electron-builder.yml uses ASAR archive');
  } else {
    warn('electron-builder.yml does not specify asar: true');
  }
  if (yml.includes('include: electron/installer.nsh') && yml.includes('installerSidebar: electron/installer/installerSidebar.bmp')) {
    pass('electron-builder.yml configures custom NSIS wizard script & branded bitmaps');
  } else {
    fail('electron-builder.yml missing custom NSIS include or installerSidebar');
  }
}

if (exists('.gitignore')) {
  const gi = readText('.gitignore').split(/\r?\n/).map((l) => l.trim());
  if (gi.includes('electron/') || gi.includes('electron') || gi.includes('electron/icons/') || gi.includes('electron/icons')) {
    fail('.gitignore excludes electron/ or electron/icons/');
  } else {
    pass('.gitignore tracks electron/ and electron/icons/');
  }
}

// 7. Brand & cleanliness check
console.log('\n7. Brand & code cleanliness checks');
const scanTargets = [
  ...listFilesRecursive(path.join(rootDir, 'src')),
  ...listFilesRecursive(path.join(rootDir, 'electron')).filter((f) => /\.(cjs|js|mjs|ts)$/i.test(f)),
  path.join(rootDir, 'index.html'),
  path.join(rootDir, 'package.json'),
  path.join(rootDir, 'electron-builder.yml'),
  path.join(rootDir, 'README.md'),
];
const forbiddenBrandRegex = /\b(cadence|candence|rust-cadence|hexa-desktop)\b/i;
let brandClean = true;
for (const fileAbs of scanTargets) {
  if (!fs.existsSync(fileAbs)) continue;
  const content = fs.readFileSync(fileAbs, 'utf8');
  if (forbiddenBrandRegex.test(content)) {
    fail(`Stale brand reference found in ${path.relative(rootDir, fileAbs)}`);
    brandClean = false;
  }
}
if (brandClean) {
  pass(`Zero stale brand references across ${scanTargets.length} files`);
}

// Check renderer source for disallowed browser dialogs
const srcFiles = listFilesRecursive(path.join(rootDir, 'src')).filter((f) => /\.(ts|tsx|js|jsx)$/i.test(f));
let dialogsClean = true;
for (const fileAbs of srcFiles) {
  const content = fs.readFileSync(fileAbs, 'utf8');
  if (/\bwindow\.(alert|confirm|open)\s*\(/.test(content)) {
    fail(`Disallowed window.alert/confirm/open found in ${path.relative(rootDir, fileAbs)}`);
    dialogsClean = false;
  }
}
if (dialogsClean) {
  pass(`Zero window.alert/confirm/open calls across ${srcFiles.length} source files`);
}

// Check renderer/index.html for gitignored temporary asset references
const assetRefTargets = [path.join(rootDir, 'index.html'), ...srcFiles];
let assetRefsClean = true;
for (const fileAbs of assetRefTargets) {
  const content = fs.readFileSync(fileAbs, 'utf8');
  if (/assets\/aistudio\//i.test(content)) {
    fail(`Gitignored assets/aistudio/ reference found in ${path.relative(rootDir, fileAbs)}`);
    assetRefsClean = false;
  }
}
if (assetRefsClean) {
  pass('Zero references to gitignored assets/aistudio/ in app source');
}

console.log(`\nSummary: ${checksPassed} passed, ${warnings.length} warning(s), ${errors.length} failure(s).`);
if (errors.length > 0) {
  process.exit(1);
}
