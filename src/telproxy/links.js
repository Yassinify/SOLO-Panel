// Builds what the admin page shows for the active mode: the Telegram link and
// the plain connection fields.
'use strict';

const { PROXY_PORT, BASE_PATH } = require('./config');
const { getSettings } = require('./settings');
const { linkSecret, webLinkSecret } = require('./tokens');

const onRailway = Boolean(process.env.RAILWAY_PROJECT_ID);

// Public address of the raw TCP listener, in this order: the Railway TCP Proxy variables,
// the manual PUBLIC_TCP_HOST / PUBLIC_TCP_PORT variables (for when Railway does not provide
// the first pair), otherwise this host and the local listener port (local development).
function tcpEndpoint(hostname) {
  const host = process.env.RAILWAY_TCP_PROXY_DOMAIN || process.env.PUBLIC_TCP_HOST;
  const port = process.env.RAILWAY_TCP_PROXY_PORT || process.env.PUBLIC_TCP_PORT;
  if (host && port) return { host, port, ready: true };
  return { host: hostname, port: String(PROXY_PORT), ready: !onRailway };
}

const query = (params) => new URLSearchParams(params).toString();

// hostname: the host the panel was opened on (the public HTTPS domain).
// Returns { mode, enabled, link, fields, tcpMissing }.
function describeActive(hostname) {
  const { mode, enabled, proxyUser, proxyPass } = getSettings();
  const tcp = tcpEndpoint(hostname);
  const base = { mode, enabled, link: null, fields: [], tcpMissing: mode !== 'web' && !tcp.ready };

  if (mode === 'web') {
    // The base path travels inside "server". A link needs the marked secret; typing by hand uses the plain one.
    const server = `${hostname.toLowerCase()}/${BASE_PATH}`;
    base.link = 'tg://webproxy?' + query({ server, secret: webLinkSecret() });
    base.fields = [{ label: 'Server', value: server }, { label: 'Secret', value: linkSecret() }];
  } else if (mode === 'mtproto') {
    base.link = 'tg://proxy?' + query({ server: tcp.host, port: tcp.port, secret: linkSecret() });
    base.fields = [
      { label: 'Server', value: tcp.host },
      { label: 'Port', value: tcp.port },
      { label: 'Secret', value: linkSecret() },
    ];
  } else if (mode === 'socks5') {
    base.link = 'tg://socks?' + query({ server: tcp.host, port: tcp.port, user: proxyUser, pass: proxyPass });
    base.fields = [
      { label: 'Server', value: tcp.host },
      { label: 'Port', value: tcp.port },
      { label: 'Username', value: proxyUser },
      { label: 'Password', value: proxyPass },
    ];
  }
  return base;
}

module.exports = { describeActive };
