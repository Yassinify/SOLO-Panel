// Builds a sing-box JSON config from `inbounds` DB rows. Mirrors
// xray/config.js: every inbound listens on an internal 127.0.0.1 port
// without TLS (Railway's edge terminates TLS; xray/proxy.js routes
// requests on the single public port to the right internal port).
// Pure functions only -- no DB access, no process spawning.
'use strict';

// Loopback port base for sing-box inbounds (xray uses 10000+id).
const INTERNAL_PORT_BASE = 20000;

// Fixed loopback port for sing-box's Clash API (external controller),
// used for health checks and traffic sampling. Must stay outside the
// per-inbound ranges (10000+id for xray, 20000+id for sing-box).
const CLASH_API_PORT = 9090;

// Transports the official sing-box build supports for these protocols.
// XHTTP is not in the official build, so it is rejected explicitly
// instead of being silently served as something else.
const SUPPORTED_TRANSPORTS = ['ws', 'httpupgrade'];

function internalPortForInbound(inboundId) {
  return INTERNAL_PORT_BASE + inboundId;
}

// Name attached to the inbound's user; traffic is attributed per
// inbound row, so this mirrors xray's `client-<id>` tag.
function userNameForInbound(inboundId) {
  return `client-${inboundId}`;
}

function buildTransport(inboundRow) {
  if (!SUPPORTED_TRANSPORTS.includes(inboundRow.transport)) {
    throw new Error(`sing-box does not support transport: ${inboundRow.transport}`);
  }
  return { type: inboundRow.transport, path: inboundRow.path };
}

// Build a single sing-box inbound object from one `inbounds` row.
function buildInbound(inboundRow) {
  const name = userNameForInbound(inboundRow.id);
  let users;
  if (inboundRow.protocol === 'vless') {
    users = [{ name, uuid: inboundRow.client_uuid }];
  } else if (inboundRow.protocol === 'trojan') {
    users = [{ name, password: inboundRow.trojan_password }];
  } else {
    throw new Error(`sing-box does not support protocol: ${inboundRow.protocol}`);
  }

  return {
    type: inboundRow.protocol,
    tag: `inbound-${inboundRow.id}`,
    listen: '127.0.0.1',
    listen_port: internalPortForInbound(inboundRow.id),
    users,
    transport: buildTransport(inboundRow),
  };
}

// Build the full sing-box config object. `inboundRows` are all active.
function buildSingboxConfig(inboundRows) {
  return {
    log: { level: 'warn' },
    // Clash API: used to check the core is alive and, in a later
    // phase, to sample per-inbound traffic.
    experimental: {
      clash_api: { external_controller: `127.0.0.1:${CLASH_API_PORT}` },
    },
    inbounds: inboundRows.map((row) => buildInbound(row)),
    outbounds: [{ type: 'direct', tag: 'direct' }],
  };
}

module.exports = {
  buildSingboxConfig,
  internalPortForInbound,
  userNameForInbound,
  CLASH_API_PORT,
  SUPPORTED_TRANSPORTS,
};
