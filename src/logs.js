// In-memory copy of the server log, shown on the Telegram Proxy page. console.log, console.warn and console.error
// print exactly as before (Railway's log is unchanged); each line is also kept, with a UTC timestamp and a source,
// in a buffer of the last MAX_LINES lines. Text written straight to process.stdout / process.stderr (the xray-core
// child process output, see xray/manager.js) is kept too. The buffer is lost on restart or redeploy.
'use strict';

const util = require('util');

const MAX_LINES = 500;
const SOURCES = ['telegram', 'xray', 'panel'];

// The source of a line comes from its prefix (see the log calls in src/telproxy and src/xray). A line that matches no
// prefix belongs to the panel itself.
const TELEGRAM_PREFIX = /^(\[socks5\]|\[proxy\]|\[stats\]|Telegram |\{"ev":)/;
const XRAY_PREFIX = /^(\[xray\]|xray-core |\[stats-poller\]|\[recovery\]|\[health-monitor\])/;

const lines = []; // { stamp, level, source, text }, oldest first
let started = false;
let insideConsole = false; // true while console.* is printing, so its stream write is not recorded twice

function sourceOf(text) {
  if (TELEGRAM_PREFIX.test(text)) return 'telegram';
  if (XRAY_PREFIX.test(text)) return 'xray';
  return 'panel';
}

// Keeps the lines of one message. A message of several lines (an error stack, a chunk of xray output) has its prefix
// only on the first line, so every line of it gets the source of the first one.
function record(level, message) {
  const parts = String(message).split('\n').map((part) => part.replace(/\r$/, '')).filter((part) => part.trim() !== '');
  if (!parts.length) return;
  const stamp = new Date().toISOString();
  const source = sourceOf(parts[0]);
  for (const text of parts) lines.push({ stamp, level, source, text });
  while (lines.length > MAX_LINES) lines.shift();
}

// Wraps the console methods and the two output streams once. Call it before the other modules are loaded, so the
// startup lines are kept too.
function capture() {
  if (started) return;
  started = true;
  for (const [method, level] of [['log', 'info'], ['warn', 'warn'], ['error', 'error']]) {
    const original = console[method].bind(console);
    console[method] = (...args) => {
      try {
        record(level, util.format(...args));
      } catch {
        // Keeping a log line must never break the real logging below.
      }
      insideConsole = true;
      try {
        original(...args);
      } finally {
        insideConsole = false;
      }
    };
  }
  for (const [stream, level] of [[process.stdout, 'info'], [process.stderr, 'error']]) {
    const originalWrite = stream.write.bind(stream);
    stream.write = (chunk, ...rest) => {
      if (!insideConsole) {
        try {
          record(level, Buffer.isBuffer(chunk) ? chunk.toString('utf8') : chunk);
        } catch {
          // Keeping a log line must never break the real output below.
        }
      }
      return originalWrite(chunk, ...rest);
    };
  }
}

// The kept lines as text, oldest first, one per line. `source` is one of SOURCES; anything else gives every line.
function getText(source) {
  const wanted = SOURCES.includes(source) ? lines.filter((line) => line.source === source) : lines;
  return wanted.map((line) => `${line.stamp} ${line.level} ${line.source} ${line.text}`).join('\n');
}

module.exports = { capture, getText, SOURCES };
