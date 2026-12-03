// Usage tables of the Telegram proxy, kept in the panel's database.
'use strict';

const { db } = require('../db');

// Usage counters, one row per proxy mode (see stats.js).
db.exec(`
  CREATE TABLE IF NOT EXISTS tg_usage (
    mode TEXT PRIMARY KEY,
    up_bytes INTEGER NOT NULL DEFAULT 0,
    down_bytes INTEGER NOT NULL DEFAULT 0,
    connections INTEGER NOT NULL DEFAULT 0
  );
`);

// Usage counters per client IP address (see stats.js). last_seen is a Unix time in milliseconds.
db.exec(`
  CREATE TABLE IF NOT EXISTS tg_usage_ip (
    ip TEXT PRIMARY KEY,
    up_bytes INTEGER NOT NULL DEFAULT 0,
    down_bytes INTEGER NOT NULL DEFAULT 0,
    connections INTEGER NOT NULL DEFAULT 0,
    last_seen INTEGER NOT NULL DEFAULT 0,
    country TEXT
  );
`);

module.exports = { db };
