// Parses a share link (vless, vmess, trojan or shadowsocks) into an Xray
// outbound object, so a Chain Config can send traffic through the user's own
// server after SOLO. Pure functions only: no DB access, no I/O.
// Bad input throws ChainLinkError: `code` is stable (callers translate it),
// `message` is English. Messages never contain the link's secrets.
'use strict';

const MAX_LINK_LENGTH = 8192;
const SUPPORTED_SCHEMES = ['vless', 'vmess', 'trojan', 'ss'];
const SUPPORTED_NETWORKS = ['tcp', 'ws', 'grpc', 'httpupgrade', 'xhttp', 'http'];
const XHTTP_MODES = ['auto', 'packet-up', 'stream-up', 'stream-one'];
const VMESS_SECURITIES = ['auto', 'aes-128-gcm', 'chacha20-poly1305', 'none', 'zero'];

class ChainLinkError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ChainLinkError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new ChainLinkError(code, message);
}

function safeDecode(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

// Standard and URL-safe base64, padding optional. Returns null if the text is not base64.
function decodeBase64(text) {
  const cleaned = String(text || '').trim();
  if (!cleaned || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(cleaned)) return null;
  return Buffer.from(cleaned, 'base64').toString('utf8');
}

// Drops undefined, null and empty-string values so the JSON stays minimal.
function compact(object) {
  const result = {};
  for (const [key, value] of Object.entries(object)) {
    if (value !== undefined && value !== null && value !== '') result[key] = value;
  }
  return result;
}

function text(value) {
  return value === undefined || value === null ? '' : String(value);
}

function splitList(value) {
  const items = text(value).split(',').map((item) => item.trim()).filter(Boolean);
  return items.length ? items : undefined;
}

function isTruthy(value) {
  return ['1', 'true'].includes(text(value).toLowerCase());
}

function parsePort(value) {
  const digits = text(value).trim();
  if (!/^\d{1,5}$/.test(digits) || Number(digits) < 1 || Number(digits) > 65535) {
    fail('invalid_port', 'The server port is missing or not between 1 and 65535.');
  }
  return Number(digits);
}

// Strips IPv6 brackets and rejects empty or malformed hosts.
function cleanHost(rawHost) {
  const host = text(rawHost).trim().replace(/^\[(.*)\]$/, '$1');
  if (!host || /[\s/@?#]/.test(host)) {
    fail('invalid_host', 'The server address is missing or invalid.');
  }
  return host;
}

function splitHostPort(value) {
  const match = /^(\[[^\]]+\]|[^:\s]+):(\d+)$/.exec(value);
  if (!match) fail('invalid_format', 'Expected host:port after the "@".');
  return { host: cleanHost(match[1]), port: parsePort(match[2]) };
}

// Parses a vless, vmess or trojan style URL. Query values are decoded once.
function parseUrl(link) {
  let url;
  try {
    url = new URL(link);
  } catch {
    fail('invalid_format', 'The link is not a valid URL.');
  }
  if (!url.port) fail('invalid_port', 'The server port is missing or not between 1 and 65535.');
  return {
    address: cleanHost(url.hostname),
    port: parsePort(url.port),
    // A password may legally contain ":", which the URL parser would split off.
    secret: safeDecode(url.username + (url.password ? ':' + url.password : '')),
    remark: safeDecode(url.hash.slice(1)),
    params: Object.fromEntries(url.searchParams),
  };
}

function parseNetwork(rawType) {
  const aliases = { raw: 'tcp', splithttp: 'xhttp', h2: 'http' };
  const type = text(rawType).toLowerCase() || 'tcp';
  const network = aliases[type] || type;
  if (!SUPPORTED_NETWORKS.includes(network)) {
    fail('unsupported_transport', `Transport "${type}" is not supported. Use tcp, ws, grpc, httpupgrade, xhttp or h2.`);
  }
  return network;
}

function parseExtra(value) {
  let extra;
  try {
    extra = JSON.parse(value);
  } catch {
    fail('invalid_option', 'The xhttp "extra" option is not valid JSON.');
  }
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) {
    fail('invalid_option', 'The xhttp "extra" option must be a JSON object.');
  }
  return extra;
}

// `p` holds the link's options by their share-link names (type, security, sni, path, ...).
// `defaultSecurity` applies when the link gives none (trojan is TLS by default).
function buildStreamSettings(p, defaultSecurity) {
  const network = parseNetwork(p.type);
  const security = (text(p.security) || defaultSecurity).toLowerCase();
  const stream = { network, security };

  if (network === 'tcp') {
    if (text(p.headerType) && p.headerType !== 'none') {
      fail('unsupported_option', 'TCP header obfuscation is not supported.');
    }
  } else if (network === 'ws') {
    stream.wsSettings = { path: text(p.path) || '/' };
    if (text(p.host)) stream.wsSettings.headers = { Host: p.host };
  } else if (network === 'httpupgrade') {
    stream.httpupgradeSettings = compact({ path: text(p.path) || '/', host: p.host });
  } else if (network === 'xhttp') {
    const mode = text(p.mode) || 'auto';
    if (!XHTTP_MODES.includes(mode)) {
      fail('invalid_option', `The xhttp mode "${mode}" is not supported.`);
    }
    stream.xhttpSettings = compact({
      path: text(p.path) || '/',
      host: p.host,
      mode,
      extra: text(p.extra) ? parseExtra(p.extra) : undefined,
    });
  } else if (network === 'grpc') {
    stream.grpcSettings = compact({
      serviceName: text(p.serviceName),
      multiMode: text(p.mode) === 'multi' ? true : undefined,
      authority: p.authority,
    });
  } else if (network === 'http') {
    stream.httpSettings = compact({ host: splitList(p.host), path: text(p.path) || '/' });
  }

  if (security === 'tls') {
    stream.tlsSettings = compact({
      serverName: text(p.sni) || text(p.peer),
      alpn: splitList(p.alpn),
      fingerprint: p.fp,
      allowInsecure: isTruthy(p.allowInsecure) || isTruthy(p.insecure) ? true : undefined,
    });
  } else if (security === 'reality') {
    if (!text(p.pbk)) fail('invalid_option', 'The REALITY link has no public key (pbk).');
    stream.realitySettings = compact({
      serverName: p.sni,
      fingerprint: text(p.fp) || 'chrome',
      publicKey: p.pbk,
      shortId: p.sid,
      spiderX: p.spx,
    });
  } else if (security !== 'none') {
    fail('unsupported_security', `Security "${security}" is not supported. Use none, tls or reality.`);
  }

  return stream;
}

function parseVless(link) {
  const { address, port, secret, remark, params } = parseUrl(link);
  if (!secret) fail('missing_secret', 'The VLESS link has no user ID.');
  const user = compact({ id: secret, encryption: text(params.encryption) || 'none', flow: params.flow });
  return {
    protocol: 'vless',
    remark,
    address,
    port,
    outbound: {
      protocol: 'vless',
      settings: { vnext: [{ address, port, users: [user] }] },
      streamSettings: buildStreamSettings(params, 'none'),
    },
  };
}

function vmessOutbound({ address, port, id, alterId, security, remark, params }) {
  if (!id) fail('missing_secret', 'The VMess link has no user ID.');
  if (!VMESS_SECURITIES.includes(security)) {
    fail('invalid_option', `The VMess encryption "${security}" is not supported.`);
  }
  return {
    protocol: 'vmess',
    remark,
    address,
    port,
    outbound: {
      protocol: 'vmess',
      settings: { vnext: [{ address, port, users: [{ id, alterId, security }] }] },
      streamSettings: buildStreamSettings(params, 'none'),
    },
  };
}

// The common vmess:// form: base64 of a JSON object (v, ps, add, port, id, aid, scy, net, ...).
function parseVmessJson(json) {
  let data;
  try {
    data = JSON.parse(json);
  } catch {
    fail('invalid_format', 'The VMess link does not contain valid JSON.');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    fail('invalid_format', 'The VMess link does not contain a JSON object.');
  }
  const network = text(data.net).toLowerCase() || 'tcp';
  const params = {
    type: network,
    security: text(data.tls) === 'tls' ? 'tls' : 'none',
    sni: data.sni,
    alpn: data.alpn,
    fp: data.fp,
    host: data.host,
    path: data.path,
    allowInsecure: data.allowInsecure,
    // In this form "type" is the TCP header type or the gRPC mode, and gRPC keeps its service name in "path".
    headerType: network === 'tcp' ? data.type : undefined,
    mode: network === 'grpc' ? data.type : undefined,
    serviceName: network === 'grpc' ? data.path : undefined,
  };
  return vmessOutbound({
    address: cleanHost(data.add),
    port: parsePort(data.port),
    id: text(data.id),
    alterId: Number(data.aid) || 0,
    security: text(data.scy) || 'auto',
    remark: text(data.ps),
    params,
  });
}

// The URL form vmess://uuid@host:port?type=ws&... (same options as vless).
function parseVmessUrl(link) {
  const { address, port, secret, remark, params } = parseUrl(link);
  return vmessOutbound({
    address,
    port,
    id: secret,
    alterId: 0,
    security: text(params.encryption) || 'auto',
    remark,
    params,
  });
}

function parseVmess(link) {
  const body = link.slice('vmess://'.length).split('#')[0];
  if (body.includes('@')) return parseVmessUrl(link);
  const decoded = decodeBase64(body);
  if (decoded === null || !decoded.trim().startsWith('{')) {
    fail('invalid_format', 'The VMess link is neither base64 JSON nor a VMess URL.');
  }
  return parseVmessJson(decoded.trim());
}

function parseTrojan(link) {
  const { address, port, secret, remark, params } = parseUrl(link);
  if (!secret) fail('missing_secret', 'The Trojan link has no password.');
  return {
    protocol: 'trojan',
    remark,
    address,
    port,
    outbound: {
      protocol: 'trojan',
      settings: { servers: [{ address, port, password: secret }] },
      streamSettings: buildStreamSettings(params, 'tls'),
    },
  };
}

// ss:// in both forms: SIP002 (ss://base64(method:password)@host:port) and the legacy
// ss://base64(method:password@host:port). SIP003 plugins are not supported by Xray.
function parseShadowsocks(link) {
  let body = link.slice('ss://'.length);
  let remark = '';

  const hashIndex = body.indexOf('#');
  if (hashIndex !== -1) {
    remark = safeDecode(body.slice(hashIndex + 1));
    body = body.slice(0, hashIndex);
  }
  const queryIndex = body.indexOf('?');
  if (queryIndex !== -1) {
    if (new URLSearchParams(body.slice(queryIndex + 1)).has('plugin')) {
      fail('unsupported_option', 'Shadowsocks plugins are not supported.');
    }
    body = body.slice(0, queryIndex);
  }
  body = body.replace(/\/+$/, '');

  let userInfo;
  let hostPort;
  const atIndex = body.lastIndexOf('@');
  if (atIndex !== -1) {
    userInfo = safeDecode(body.slice(0, atIndex));
    hostPort = body.slice(atIndex + 1);
    // Plain "method:password" is allowed; otherwise the user info is base64.
    if (!userInfo.includes(':')) userInfo = decodeBase64(userInfo);
  } else {
    const decoded = decodeBase64(body);
    const legacyAt = decoded === null ? -1 : decoded.lastIndexOf('@');
    if (legacyAt === -1) fail('invalid_format', 'The Shadowsocks link is not valid base64 or a SIP002 URL.');
    userInfo = decoded.slice(0, legacyAt);
    hostPort = decoded.slice(legacyAt + 1);
  }

  if (!userInfo || !userInfo.includes(':')) {
    fail('invalid_format', 'The Shadowsocks link has no "method:password" part.');
  }
  const colonIndex = userInfo.indexOf(':');
  const method = userInfo.slice(0, colonIndex);
  const password = userInfo.slice(colonIndex + 1);
  if (!/^[A-Za-z0-9-]+$/.test(method)) fail('invalid_option', 'The Shadowsocks encryption method is invalid.');
  if (!password) fail('missing_secret', 'The Shadowsocks link has no password.');

  const { host, port } = splitHostPort(hostPort);
  return {
    protocol: 'shadowsocks',
    remark,
    address: host,
    port,
    outbound: {
      protocol: 'shadowsocks',
      settings: { servers: [{ address: host, port, method, password }] },
      streamSettings: { network: 'tcp', security: 'none' },
    },
  };
}

// Turns one share link into { protocol, remark, address, port, outbound }.
// `remark` is the name stored in the link (may be empty). `outbound` has no `tag`:
// the caller sets it. Every outbound has a `streamSettings`, so callers can add
// `sockopt` to it. Throws ChainLinkError on bad or unsupported input.
function parseShareLink(input) {
  if (typeof input !== 'string' || !input.trim()) fail('empty', 'Paste a share link.');
  const link = input.trim();
  if (link.length > MAX_LINK_LENGTH) fail('too_long', `The link is longer than ${MAX_LINK_LENGTH} characters.`);
  if (/[\r\n]/.test(link)) fail('invalid_format', 'Paste one link only.');

  const match = /^([a-z][a-z0-9+.-]*):\/\//i.exec(link);
  if (!match) fail('unsupported_scheme', 'The link must start with vless://, vmess://, trojan:// or ss://.');
  const scheme = match[1].toLowerCase();

  if (scheme === 'vless') return parseVless(link);
  if (scheme === 'vmess') return parseVmess(link);
  if (scheme === 'trojan') return parseTrojan(link);
  if (scheme === 'ss') return parseShadowsocks(link);
  return fail('unsupported_scheme', `"${scheme}://" links are not supported. Use vless, vmess, trojan or ss.`);
}

module.exports = { parseShareLink, ChainLinkError, SUPPORTED_SCHEMES };
