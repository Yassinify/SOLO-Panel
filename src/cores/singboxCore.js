// sing-box implementation of the generic core interface (see
// cores/index.js).
'use strict';

const fs = require('fs');
const net = require('net');
const manager = require('../singbox/manager');
const { buildSingboxConfig, CLASH_API_PORT } = require('../singbox/config');
const { sampleTraffic } = require('../singbox/stats');

const NAME = 'singbox';

// Build a sing-box config object from `inbounds` DB rows.
function generateConfig(inboundRows) {
  return buildSingboxConfig(inboundRows);
}

// Try building a config; report success/failure instead of throwing
// (e.g. a row with a transport sing-box does not support).
function validateConfig(inboundRows) {
  try {
    generateConfig(inboundRows);
    return { valid: true };
  } catch (err) {
    return { valid: false, error: err.message };
  }
}

// Whether the sing-box binary is installed.
async function install() {
  return fs.existsSync(manager.SINGBOX_BIN_PATH);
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
// from the Clash API, so approximate). Empty map = "no traffic data",
// which the stats poller already handles.
async function getStats() {
  try {
    return await sampleTraffic();
  } catch {
    return new Map();
  }
}

const CLASH_PORT_TIMEOUT_MS = 2000;

// Resolves if the Clash API port accepts a TCP connection.
function checkClashPort() {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port: CLASH_API_PORT, timeout: CLASH_PORT_TIMEOUT_MS });
    socket.once('connect', () => { socket.destroy(); resolve(); });
    socket.once('timeout', () => { socket.destroy(); reject(new Error('Clash API port timed out')); });
    socket.once('error', (err) => { socket.destroy(); reject(err); });
  });
}

// Health check: process alive + Clash API port accepting connections.
async function healthCheck() {
  if (!manager.isRunning()) {
    return { healthy: false, reason: 'process not running' };
  }
  try {
    await checkClashPort();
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
