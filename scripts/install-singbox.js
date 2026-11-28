// Downloads the sing-box binary for linux-amd64 (Railway/Nixpacks
// build target) from the official SagerNet/sing-box GitHub releases and
// extracts it to ./bin/sing-box. Runs via the package.json
// `postinstall` script, after install-xray.js.
//
// If SINGBOX_VERSION is set (e.g. v1.12.0), that exact tag is used. If
// unset, the GitHub API's "latest release" is used (stable only).
// Release assets are .tar.gz, so extraction uses the system `tar`
// (present on Linux build images and on Windows 10+).
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { execFileSync } = require('child_process');

const BIN_DIR = path.join(__dirname, '..', 'bin');
const BIN_PATH = path.join(BIN_DIR, 'sing-box');
const TAR_PATH = path.join(BIN_DIR, 'singbox-download.tar.gz');
const EXTRACT_DIR = path.join(BIN_DIR, 'singbox-extract');

// Persistent across Nixpacks builds (see nixpacks.toml) so a repeat
// deploy with the same version copies the binary instead of downloading.
const CACHE_DIR = process.env.SINGBOX_CACHE_DIR || path.join(os.homedir(), '.cache', 'singbox');

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    https
      .get(url, { headers: { 'User-Agent': 'solo-panel-install-script' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          fetchJson(res.headers.location).then(resolve, reject);
          return;
        }
        if (res.statusCode !== 200) {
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

async function resolveVersion() {
  if (process.env.SINGBOX_VERSION) {
    return process.env.SINGBOX_VERSION;
  }
  console.log('SINGBOX_VERSION not set, looking up latest sing-box release from GitHub...');
  const latest = await fetchJson('https://api.github.com/repos/SagerNet/sing-box/releases/latest');
  if (!latest || !latest.tag_name) {
    throw new Error('GitHub API did not return a tag_name for the latest release');
  }
  return latest.tag_name;
}

function download(url, destPath) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(destPath);
    https
      .get(url, (res) => {
        // Follow redirects (GitHub release assets redirect to a CDN).
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          file.close();
          fs.unlinkSync(destPath);
          download(res.headers.location, destPath).then(resolve, reject);
          return;
        }
        if (res.statusCode !== 200) {
          reject(new Error(`Download failed: HTTP ${res.statusCode} for ${url}`));
          return;
        }
        res.pipe(file);
        file.on('finish', () => file.close(resolve));
      })
      .on('error', reject);
  });
}

async function main() {
  if (fs.existsSync(BIN_PATH)) {
    console.log(`sing-box already present at ${BIN_PATH}, skipping download.`);
    return;
  }

  if (!fs.existsSync(BIN_DIR)) {
    fs.mkdirSync(BIN_DIR, { recursive: true });
  }

  const version = await resolveVersion();
  const cachedBinPath = path.join(CACHE_DIR, `sing-box-${version}`);

  if (fs.existsSync(cachedBinPath)) {
    console.log(`sing-box ${version} found in build cache, copying (no download) ...`);
    fs.copyFileSync(cachedBinPath, BIN_PATH);
    fs.chmodSync(BIN_PATH, 0o755);
    console.log(`sing-box ${version} installed at ${BIN_PATH}`);
    return;
  }

  // Asset names use the version without the leading "v".
  const bare = version.replace(/^v/, '');
  const assetDir = `sing-box-${bare}-linux-amd64`;
  const downloadUrl = `https://github.com/SagerNet/sing-box/releases/download/${version}/${assetDir}.tar.gz`;

  console.log(`Downloading sing-box ${version} from ${downloadUrl} ...`);
  await download(downloadUrl, TAR_PATH);

  console.log('Extracting sing-box binary ...');
  fs.mkdirSync(EXTRACT_DIR, { recursive: true });
  execFileSync('tar', ['-xzf', TAR_PATH, '-C', EXTRACT_DIR]);
  fs.copyFileSync(path.join(EXTRACT_DIR, assetDir, 'sing-box'), BIN_PATH);
  fs.chmodSync(BIN_PATH, 0o755);
  fs.rmSync(EXTRACT_DIR, { recursive: true, force: true });
  fs.unlinkSync(TAR_PATH);

  // Save a copy into the (build-cached) CACHE_DIR for the next build.
  try {
    if (!fs.existsSync(CACHE_DIR)) {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
    }
    fs.copyFileSync(BIN_PATH, cachedBinPath);
  } catch (err) {
    console.warn(`Could not write sing-box to build cache (non-fatal): ${err.message}`);
  }

  console.log(`sing-box ${version} installed at ${BIN_PATH}`);
}

main().catch((err) => {
  console.error('Failed to install sing-box:', err.message);
  // Non-fatal: don't break `npm install` / the Railway build. The core
  // will just fail to spawn at runtime with a clear error.
  process.exitCode = 0;
});
