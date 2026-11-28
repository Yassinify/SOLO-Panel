// Downloads the Mihomo binary for linux-amd64 (Railway/Nixpacks build
// target) from the official MetaCubeX/mihomo GitHub releases and writes it
// to ./bin/mihomo. Runs via the package.json `postinstall` script, after
// install-singbox.js.
//
// If MIHOMO_VERSION is set (e.g. v1.19.29), that exact tag is used. If
// unset, the GitHub API's "latest release" is used (stable only).
// Release assets are single gzip-compressed binaries (not archives), so
// extraction uses Node's built-in zlib and no system tool is needed.
// The asset is picked from the release's real asset list instead of a
// hard-coded URL, because Mihomo ships several linux-amd64 variants.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const zlib = require('zlib');

const BIN_DIR = path.join(__dirname, '..', 'bin');
const BIN_PATH = path.join(BIN_DIR, 'mihomo');

// Persistent across Nixpacks builds (see nixpacks.toml) so a repeat
// deploy with the same version copies the binary instead of downloading.
const CACHE_DIR = process.env.MIHOMO_CACHE_DIR || path.join(os.homedir(), '.cache', 'mihomo');

const API_BASE = 'https://api.github.com/repos/MetaCubeX/mihomo/releases';

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    https
      .get(url, { headers: { 'User-Agent': 'solo-panel-install-script' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          fetchJson(res.headers.location).then(resolve, reject);
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`GitHub API request failed: HTTP ${res.statusCode} for ${url}`));
          return;
        }
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          try {
            resolve(JSON.parse(body));
          } catch (err) {
            reject(new Error(`Failed to parse GitHub API response: ${err.message}`));
          }
        });
      })
      .on('error', reject);
  });
}

// Download a URL into memory, following redirects (GitHub release assets
// redirect to a CDN).
function downloadBuffer(url) {
  return new Promise((resolve, reject) => {
    https
      .get(url, { headers: { 'User-Agent': 'solo-panel-install-script' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          downloadBuffer(res.headers.location).then(resolve, reject);
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`Download failed: HTTP ${res.statusCode} for ${url}`));
          return;
        }
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      })
      .on('error', reject);
  });
}

// Release JSON for the pinned tag, or for the latest stable release.
async function fetchRelease() {
  const pinned = process.env.MIHOMO_VERSION;
  if (pinned) {
    return fetchJson(`${API_BASE}/tags/${pinned}`);
  }
  console.log('MIHOMO_VERSION not set, looking up latest Mihomo release from GitHub...');
  return fetchJson(`${API_BASE}/latest`);
}

// Pick the linux-amd64 gzip asset. The plain build is preferred; the
// "compatible" build (for old CPUs) and the "v1" build are fallbacks.
function pickAsset(release) {
  const version = release.tag_name;
  const wantedNames = [
    `mihomo-linux-amd64-${version}.gz`,
    `mihomo-linux-amd64-compatible-${version}.gz`,
    `mihomo-linux-amd64-v1-${version}.gz`,
  ];
  const assets = release.assets || [];
  for (const wanted of wantedNames) {
    const found = assets.find((asset) => asset.name === wanted);
    if (found) return found;
  }
  const available = assets.map((asset) => asset.name).filter((name) => name.includes('linux-amd64'));
  throw new Error(`No linux-amd64 asset found in ${version}. Linux amd64 assets seen: ${available.join(', ') || 'none'}`);
}

function installFromCache(cachedBinPath, version) {
  console.log(`Mihomo ${version} found in build cache, copying (no download) ...`);
  fs.copyFileSync(cachedBinPath, BIN_PATH);
  fs.chmodSync(BIN_PATH, 0o755);
  console.log(`Mihomo ${version} installed at ${BIN_PATH}`);
}

async function main() {
  if (fs.existsSync(BIN_PATH)) {
    console.log(`Mihomo already present at ${BIN_PATH}, skipping download.`);
    return;
  }

  if (!fs.existsSync(BIN_DIR)) {
    fs.mkdirSync(BIN_DIR, { recursive: true });
  }

  // With a pinned version the cache can be checked without any API call.
  const pinned = process.env.MIHOMO_VERSION;
  if (pinned) {
    const pinnedCachePath = path.join(CACHE_DIR, `mihomo-${pinned}`);
    if (fs.existsSync(pinnedCachePath)) {
      installFromCache(pinnedCachePath, pinned);
      return;
    }
  }

  const release = await fetchRelease();
  if (!release || !release.tag_name) {
    throw new Error('GitHub API did not return a tag_name for the release');
  }
  const version = release.tag_name;
  const cachedBinPath = path.join(CACHE_DIR, `mihomo-${version}`);

  if (fs.existsSync(cachedBinPath)) {
    installFromCache(cachedBinPath, version);
    return;
  }

  const asset = pickAsset(release);
  console.log(`Downloading Mihomo ${version} from ${asset.browser_download_url} ...`);
  const compressed = await downloadBuffer(asset.browser_download_url);

  console.log('Decompressing Mihomo binary ...');
  fs.writeFileSync(BIN_PATH, zlib.gunzipSync(compressed));
  fs.chmodSync(BIN_PATH, 0o755);

  // Save a copy into the (build-cached) CACHE_DIR for the next build.
  try {
    if (!fs.existsSync(CACHE_DIR)) {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
    }
    fs.copyFileSync(BIN_PATH, cachedBinPath);
  } catch (err) {
    console.warn(`Could not write Mihomo to build cache (non-fatal): ${err.message}`);
  }

  console.log(`Mihomo ${version} installed at ${BIN_PATH}`);
}

main().catch((err) => {
  console.error('Failed to install Mihomo:', err.message);
  // Non-fatal: don't break `npm install` / the Railway build. The core
  // will just fail to spawn at runtime with a clear error.
  process.exitCode = 0;
});
