// Samples per-inbound traffic from Mihomo's external controller. Mihomo has
// no per-user counters, so this reads GET /connections (same shape as the
// Clash API that sing-box exposes, see singbox/stats.js). Each connection
// reports cumulative bytes and a `metadata.inboundName`, which is the
// listener name `inbound-<row id>` (see config.js). `metadata.inboundUser`
// (`client-<row id>`) is used as a fallback.
//
// Approximate by design: /connections lists only OPEN connections, so
// bytes a connection moves between its last sample and its close are lost.
'use strict';

const http = require('http');
const { CONTROLLER_PORT } = require('./config');

const REQUEST_TIMEOUT_MS = 5000;

// Cumulative bytes seen at the previous sample, keyed by connection id.
// Replaced on every successful sample, so closed connections drop out.
let lastSeen = new Map();

// GET /connections and parse the JSON body.
function fetchConnections() {
  return new Promise((resolve, reject) => {
    const req = http.get(
      { host: '127.0.0.1', port: CONTROLLER_PORT, path: '/connections', timeout: REQUEST_TIMEOUT_MS },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`Mihomo controller returned HTTP ${res.statusCode}`));
          return;
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          try {
            resolve(JSON.parse(body));
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('Mihomo controller request timed out')));
    req.on('error', reject);
  });
}

// "inbound-3" or "client-3" -> 3. Returns null for anything that is not one of our inbounds.
function inboundIdFromMetadata(metadata) {
  const source = metadata || {};
  const match = /^inbound-(\d+)$/.exec(source.inboundName || '') || /^client-(\d+)$/.exec(source.inboundUser || '');
  return match ? Number(match[1]) : null;
}

// Turn a /connections payload into per-inbound traffic since the previous
// sample, and remember the current totals for the next one.
// `upload` = client -> server, matching xray's uplink.
// @returns {Map<number, {uplink: number, downlink: number}>} keyed by inbounds.id
function toInboundTraffic(payload) {
  const byInboundId = new Map();
  const current = new Map();

  for (const conn of (payload && payload.connections) || []) {
    const upload = Number(conn.upload) || 0;
    const download = Number(conn.download) || 0;
    current.set(conn.id, { upload, download });

    const inboundId = inboundIdFromMetadata(conn.metadata);
    if (inboundId === null) continue;

    const previous = lastSeen.get(conn.id) || { upload: 0, download: 0 };
    const uplink = Math.max(0, upload - previous.upload);
    const downlink = Math.max(0, download - previous.download);
    if (!uplink && !downlink) continue;

    const total = byInboundId.get(inboundId) || { uplink: 0, downlink: 0 };
    total.uplink += uplink;
    total.downlink += downlink;
    byInboundId.set(inboundId, total);
  }

  lastSeen = current;
  return byInboundId;
}

// Per-inbound traffic since the previous call. Rejects if the controller is unreachable.
async function sampleTraffic() {
  return toInboundTraffic(await fetchConnections());
}

module.exports = { sampleTraffic, toInboundTraffic, inboundIdFromMetadata };
