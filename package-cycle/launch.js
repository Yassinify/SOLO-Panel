// Starts run.js in the background and returns at once, so `npm start` continues
// to the panel. Any failure here is only logged and never blocks the panel.
'use strict';

const path = require('path');
const { spawn } = require('child_process');

try {
  const child = spawn(process.execPath, [path.join(__dirname, 'run.js')], { stdio: 'inherit' });
  child.on('error', (err) => console.error('Package cycle did not start:', err.message));
  child.unref();
} catch (err) {
  console.error('Package cycle did not start:', err.message);
}
