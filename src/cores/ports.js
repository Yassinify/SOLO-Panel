// Core-aware internal-port lookup for one `inbounds` row. Use this
// instead of xray/config.js's formula directly.
'use strict';

const { internalPortForInbound: xrayInternalPort } = require('../xray/config');
const { internalPortForInbound: singboxInternalPort } = require('../singbox/config');
const { internalPortForInbound: mihomoInternalPort } = require('../mihomo/config');

// Port rule per core, keyed by `inbounds.core`. Row ids are unique
// across cores (shared AUTOINCREMENT), so every core can derive its
// loopback port from the row id without colliding with another core's
// rows, as long as each core uses its own base range (xray 10000+id,
// sing-box 20000+id, Mihomo 30000+id). A core's own control port (xray
// Stats API 10085, sing-box Clash API 9090, Mihomo controller 9091) must
// stay out of every core's range; xray's rule already skips 10085.
const PORT_RULES = {
  xray: xrayInternalPort,
  singbox: singboxInternalPort,
  mihomo: mihomoInternalPort,
};

function internalPortForRow(row) {
  const portForId = PORT_RULES[row.core];
  // Fail loudly: silently falling back to another core's rule would
  // route traffic to the wrong process.
  if (!portForId) throw new Error(`No internal port rule for core: ${row.core}`);
  return portForId(row.id);
}

module.exports = { internalPortForRow };
