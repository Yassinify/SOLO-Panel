// Builds a Mihomo config from `inbounds` DB rows. Mirrors singbox/config.js:
// every listener binds 127.0.0.1 without its own TLS (Railway's edge
// terminates TLS; xray/proxy.js routes requests on the single public port
// to the right internal port). Pure functions only -- no DB access, no
// process spawning.
//
// The result is written as JSON: JSON is valid YAML 1.2, so Mihomo reads it
// from its config.yaml without a YAML writer here.
'use strict';

// Loopback port base for Mihomo listeners (xray 10000+id, sing-box 20000+id).
const INTERNAL_PORT_BASE = 30000;

// Fixed loopback port for Mihomo's external controller, used for health
// checks and (later) traffic sampling. Must stay outside every per-inbound
// range and differ from sing-box's Clash API port (9090).
const CONTROLLER_PORT = 9091;

// Transports Mihomo can serve as a listener, per protocol. Not a plain
// list like sing-box's: Mihomo has no httpupgrade listener, and its trojan
// listener has no xhttp. Unsupported combos are rejected explicitly instead
// of being silently served as something else.
const SUPPORTED_TRANSPORTS_BY_PROTOCOL = {
  vless: ['ws', 'xhttp'],
  trojan: ['ws'],
};

function internalPortForInbound(inboundId) {
  return INTERNAL_PORT_BASE + inboundId;
}

// Name attached to the inbound's user; traffic is attributed per inbound
// row, so this mirrors xray's and sing-box's `client-<id>`.
function userNameForInbound(inboundId) {
  return `client-${inboundId}`;
}

// Listener name, unique per row (Mihomo rejects duplicate listener names).
function listenerNameForInbound(inboundId) {
  return `inbound-${inboundId}`;
}

// Build a single Mihomo listener from one `inbounds` row.
function buildListener(inboundRow) {
  const transports = SUPPORTED_TRANSPORTS_BY_PROTOCOL[inboundRow.protocol];
  if (!transports) {
    throw new Error(`Mihomo does not support protocol: ${inboundRow.protocol}`);
  }
  if (!transports.includes(inboundRow.transport)) {
    throw new Error(`Mihomo does not support ${inboundRow.protocol} over ${inboundRow.transport}`);
  }

  const username = userNameForInbound(inboundRow.id);
  const listener = {
    name: listenerNameForInbound(inboundRow.id),
    type: inboundRow.protocol,
    listen: '127.0.0.1',
    port: internalPortForInbound(inboundRow.id),
    users: [
      inboundRow.protocol === 'vless'
        ? { username, uuid: inboundRow.client_uuid }
        : { username, password: inboundRow.trojan_password },
    ],
    // No certificate on the listener: TLS is already terminated by
    // Railway's edge. Mihomo otherwise refuses a listener without one.
    'allow-insecure': true,
  };

  if (inboundRow.transport === 'ws') {
    listener['ws-path'] = inboundRow.path;
  } else {
    listener['xhttp-config'] = { path: inboundRow.path };
  }
  return listener;
}

// Build the full Mihomo config object. `inboundRows` are all active.
function buildMihomoConfig(inboundRows) {
  return {
    'log-level': 'warning',
    'allow-lan': false,
    // Everything a listener accepts leaves directly; no routing rules.
    mode: 'direct',
    'external-controller': `127.0.0.1:${CONTROLLER_PORT}`,
    listeners: inboundRows.map((row) => buildListener(row)),
  };
}

module.exports = {
  buildMihomoConfig,
  internalPortForInbound,
  userNameForInbound,
  listenerNameForInbound,
  CONTROLLER_PORT,
  SUPPORTED_TRANSPORTS_BY_PROTOCOL,
};
