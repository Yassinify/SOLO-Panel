// Applies the current Telegram proxy settings: switches the raw TCP modes (MTProto and SOCKS5) on or off and
// closes web relay sessions when the web mode is off. Exactly one protocol is active at a time.
// The TCP modes have no listener of their own: mux.js hands them the non-HTTP connections that reach the
// panel's port, using activeMode() and handleConnection() below.
'use strict';

const { HTTP_PORT, TCP_EXTRA_PORT, isTcpMode } = require('./config');
const { getSettings } = require('./settings');
const stats = require('./stats');
const relay = require('./web/relay');
const mtproto = require('./proxies/mtproto');
const socks5 = require('./proxies/socks5');

let tcpMode = null; // active raw TCP mode ('mtproto' or 'socks5'), or null
const sockets = new Set(); // open client sockets of the TCP modes

const activeMode = () => tcpMode;

// Called by mux.js for every connection of the active TCP mode; settings are read per connection so edits apply at once.
function handleConnection(mode, socket) {
  sockets.add(socket);
  socket.on('close', () => sockets.delete(socket));
  const settings = getSettings();
  // remoteAddress may be a Railway TCP Proxy address rather than the real client when Railway hides it.
  const meter = stats.open(mode, socket.remoteAddress);
  if (mode === 'mtproto') mtproto.handle(socket, Buffer.from(settings.secret, 'hex'), meter);
  else if (mode === 'socks5') socks5.handle(socket, settings, meter);
}

function dropTcpConnections() {
  for (const socket of sockets) socket.destroy();
  sockets.clear();
}

// Brings the running state in line with the settings. Safe to call at any time.
function apply() {
  const { mode, enabled } = getSettings();
  const wantedTcpMode = enabled && isTcpMode(mode) ? mode : null;
  if (tcpMode !== wantedTcpMode) {
    dropTcpConnections();
    tcpMode = wantedTcpMode;
    if (tcpMode) {
      const ports = TCP_EXTRA_PORT ? `${HTTP_PORT} and ${TCP_EXTRA_PORT}` : String(HTTP_PORT);
      console.log(`Telegram ${tcpMode} proxy accepts connections on port ${ports}`);
    } else {
      console.log('Telegram TCP proxy stopped');
    }
  }
  if (!(enabled && mode === 'web')) relay.closeAll();
}

function stop() {
  dropTcpConnections();
  tcpMode = null;
  relay.closeAll();
}

// Drops every live connection and re-applies the settings. Used when the secret or
// credentials change, so connections made with the old values do not linger.
function restart() {
  stop();
  apply();
}

module.exports = { apply, stop, restart, activeMode, handleConnection };
