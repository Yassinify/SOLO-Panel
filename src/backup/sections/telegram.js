// Backup section: Telegram proxy (the `tg_*` settings and the two usage tables). Follows the section contract
// written at the top of settings.js.
//
// Data: {
//   settings: { secret, mode, enabled, proxyUser, proxyPass },
//   usage: {
//     modes:   [{ mode, upBytes, downBytes, connections }],
//     clients: [{ ip, upBytes, downBytes, connections, lastSeen, country }]
//   }
// }
// The secret and the SOCKS5 credentials are kept, so Telegram links and clients keep working after a restore.
// Settings are read and written through telproxy/settings.js, which keeps its in-memory copy in step with the
// database. The usage tables are written directly (restore replaces both); stats.js keeps its own counters in
// memory and writes them back at its next flush, so the restore engine must make stats.js load the restored rows
// and apply the settings with tgRuntime.restart() (Open 24.4). Export flushes the counters first, so the file holds
// the current numbers and not only those of the last 30 s flush.
'use strict';

const net = require('net');
const { db } = require('../../db');
const { MODES } = require('../../telproxy/config');
const tgSettings = require('../../telproxy/settings');
const tgStats = require('../../telproxy/stats');

// Same bound as MAX_CLIENTS in telproxy/stats.js.
const MAX_CLIENTS = 500;
// Longest text form of an IP address (IPv6 with an embedded IPv4 part).
const MAX_IP_LENGTH = 45;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

const isCounter = (value) => Number.isSafeInteger(value) && value >= 0;

// The settings part of the file as clean settings, or { error } with the contract code.
function cleanSettings(settings) {
  if (!isPlainObject(settings)) return { error: 'invalid_section' };
  const { secret, mode, enabled, proxyUser, proxyPass } = settings;
  if (typeof secret !== 'string' || typeof mode !== 'string' || typeof enabled !== 'boolean' ||
      typeof proxyUser !== 'string' || typeof proxyPass !== 'string') {
    return { error: 'invalid_item' };
  }
  if (!tgSettings.SECRET_RE.test(secret) || !MODES.includes(mode) ||
      !tgSettings.CREDENTIAL_RE.test(proxyUser) || !tgSettings.CREDENTIAL_RE.test(proxyPass)) {
    return { error: 'invalid_value' };
  }
  return { settings: { secret, mode, enabled, proxyUser, proxyPass } };
}

// One per-mode counter row, or { error }.
function cleanModeRow(row) {
  if (!isPlainObject(row)) return { error: 'invalid_item' };
  const { mode, upBytes, downBytes, connections } = row;
  if (typeof mode !== 'string' || typeof upBytes !== 'number' || typeof downBytes !== 'number' ||
      typeof connections !== 'number') {
    return { error: 'invalid_item' };
  }
  if (!MODES.includes(mode) || !isCounter(upBytes) || !isCounter(downBytes) || !isCounter(connections)) {
    return { error: 'invalid_value' };
  }
  return { row: { mode, upBytes, downBytes, connections } };
}

// One per-client counter row, or { error }. The country is null or an upper-case two-letter code (geo.js).
function cleanClientRow(row) {
  if (!isPlainObject(row)) return { error: 'invalid_item' };
  const { ip, upBytes, downBytes, connections, lastSeen, country } = row;
  if (typeof ip !== 'string' || typeof upBytes !== 'number' || typeof downBytes !== 'number' ||
      typeof connections !== 'number' || typeof lastSeen !== 'number' ||
      (country !== null && typeof country !== 'string')) {
    return { error: 'invalid_item' };
  }
  if (ip.length > MAX_IP_LENGTH || net.isIP(ip) === 0 || !isCounter(upBytes) || !isCounter(downBytes) ||
      !isCounter(connections) || !isCounter(lastSeen) || (country !== null && !/^[A-Z]{2}$/.test(country))) {
    return { error: 'invalid_value' };
  }
  return { row: { ip, upBytes, downBytes, connections, lastSeen, country } };
}

// Cleans a list of rows with `cleanRow`; `keyOf` names what must be unique. Returns { rows } or { error }.
function cleanRows(list, cleanRow, keyOf, maxRows) {
  if (!Array.isArray(list) || list.length > maxRows) return { error: 'invalid_section' };
  const rows = [];
  const seen = new Set();
  for (const entry of list) {
    const { row, error } = cleanRow(entry);
    if (error) return { error };
    const key = keyOf(row);
    if (seen.has(key)) return { error: 'duplicate' };
    seen.add(key);
    rows.push(row);
  }
  return { rows };
}

const telegramSection = {
  id: 'telegram',

  export() {
    tgStats.flush();
    const { secret, mode, enabled, proxyUser, proxyPass } = tgSettings.getSettings();
    const modes = db
      .prepare('SELECT mode, up_bytes, down_bytes, connections FROM tg_usage ORDER BY mode')
      .all()
      .map((row) => ({ mode: row.mode, upBytes: row.up_bytes, downBytes: row.down_bytes, connections: row.connections }));
    const clients = db
      .prepare('SELECT ip, up_bytes, down_bytes, connections, last_seen, country FROM tg_usage_ip ORDER BY ip')
      .all()
      .map((row) => ({
        ip: row.ip,
        upBytes: row.up_bytes,
        downBytes: row.down_bytes,
        connections: row.connections,
        lastSeen: row.last_seen,
        country: row.country || null,
      }));
    return { settings: { secret, mode, enabled, proxyUser, proxyPass }, usage: { modes, clients } };
  },

  validate(data) {
    if (!isPlainObject(data) || !isPlainObject(data.usage)) return { ok: false, error: 'invalid_section' };

    const cleanedSettings = cleanSettings(data.settings);
    if (cleanedSettings.error) return { ok: false, error: cleanedSettings.error };

    const cleanedModes = cleanRows(data.usage.modes, cleanModeRow, (row) => row.mode, MODES.length);
    if (cleanedModes.error) return { ok: false, error: cleanedModes.error };

    const cleanedClients = cleanRows(data.usage.clients, cleanClientRow, (row) => row.ip, MAX_CLIENTS);
    if (cleanedClients.error) return { ok: false, error: cleanedClients.error };

    return {
      ok: true,
      data: {
        settings: cleanedSettings.settings,
        usage: { modes: cleanedModes.rows, clients: cleanedClients.rows },
      },
    };
  },

  restore(data) {
    const { secret, mode, enabled, proxyUser, proxyPass } = data.settings;
    tgSettings.setSecret(secret);
    tgSettings.setMode(mode);
    tgSettings.setEnabled(enabled);
    tgSettings.setCredentials(proxyUser, proxyPass);

    db.prepare('DELETE FROM tg_usage').run();
    const insertMode = db.prepare('INSERT INTO tg_usage (mode, up_bytes, down_bytes, connections) VALUES (?, ?, ?, ?)');
    for (const row of data.usage.modes) insertMode.run(row.mode, row.upBytes, row.downBytes, row.connections);

    db.prepare('DELETE FROM tg_usage_ip').run();
    const insertClient = db.prepare(
      'INSERT INTO tg_usage_ip (ip, up_bytes, down_bytes, connections, last_seen, country) VALUES (?, ?, ?, ?, ?, ?)'
    );
    for (const row of data.usage.clients) {
      insertClient.run(row.ip, row.upBytes, row.downBytes, row.connections, row.lastSeen, row.country);
    }
  },
};

module.exports = telegramSection;
