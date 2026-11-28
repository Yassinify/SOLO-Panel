// Manages the Mihomo binary as a child process: writes a generated
// config to disk, then starts/stops/restarts Mihomo with it.
// Mihomo only ever listens on internal loopback ports here.
'use strict';

const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { DATA_DIR } = require('../db');

// Mihomo keeps its own runtime files (cache, downloaded data) in its home
// directory, so it gets a subfolder instead of sharing the data dir root.
const HOME_DIR = path.join(DATA_DIR, 'mihomo');
const CONFIG_PATH = path.join(HOME_DIR, 'config.yaml');
const MIHOMO_BIN_PATH = process.env.MIHOMO_BIN_PATH || path.join(__dirname, '..', '..', 'bin', 'mihomo');

let mihomoProcess = null;

function isRunning() {
  return mihomoProcess !== null;
}

// The config is written as JSON, which is valid YAML 1.2 (see config.js).
function writeConfig(config) {
  if (!fs.existsSync(HOME_DIR)) {
    fs.mkdirSync(HOME_DIR, { recursive: true });
  }
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
}

// Start Mihomo with the given config. No-op if already running
// (call restart() to apply a new config to a running instance).
function start(config) {
  if (isRunning()) {
    console.warn('Mihomo already running; call restart() to apply a new config.');
    return;
  }

  writeConfig(config);

  mihomoProcess = spawn(MIHOMO_BIN_PATH, ['-d', HOME_DIR, '-f', CONFIG_PATH], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  mihomoProcess.stdout.on('data', (chunk) => {
    process.stdout.write(`[mihomo] ${chunk}`);
  });
  mihomoProcess.stderr.on('data', (chunk) => {
    process.stderr.write(`[mihomo] ${chunk}`);
  });

  mihomoProcess.on('exit', (code, signal) => {
    console.log(`[mihomo] process exited (code=${code}, signal=${signal})`);
    mihomoProcess = null;
  });

  mihomoProcess.on('error', (err) => {
    console.error('[mihomo] failed to start:', err.message);
    mihomoProcess = null;
  });
}

// Stop Mihomo if running. Resolves once the process has exited.
function stop() {
  return new Promise((resolve) => {
    if (!isRunning()) {
      resolve();
      return;
    }
    mihomoProcess.once('exit', () => resolve());
    mihomoProcess.kill('SIGTERM');
  });
}

// Stop the running instance (if any) and start again with a new config.
async function restart(config) {
  await stop();
  start(config);
}

module.exports = { start, stop, restart, isRunning, CONFIG_PATH, MIHOMO_BIN_PATH };
