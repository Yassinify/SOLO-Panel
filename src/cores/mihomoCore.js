// Mihomo implementation of the generic core interface (see
// cores/index.js, where it is registered).
'use strict';

const fs = require('fs');
const net = require('net');
const manager = require('../mihomo/manager');
const { buildMihomoConfig, CONTROLLER_PORT } = require('../mihomo/config');
const { sampleTraffic } = require('../mihomo/stats');

const NAME = 'mihomo';

// Build a Mihomo config object from `inbounds` DB rows.
function generateConfig(inboundRows) {
  return buildMihomoConfig(inboundRows);
}

// Try building a config; report success/failure instead of throwing
// (e.g. a row with a transport Mihomo does not support).
function validateConfig(inboundRows) {
  try {
    generateConfig(inboundRows);
    return { valid: true };
  } catch (err) {
    return { valid: false, error: err.message };
  }
}

// Whether the Mihomo binary is installed.
async function install() {
  return fs.existsSync(manager.MIHOMO_BIN_PATH);
}

function start(inboundRows) {
  manager.start(generateConfig(inboundRows));
}

function stop() {
  return manager.stop();
}

async function restart(inboundRows) {
  await manager.restart(generateConfig(inboundRows));
}

function status() {
  return manager.isRunning() ? 'running' : 'stopped';
}

// Per-inbound traffic since the last call, keyed by inbounds.id (sampled
// from the external controller, so approximate). Empty map = "no traffic
// data", which the stats poller already handles.
async function getStats() {
  try {
    return await sampleTraffic();
  } catch {
    return new Map();
  }
}

const CONTROLLER_PORT_TIMEOUT_MS = 2000;

// Resolves if the external controller port accepts a TCP connection.
function checkControllerPort() {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port: CONTROLLER_PORT, timeout: CONTROLLER_PORT_TIMEOUT_MS });
    socket.once('connect', () => { socket.destroy(); resolve(); });
    socket.once('timeout', () => { socket.destroy(); reject(new Error('controller port timed out')); });
    socket.once('error', (err) => { socket.destroy(); reject(err); });
  });
}

// Health check: process alive + external controller port accepting connections.
async function healthCheck() {
  if (!manager.isRunning()) {
    return { healthy: false, reason: 'process not running' };
  }
  try {
    await checkControllerPort();
    return { healthy: true };
  } catch (err) {
    return { healthy: false, reason: err.message };
  }
}

module.exports = {
  name: NAME,
  install,
  start,
  stop,
  restart,
  status,
  validateConfig,
  generateConfig,
  getStats,
  healthCheck,
};
