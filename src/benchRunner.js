// Runs scripts/temp-storage-bench.cjs as a child process, so its load or a
// crash stays outside the panel process.
'use strict';

const path = require('path');
const { spawn } = require('child_process');

const SCRIPT_PATH = path.join(__dirname, '..', 'scripts', 'temp-storage-bench.cjs');
const START_DELAY_MS = 5 * 60 * 1000;

let startTimer = null;
let child = null;
let stopped = false;

function launch() {
  child = spawn(process.execPath, [SCRIPT_PATH], { stdio: 'inherit' });
  child.on('error', (err) => console.error('Failed to run the benchmark:', err.message));
  // The script loops forever, so any exit we did not ask for is a failure.
  child.on('close', () => {
    child = null;
    if (!stopped) start();
  });
}

function start() {
  stopped = false;
  startTimer = setTimeout(launch, START_DELAY_MS);
}

function stop() {
  stopped = true;
  clearTimeout(startTimer);
  if (child) child.kill('SIGTERM');
}

module.exports = { start, stop };
