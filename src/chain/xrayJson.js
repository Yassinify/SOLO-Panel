// Builds full Xray client configs (JSON) for the subscription output when a Chain Config is enabled.
// Each config is one complete Xray client config that a client app can import. Pure functions only:
// no DB access, no I/O.
'use strict';

const SOLO_TAG = 'solo';

// Local ports of the client-side inbounds (the usual defaults of Xray client apps).
const LOCAL_SOCKS_PORT = 10808;
const LOCAL_HTTP_PORT = 10809;

// The transport settings of one SOLO link entry (ws, xhttp or httpupgrade, see xray/links.js).
function transportSettingsFor(entry) {
  if (entry.transport === 'ws') {
    return { wsSettings: { path: entry.path, headers: { Host: entry.host } } };
  }
  if (entry.transport === 'xhttp') {
    return { xhttpSettings: { path: entry.path, host: entry.host, mode: 'auto' } };
  }
  return { httpupgradeSettings: { path: entry.path, host: entry.host } };
}

// The outbound that connects to this panel for one link entry. Same values as the share link:
// TLS on the public port, SNI and Host = the entry's host, the entry's ALPN and fingerprint.
function buildSoloOutbound(entry, tag) {
  const outbound = { tag, protocol: entry.protocol };
  if (entry.protocol === 'vless') {
    outbound.settings = { vnext: [{ address: entry.host, port: entry.port, users: [{ id: entry.secret, encryption: 'none' }] }] };
  } else {
    outbound.settings = { servers: [{ address: entry.host, port: entry.port, password: entry.secret }] };
  }
  outbound.streamSettings = {
    network: entry.transport,
    security: 'tls',
    tlsSettings: {
      serverName: entry.host,
      alpn: String(entry.alpn).split(','),
      fingerprint: entry.fingerprint,
    },
    ...transportSettingsFor(entry),
  };
  return outbound;
}

// A complete client config around the given outbounds. The first outbound is the one traffic uses.
function buildClientConfig(remarks, outbounds) {
  return {
    remarks,
    log: { loglevel: 'warning' },
    inbounds: [
      { tag: 'socks', listen: '127.0.0.1', port: LOCAL_SOCKS_PORT, protocol: 'socks', settings: { udp: true }, sniffing: { enabled: true, destOverride: ['http', 'tls'] } },
      { tag: 'http', listen: '127.0.0.1', port: LOCAL_HTTP_PORT, protocol: 'http', settings: {}, sniffing: { enabled: true, destOverride: ['http', 'tls'] } },
    ],
    outbounds: [
      ...outbounds,
      { tag: 'direct', protocol: 'freedom' },
      { tag: 'block', protocol: 'blackhole' },
    ],
  };
}

// One full Xray client config for a plain (not chained) link entry: traffic goes straight to SOLO.
function buildPlainConfig(entry) {
  return buildClientConfig(entry.remark, [buildSoloOutbound(entry, 'proxy')]);
}

// One full Xray client config for a chained entry: traffic leaves through the user's own server
// (`chainOutbound`, the `outbound` of parseShareLink()), and that server is reached through SOLO.
// `dialerProxy` makes the user's outbound open its connection through the SOLO outbound. The given
// outbound is copied, never changed.
function buildChainedConfig(entry, chainOutbound, remarks) {
  const outbound = structuredClone(chainOutbound);
  outbound.tag = 'proxy';
  outbound.streamSettings = outbound.streamSettings || {};
  outbound.streamSettings.sockopt = { ...outbound.streamSettings.sockopt, dialerProxy: SOLO_TAG };
  return buildClientConfig(remarks, [outbound, buildSoloOutbound(entry, SOLO_TAG)]);
}

// A non-functional config that only carries text in `remarks` (the info and warning items). Same dummy
// target as buildUsageInfoLink() in xray/links.js: vless to 127.0.0.1:443 with an all-zero UUID, never meant
// to be connected to.
function buildDummyConfig(remarks) {
  return buildClientConfig(remarks, [{
    tag: 'proxy',
    protocol: 'vless',
    settings: { vnext: [{ address: '127.0.0.1', port: 443, users: [{ id: '00000000-0000-0000-0000-000000000000', encryption: 'none' }] }] },
    streamSettings: { network: 'tcp', security: 'none' },
  }]);
}

module.exports = { SOLO_TAG, buildSoloOutbound, buildClientConfig, buildPlainConfig, buildChainedConfig, buildDummyConfig };
