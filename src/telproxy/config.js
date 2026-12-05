// Shared constants of the Telegram proxy (merged from SOLO Proxy).
'use strict';

// Port of the panel's HTTP server (src/server.js): the PORT variable (Railway provides one), else 8080 for local runs.
// The MTProto and SOCKS5 modes do not get a listener of their own on it: mux.js hands them the connections that are not
// HTTP. Railway forum reports (not the official docs) say a TCP Proxy ties PORT to its application port, so two
// listeners on one service could collide there.
const HTTP_PORT = Number(process.env.PORT) || 8080;

// Optional second port that accepts the same connections: the Railway TCP Proxy application port
// (RAILWAY_TCP_APPLICATION_PORT, set by Railway), or PROXY_PORT for other hosts. Null when it is unset or equals HTTP_PORT.
const extraPort = Number(process.env.RAILWAY_TCP_APPLICATION_PORT) || Number(process.env.PROXY_PORT) || null;
const TCP_EXTRA_PORT = extraPort && extraPort !== HTTP_PORT ? extraPort : null;

// Proxy modes. Exactly one is active at a time (chosen with radio buttons).
const MODES = ['web', 'mtproto', 'socks5'];
const MODE_LABELS = {
  web: 'Web proxy',
  mtproto: 'MTProto',
  socks5: 'SOCKS5',
};
const MODE_HINTS = {
  web: 'HTTPS + WebSocket on the public domain. No TCP Proxy needed.',
  mtproto: 'Raw TCP through the Railway TCP Proxy. Uses the secret.',
  socks5: 'Raw TCP through the Railway TCP Proxy. Uses username and password.',
};
const isTcpMode = (mode) => mode !== 'web';

// Public base path of the web proxy (WEB proxy protocol base-path variant).
const BASE_PATH = 'telproxy';
const PATH = {
  bridge: `/${BASE_PATH}/`,
  ws: `/${BASE_PATH}/api/v1/ws`,
};

const WS_SUBPROTOCOL = 'tproxy-v1.'; // prefix of the relay token in Sec-WebSocket-Protocol

// Telegram production DCs (https://core.telegram.org/mtproto/DC), used by the web and MTProto modes.
const DC_PORT = 443;
const TG_DC = {
  1: '149.154.175.53',
  2: '149.154.167.51',
  3: '149.154.175.100',
  4: '149.154.167.91',
  5: '91.108.56.130',
};

// Official Telegram address ranges (https://core.telegram.org/resources/cidr.txt).
// SOCKS5 proxy refuses every other destination.
const TELEGRAM_CIDRS = [
  '91.105.192.0/23',
  '91.108.4.0/22',
  '91.108.8.0/22',
  '91.108.12.0/22',
  '91.108.16.0/22',
  '91.108.20.0/22',
  '91.108.56.0/22',
  '149.154.160.0/20',
  '185.76.151.0/24',
  '2001:67c:4e8::/48',
  '2001:b28:f23c::/48',
  '2001:b28:f23d::/48',
  '2001:b28:f23f::/48',
  '2a0a:f280::/32',
];
const TELEGRAM_PORTS = [80, 443, 5222];

module.exports = {
  HTTP_PORT,
  TCP_EXTRA_PORT,
  MODES,
  MODE_LABELS,
  MODE_HINTS,
  isTcpMode,
  BASE_PATH,
  PATH,
  WS_SUBPROTOCOL,
  DC_PORT,
  TG_DC,
  TELEGRAM_CIDRS,
  TELEGRAM_PORTS,
};
