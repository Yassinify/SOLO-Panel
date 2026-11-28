// Subscription output formats beyond the default base64 URI list, so one
// subscription URL can serve every client app. The client is identified by
// the User-Agent it sends when it fetches the URL.
'use strict';

const { mihomoRouting, singboxRouting } = require('./presetRules');

// Clash-family apps (Clash Verge, Mihomo Party, FlClash, Stash, Clash Meta
// for Android, ClashX, ...) name themselves in the User-Agent.
function isClashClient(userAgent) {
  return /clash|mihomo|stash/i.test(userAgent || '');
}

// sing-box apps (SFA, SFI, SFM, SFT, sing-box CLI) include "sing-box" in
// their User-Agent.
function isSingboxClient(userAgent) {
  return /sing-box/i.test(userAgent || '');
}

// Fallback order when a client's own core has no enabled rows: Xray first,
// then sing-box, then Mihomo.
const CORE_CHAIN = ['xray', 'singbox', 'mihomo'];

// The core whose rows each output format serves. The base64 URI list is
// for Xray-family apps (v2rayNG, v2rayN, Hiddify, ...) and is also the
// default for an unrecognized client.
const FORMAT_CORE = { base64: 'xray', singbox: 'singbox', clash: 'mihomo' };

// Picks the one core a client is served, so a client never sees the rows of
// every core mixed together. `rows` are the enabled inbound rows. Uses the
// format's own core when it has rows, else the first core in CORE_CHAIN that
// does.
function coreForFormat(format, rows) {
  const available = new Set(rows.map((row) => row.core));
  const preferred = FORMAT_CORE[format] || CORE_CHAIN[0];
  if (available.has(preferred)) return preferred;
  return CORE_CHAIN.find((core) => available.has(core)) || preferred;
}

// Our fingerprint names match Mihomo's except Xray's "randomized".
function clashFingerprint(fingerprint) {
  return fingerprint === 'randomized' ? 'random' : fingerprint;
}

// Converts one link entry (see xray/links.js) into a Mihomo proxy
// object. Returns null for a combo Mihomo cannot connect with (xhttp is
// VLESS-only and h2-only there, per the Mihomo transport docs).
// Field names follow wiki.metacubex.one: `servername` for VLESS, `sni` for
// Trojan.
function clashProxyFromEntry(entry) {
  const proxy = {
    name: entry.remark,
    type: entry.protocol,
    server: entry.host,
    port: entry.port,
    udp: true,
    tls: true,
    'client-fingerprint': clashFingerprint(entry.fingerprint),
    alpn: [entry.alpn],
    'skip-cert-verify': false,
  };

  if (entry.protocol === 'vless') {
    proxy.uuid = entry.secret;
    proxy.encryption = '';
    proxy.servername = entry.host;
  } else {
    proxy.password = entry.secret;
    proxy.sni = entry.host;
  }

  if (entry.transport === 'ws' || entry.transport === 'httpupgrade') {
    // Mihomo has no separate httpupgrade network: it is a ws option.
    proxy.network = 'ws';
    proxy['ws-opts'] = { path: entry.path, headers: { Host: entry.host } };
    if (entry.transport === 'httpupgrade') proxy['ws-opts']['v2ray-http-upgrade'] = true;
  } else if (entry.transport === 'xhttp' && entry.protocol === 'vless' && entry.alpn === 'h2') {
    proxy.network = 'xhttp';
    proxy['xhttp-opts'] = { path: entry.path, host: entry.host, mode: 'auto' };
  } else {
    return null;
  }
  return proxy;
}

// Minimal YAML writer for plain objects, arrays and scalars. Strings are
// emitted as JSON strings, which are valid YAML double-quoted scalars.
function yamlScalar(value) {
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

function toYamlLines(object, indent) {
  const pad = ' '.repeat(indent);
  const lines = [];
  for (const [key, value] of Object.entries(object)) {
    if (Array.isArray(value)) {
      lines.push(`${pad}${key}:`);
      for (const item of value) {
        if (item !== null && typeof item === 'object') {
          const itemLines = toYamlLines(item, indent + 4);
          itemLines[0] = `${pad}  - ${itemLines[0].slice(indent + 4)}`;
          lines.push(...itemLines);
        } else {
          lines.push(`${pad}  - ${yamlScalar(item)}`);
        }
      }
    } else if (value !== null && typeof value === 'object') {
      lines.push(`${pad}${key}:`, ...toYamlLines(value, indent + 2));
    } else {
      lines.push(`${pad}${key}: ${yamlScalar(value)}`);
    }
  }
  return lines;
}

// Full Mihomo/Clash profile for the given link entries: every proxy, a
// url-test "Auto" group, a manual selector, the enabled preset rules (see
// presetRules.js) and one catch-all rule.
function buildClashSubscription(entries, profileName, presets = []) {
  const usedNames = new Set();
  const proxies = [];
  for (const entry of entries) {
    const proxy = clashProxyFromEntry(entry);
    if (!proxy) continue;
    // Clash requires unique proxy names.
    while (usedNames.has(proxy.name)) proxy.name += '_';
    usedNames.add(proxy.name);
    proxies.push(proxy);
  }

  const names = proxies.length > 0 ? proxies.map((p) => p.name) : ['DIRECT'];
  const routing = mihomoRouting(presets, profileName);
  const config = {
    proxies,
    'proxy-groups': [
      { name: profileName, type: 'select', proxies: ['Auto', ...names] },
      { name: 'Auto', type: 'url-test', url: 'https://www.gstatic.com/generate_204', interval: 300, proxies: names },
    ],
    'rule-providers': routing.providers,
    rules: [...routing.rules, `MATCH,${profileName}`],
  };
  if (proxies.length === 0) delete config.proxies;
  if (Object.keys(routing.providers).length === 0) delete config['rule-providers'];
  return `${toYamlLines(config, 0).join('\n')}\n`;
}

// Transports the official sing-box client supports (no XHTTP).
const SINGBOX_TRANSPORTS = ['ws', 'httpupgrade'];

// Converts one link entry (see xray/links.js) into a sing-box outbound
// object. Returns null for a combo sing-box cannot connect with.
// Our fingerprint names are all valid sing-box uTLS names.
function singboxOutboundFromEntry(entry) {
  if (!SINGBOX_TRANSPORTS.includes(entry.transport)) return null;

  const outbound = {
    type: entry.protocol,
    tag: entry.remark,
    server: entry.host,
    server_port: entry.port,
  };
  if (entry.protocol === 'vless') outbound.uuid = entry.secret;
  else outbound.password = entry.secret;

  outbound.tls = {
    enabled: true,
    server_name: entry.host,
    alpn: [entry.alpn],
    utls: { enabled: true, fingerprint: entry.fingerprint },
  };

  if (entry.transport === 'ws') {
    outbound.transport = { type: 'ws', path: entry.path, headers: { Host: entry.host } };
  } else {
    outbound.transport = { type: 'httpupgrade', host: entry.host, path: entry.path };
  }
  return outbound;
}

// Full sing-box client profile for the given link entries: a tun inbound,
// a local DNS server, the sniff and hijack-dns route rules, every outbound,
// a urltest "Auto" group, a manual selector, the enabled preset rules (see
// presetRules.js), and route.final pointing at the selector. The
// tun/DNS/route parts follow the official client example
// (sing-box.sagernet.org/manual/proxy/client/) and need sing-box 1.12.0+
// (DNS server format, default_domain_resolver). auto_detect_interface is
// left out: the docs say it is not supported on Android.
function buildSingboxSubscription(entries, profileName, presets = []) {
  const usedTags = new Set(['Auto', profileName, 'direct']);
  const outbounds = [];
  for (const entry of entries) {
    const outbound = singboxOutboundFromEntry(entry);
    if (!outbound) continue;
    // sing-box requires unique outbound tags.
    while (usedTags.has(outbound.tag)) outbound.tag += '_';
    usedTags.add(outbound.tag);
    outbounds.push(outbound);
  }

  const tags = outbounds.map((o) => o.tag);
  const groups = tags.length > 0
    ? [
      { type: 'selector', tag: profileName, outbounds: ['Auto', ...tags], default: 'Auto' },
      { type: 'urltest', tag: 'Auto', outbounds: tags, url: 'https://www.gstatic.com/generate_204', interval: '5m' },
    ]
    : [{ type: 'selector', tag: profileName, outbounds: ['direct'], default: 'direct' }];

  // Preset rules go after sniff (QUIC detection needs it) and hijack-dns.
  const routing = singboxRouting(presets);
  const route = {
    rules: [{ action: 'sniff' }, { protocol: 'dns', action: 'hijack-dns' }, ...routing.rules],
    final: profileName,
    default_domain_resolver: 'local',
  };
  if (routing.ruleSets.length > 0) route.rule_set = routing.ruleSets;

  const config = {
    log: { level: 'warn' },
    dns: { servers: [{ type: 'local', tag: 'local' }] },
    inbounds: [
      { type: 'tun', tag: 'tun-in', address: ['172.19.0.1/30'], auto_route: true, strict_route: true },
    ],
    outbounds: [...groups, ...outbounds, { type: 'direct', tag: 'direct' }],
    route,
  };
  // Cache the downloaded rule-sets between starts (as in Chocolate4U's example).
  if (routing.ruleSets.length > 0) config.experimental = { cache_file: { enabled: true } };
  return `${JSON.stringify(config, null, 2)}\n`;
}

module.exports = { isClashClient, buildClashSubscription, isSingboxClient, buildSingboxSubscription, coreForFormat };
