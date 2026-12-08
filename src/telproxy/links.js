// Builds what the admin page shows for the active mode: the Telegram link and
// the plain connection fields.
'use strict';

const { HTTP_PORT, BASE_PATH } = require('./config');
const { getSettings } = require('./settings');
const { linkSecret, webLinkSecret } = require('./tokens');

const onRailway = Boolean(process.env.RAILWAY_PROJECT_ID);

// Public address of the TCP modes, in this order: the Railway TCP Proxy variables,
// the manual PUBLIC_TCP_HOST / PUBLIC_TCP_PORT variables (for when Railway does not provide
// the first pair), otherwise this host and the panel's own port (local development).
// `missing` names the Railway variables that were not set, so the admin page can say exactly what the app did not receive.
function tcpEndpoint(hostname) {
  const host = process.env.RAILWAY_TCP_PROXY_DOMAIN || process.env.PUBLIC_TCP_HOST;
  const port = process.env.RAILWAY_TCP_PROXY_PORT || process.env.PUBLIC_TCP_PORT;
  if (host && port) return { host, port, ready: true, missing: [] };
  const missing = [];
  if (!host) missing.push('RAILWAY_TCP_PROXY_DOMAIN');
  if (!port) missing.push('RAILWAY_TCP_PROXY_PORT');
  return { host: hostname, port: String(HTTP_PORT), ready: !onRailway, missing };
}

const query = (params) => new URLSearchParams(params).toString();

// hostname: the host the panel was opened on (the public HTTPS domain).
// Returns { mode, enabled, link, fields, tcpMissing, tcpMissingVars }. Each field has a `labelKey`
// (a translation key, see i18n/) and a `value`.
function describeActive(hostname) {
  const { mode, enabled, proxyUser, proxyPass } = getSettings();
  const tcp = tcpEndpoint(hostname);
  const tcpMissing = mode !== 'web' && !tcp.ready;
  const base = { mode, enabled, link: null, fields: [], tcpMissing, tcpMissingVars: tcpMissing ? tcp.missing : [] };

  if (mode === 'web') {
    // The base path travels inside "server". A link needs the marked secret; typing by hand uses the plain one.
    const server = `${hostname.toLowerCase()}/${BASE_PATH}`;
    base.link = 'tg://webproxy?' + query({ server, secret: webLinkSecret() });
    base.fields = [{ labelKey: 'telproxy.field.server', value: server }, { labelKey: 'telproxy.field.secret', value: linkSecret() }];
  } else if (mode === 'mtproto') {
    base.link = 'tg://proxy?' + query({ server: tcp.host, port: tcp.port, secret: linkSecret() });
    base.fields = [
      { labelKey: 'telproxy.field.server', value: tcp.host },
      { labelKey: 'telproxy.field.port', value: tcp.port },
      { labelKey: 'telproxy.field.secret', value: linkSecret() },
    ];
  } else if (mode === 'socks5') {
    base.link = 'tg://socks?' + query({ server: tcp.host, port: tcp.port, user: proxyUser, pass: proxyPass });
    base.fields = [
      { labelKey: 'telproxy.field.server', value: tcp.host },
      { labelKey: 'telproxy.field.port', value: tcp.port },
      { labelKey: 'telproxy.field.username', value: proxyUser },
      { labelKey: 'telproxy.field.password', value: proxyPass },
    ];
  }
  return base;
}

module.exports = { describeActive };
