// Lets the Telegram TCP modes (MTProto, SOCKS5) share the panel's HTTP port. Railway forum reports (not the official
// docs) say a TCP Proxy ties PORT to its application port, so the panel and a second raw TCP listener might never both own it.
//
// While no TCP mode is active every connection goes straight to the HTTP server, exactly as without this
// module. While one is active, the first bytes of each new connection decide: an HTTP request line goes to
// the HTTP server, anything else goes to the TCP mode. This works because every client of these protocols
// speaks first. An MTProto header is random, but Telegram reserves the first words HEAD, POST, "GET " and
// OPTI (see obfs2.js); a clash with the other HTTP starts below has odds of about 6 in 4 billion.
'use strict';

const net = require('net');

// First four bytes of an HTTP/1.x request line ("PRI " starts the HTTP/2 prior-knowledge preface).
const HTTP_STARTS = new Set(['GET ', 'POST', 'HEAD', 'PUT ', 'DELE', 'OPTI', 'PATC', 'CONN', 'TRAC', 'PRI ']);
const PEEK_BYTES = 4;
// A connection that sends nothing this long goes to the HTTP server, which has its own idle timeouts.
const PEEK_TIMEOUT_MS = 5 * 1000;

const isHttpStart = (head) => HTTP_STARTS.has(head.toString('latin1', 0, PEEK_BYTES));

// True while the bytes seen so far could still be the beginning of an HTTP request line. A SOCKS5 greeting is only
// three bytes long and the client then waits for the reply, so a non-HTTP start must be recognised without a 4th byte.
const couldBeHttp = (head) => {
  const text = head.toString('latin1');
  for (const start of HTTP_STARTS) if (start.startsWith(text)) return true;
  return false;
};

// Decides where one new connection goes.
//   tcp.activeMode()           - the active raw TCP mode, or null
//   tcp.handle(mode, socket)   - takes over a connection for that mode
//   toHttp(socket)             - hands a connection to the HTTP server
// The bytes read while peeking are pushed back, so the receiver sees the whole stream.
function route(socket, tcp, toHttp) {
  const mode = tcp.activeMode();
  if (!mode) return toHttp(socket);

  let head = Buffer.alloc(0);
  const ignoreError = () => {}; // the receiver adds its own error handling; until then an error must not crash the process
  const onClose = () => clearTimeout(timer);
  // The HTTP server accepts half-open connections, so a client that leaves during the peek must be closed here.
  const onEnd = () => {
    clearTimeout(timer);
    socket.destroy();
  };

  const finish = (toTcp) => {
    clearTimeout(timer);
    socket.removeListener('data', onData);
    socket.removeListener('error', ignoreError);
    socket.removeListener('close', onClose);
    socket.removeListener('end', onEnd);
    if (socket.destroyed) return;
    socket.pause();
    if (head.length) socket.unshift(head);
    if (toTcp) {
      // The HTTP server allows half-open sockets; a raw TCP mode needs the socket closed when the client closes.
      socket.allowHalfOpen = false;
      tcp.handle(mode, socket);
    } else {
      toHttp(socket);
    }
    // The receiver has attached its 'data' handlers by now, so reading can start.
    process.nextTick(() => {
      if (!socket.destroyed) socket.resume();
    });
  };

  function onData(chunk) {
    head = Buffer.concat([head, chunk]);
    if (head.length >= PEEK_BYTES) finish(!isHttpStart(head));
    else if (!couldBeHttp(head)) finish(true);
  }

  const timer = setTimeout(() => finish(false), PEEK_TIMEOUT_MS);
  socket.on('data', onData);
  socket.on('error', ignoreError);
  socket.on('close', onClose);
  socket.on('end', onEnd);
}

// Routes every connection the HTTP server accepts through route(). Call once, before the server listens.
// Returns toHttp(socket), which hands a connection to the server's own HTTP handling.
function attach(httpServer, tcp) {
  const httpListeners = httpServer.listeners('connection');
  httpServer.removeAllListeners('connection');
  const toHttp = (socket) => {
    for (const listener of httpListeners) listener.call(httpServer, socket);
  };
  httpServer.on('connection', (socket) => route(socket, tcp, toHttp));
  return toHttp;
}

// Starts a second listener on another port that feeds the same routing (the Railway TCP Proxy application
// port, when it differs from PORT). A failure is logged and does not stop the panel.
function listenExtra(port, host, tcp, toHttp) {
  const listener = net.createServer((socket) => route(socket, tcp, toHttp));
  listener.on('error', (err) => console.error(`Telegram TCP proxy: extra port ${port} failed:`, err.message));
  listener.listen(port, host, () => console.log(`Telegram TCP proxy also listening on port ${port}`));
  return listener;
}

module.exports = { attach, listenExtra, route, isHttpStart };
