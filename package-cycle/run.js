// Standalone process: for 10 minutes it repeatedly downloads a fixed set of npm
// packages into a temp folder and removes them, then takes a random rest. It shares no code with the
// panel and does not touch the panel's dependencies or data.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

// Only used to make sure the temp folder is never inside the panel's data.
const DATA_DIR = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH ||
  path.join(__dirname, '..', 'data');
const PACKAGES = ['mongodb', 'jsonwebtoken', 'pug', 'cors', 'helmet', 'nodemon'];
const START_DELAY_MIN = 5;
const MIN_REST_MIN = 60;
const MAX_REST_MIN = 120;
const RUN_MINUTES = 10;
const MIN_PAUSE_SEC = 2;
const MAX_PAUSE_SEC = 10;
const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
// npm is paused for part of every slice, so it runs at most 40% of the time.
const THROTTLE_SLICE_MS = 100;
const THROTTLE_PAUSE_MS = 60;
// Each run needs at most half of what is free; these are generous estimates.
const NEEDED_MEMORY_BYTES = 200 * 1024 * 1024;
const NEEDED_DISK_BYTES = 200 * 1024 * 1024;

let timer = null;
let child = null;
let workDir = null;
let restMinutes = null;
let stopped = false;

function isInsideDataDir(target) {
  if (!fs.existsSync(DATA_DIR)) return false;
  const relative = path.relative(fs.realpathSync(DATA_DIR), fs.realpathSync(target));
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function hasEnoughResources() {
  const disk = fs.statfsSync(os.tmpdir());
  const freeMemory = process.availableMemory ? process.availableMemory() : os.freemem();
  return freeMemory / 2 >= NEEDED_MEMORY_BYTES && (disk.bavail * disk.bsize) / 2 >= NEEDED_DISK_BYTES;
}

// npm_* variables set by `npm start` could redirect the install into the project.
function cleanEnv() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^npm_/i.test(name)));
  return { ...env, UV_THREADPOOL_SIZE: '1' };
}

function npmCliPath() {
  if (process.env.npm_execpath) return process.env.npm_execpath;
  const nodeDir = path.dirname(process.execPath);
  const base = process.platform === 'win32' ? nodeDir : path.join(nodeDir, '..', 'lib');
  return path.join(base, 'node_modules', 'npm', 'bin', 'npm-cli.js');
}

// On Linux npm runs in its own process group, so one signal reaches all of it.
function signalChild(signal) {
  if (!child || !child.pid) return;
  try {
    if (process.platform === 'win32') child.kill(signal);
    else process.kill(-child.pid, signal);
  } catch {
    // Already exited.
  }
}

// Windows has no SIGSTOP, so the CPU limit applies elsewhere only.
function throttleChild() {
  if (process.platform === 'win32') return () => {};
  let resumeTimer = null;
  const pauseTimer = setInterval(() => {
    signalChild('SIGSTOP');
    resumeTimer = setTimeout(() => signalChild('SIGCONT'), THROTTLE_PAUSE_MS);
  }, THROTTLE_SLICE_MS);
  return () => {
    clearInterval(pauseTimer);
    clearTimeout(resumeTimer);
  };
}

function install(directory) {
  const args = [
    npmCliPath(), 'install', ...PACKAGES,
    '--prefix', directory,
    '--cache', path.join(directory, '.cache'),
    '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock',
    '--maxsockets=2',
  ];
  return new Promise((resolve, reject) => {
    child = spawn(process.execPath, args, {
      cwd: directory,
      env: cleanEnv(),
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let errorOutput = '';
    child.stderr.on('data', (chunk) => { errorOutput = (errorOutput + chunk).slice(-1000); });

    const stopThrottle = throttleChild();
    const timeout = setTimeout(() => signalChild('SIGKILL'), INSTALL_TIMEOUT_MS);
    child.on('error', (err) => { errorOutput = err.message; });
    child.on('close', (code) => {
      stopThrottle();
      clearTimeout(timeout);
      child = null;
      if (code === 0) resolve();
      else reject(new Error(`npm install failed (code ${code}): ${errorOutput.trim()}`));
    });
  });
}

function removeWorkDir() {
  if (!workDir) return;
  try {
    fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 3 });
    workDir = null;
  } catch (err) {
    console.error('Package cycle: could not remove', workDir, err.message);
  }
}

async function downloadAndRemove(round) {
  if (isInsideDataDir(os.tmpdir())) throw new Error('temp folder is inside the data folder');
  if (!hasEnoughResources()) {
    console.warn('Package cycle: skipped, not enough free memory or disk');
    return;
  }
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'package-cycle-'));
  try {
    fs.writeFileSync(path.join(workDir, 'package.json'), '{"private":true}');
    const startedAt = Date.now();
    await install(workDir);
    const installed = PACKAGES.filter((name) => fs.existsSync(path.join(workDir, 'node_modules', name)));
    console.log(`Package cycle: round ${round}: downloaded ${installed.length}/${PACKAGES.length} packages in ${Math.round((Date.now() - startedAt) / 1000)}s`);
  } finally {
    removeWorkDir();
  }
}

function randomInt(min, max) {
  return min + Math.floor(Math.random() * (max - min + 1));
}

// A failed download ends the run early instead of retrying against the registry.
async function runForWindow() {
  const deadline = Date.now() + RUN_MINUTES * 60 * 1000;
  for (let round = 1; !stopped && Date.now() < deadline; round++) {
    await downloadAndRemove(round);
    await new Promise((resolve) => setTimeout(resolve, randomInt(MIN_PAUSE_SEC, MAX_PAUSE_SEC) * 1000));
  }
}

// A whole number of minutes that differs from the previous rest.
function nextRestMinutes() {
  let minutes;
  do {
    minutes = randomInt(MIN_REST_MIN, MAX_REST_MIN);
  } while (minutes === restMinutes);
  restMinutes = minutes;
  return minutes;
}

function schedule(minutes) {
  timer = setTimeout(async () => {
    try {
      await runForWindow();
    } catch (err) {
      if (!stopped) console.error('Package cycle:', err.message);
    }
    if (stopped) return;
    const rest = nextRestMinutes();
    console.log(`Package cycle: next run in ${rest} min`);
    schedule(rest);
  }, minutes * 60 * 1000);
}

function stop() {
  stopped = true;
  clearTimeout(timer);
  signalChild('SIGKILL');
  removeWorkDir();
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    stop();
    process.exit(0);
  });
}

schedule(START_DELAY_MIN);
