import fs from 'fs';
import https from 'https';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const pkgPath = path.join(rootDir, 'package.json');

function parseBaseVersion(raw) {
  const cleaned = String(raw || '').trim().replace(/^v/i, '');
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+)(?:\.(\d+))?)?/);
  if (!match) {
    throw new Error(`Invalid SemVer version in package.json: "${raw}"`);
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    channel: match[4] || 'alpha',
    channelNumber: match[5] ? Number(match[5]) : 0,
  };
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function fetchReleases(repo, token) {
  return new Promise((resolve) => {
    if (!repo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
      resolve([]);
      return;
    }

    const headers = {
      'User-Agent': 'Hexa-Release-Version-Resolver',
      Accept: 'application/vnd.github+json',
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const req = https.get(
      {
        hostname: 'api.github.com',
        path: `/repos/${repo}/releases?per_page=100`,
        headers,
        timeout: 10000,
      },
      (res) => {
        if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
          res.resume();
          resolve([]);
          return;
        }
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            resolve(Array.isArray(parsed) ? parsed : []);
          } catch {
            resolve([]);
          }
        });
        res.on('error', () => resolve([]));
      }
    );

    req.on('timeout', () => {
      req.destroy();
      resolve([]);
    });
    req.on('error', () => resolve([]));
  });
}

async function resolveVersion() {
  const args = process.argv.slice(2);
  const shouldApply = args.includes('--apply');

  const pkgRaw = fs.readFileSync(pkgPath, 'utf8');
  const pkg = JSON.parse(pkgRaw);
  const ref = process.env.GITHUB_REF || '';
  const refName = process.env.GITHUB_REF_NAME || '';
  const repo = process.env.GITHUB_REPOSITORY || (typeof pkg.repository === 'string' ? pkg.repository : '');
  const token = process.env.GITHUB_TOKEN || '';
  const runNumber = Math.max(0, Number.parseInt(process.env.GITHUB_RUN_NUMBER || '0', 10) || 0);

  let version;
  let tag;

  if (ref.startsWith('refs/tags/v') && refName) {
    // Respect explicit manual version tags (e.g., v0.3.0-alpha.5 or v0.3.0).
    tag = refName;
    version = refName.replace(/^v/i, '');
  } else {
    const base = parseBaseVersion(pkg.version);
    const releases = await fetchReleases(repo, token);
    const channelRegex = new RegExp(
      `^v?${base.major}\\.${base.minor}\\.${base.patch}-${escapeRegex(base.channel)}\\.(\\d+)$`,
      'i'
    );

    let highestExisting = 0;
    for (const rel of releases) {
      if (!rel || typeof rel.tag_name !== 'string') continue;
      const m = rel.tag_name.trim().match(channelRegex);
      if (!m) continue;
      const num = Number.parseInt(m[1], 10);
      if (Number.isFinite(num) && num > highestExisting) {
        highestExisting = num;
      }
    }

    const nextNumber =
      highestExisting === 0
        ? Math.max(1, base.channelNumber)
        : Math.max(highestExisting + 1, base.channelNumber);
    version = `${base.major}.${base.minor}.${base.patch}-${base.channel}.${nextNumber}`;
    tag = `v${version}`;
  }

  const prerelease = version.includes('-');

  if (shouldApply && pkg.version !== version) {
    pkg.version = version;
    fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
  }

  const outputPath = process.env.GITHUB_OUTPUT;
  if (outputPath) {
    fs.appendFileSync(
      outputPath,
      `version=${version}\ntag=${tag}\nprerelease=${prerelease}\n`,
      'utf8'
    );
  }

  console.log(`Resolved Hexa release version: ${version} (tag: ${tag}, prerelease: ${prerelease})`);
}

resolveVersion().catch((err) => {
  console.error('Failed to resolve release version:', err?.message || err);
  process.exit(1);
});
