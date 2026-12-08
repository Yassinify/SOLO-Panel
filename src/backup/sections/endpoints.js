// Backup section: endpoints (the `inbounds` rows) and the subscription token. Follows the section contract
// written at the top of settings.js.
//
// Data: { globalSubscriptionId, rows: [{ protocol, transport, path, clientUuid, trojanPassword, subscriptionId,
// upBytes, downBytes }] }, rows in id order. The file keeps the paths, the vless UUID, the trojan password and the
// traffic counters, so links and saved client configs keep working after a restore. Not stored: the row id (a restore
// numbers the rows again from 1, in file order), `core` (always xray) and `created_at` (set to the restore time).
// Restore replaces every row. It does not reload the cores and does not top up missing protocol and transport
// combinations; the restore engine does both afterwards (inbounds.js).
'use strict';

const { db, getConfigValue, setConfigValue } = require('../../db');
const { PROTOCOLS, TRANSPORTS } = require('../../utils');

// A panel seeds one row per protocol and transport (six today); this is only a bound against a huge file.
const MAX_ROWS = 100;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Characters that need no escaping inside a link: letters, digits and . _ ~ -
const PATH_RE = /^\/[A-Za-z0-9._~-]{1,100}$/;
const PASSWORD_RE = /^[A-Za-z0-9._~-]{1,128}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{8,64}$/;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

const isCounter = (value) => Number.isSafeInteger(value) && value >= 0;

// One row of the file as a clean row, or { error } with the contract code.
function cleanRow(row) {
  if (!isPlainObject(row)) return { error: 'invalid_item' };
  const { protocol, transport, path, clientUuid, trojanPassword, subscriptionId, upBytes, downBytes } = row;
  if (typeof protocol !== 'string' || typeof transport !== 'string' || typeof path !== 'string' ||
      typeof subscriptionId !== 'string' || typeof upBytes !== 'number' || typeof downBytes !== 'number') {
    return { error: 'invalid_item' };
  }
  if (!PROTOCOLS.includes(protocol) || !TRANSPORTS.includes(transport) || !PATH_RE.test(path) ||
      !TOKEN_RE.test(subscriptionId) || !isCounter(upBytes) || !isCounter(downBytes)) {
    return { error: 'invalid_value' };
  }
  // vless uses the UUID and trojan the password; the other one must be null.
  const credentialsOk = protocol === 'vless'
    ? typeof clientUuid === 'string' && UUID_RE.test(clientUuid) && trojanPassword === null
    : typeof trojanPassword === 'string' && PASSWORD_RE.test(trojanPassword) && clientUuid === null;
  if (!credentialsOk) return { error: 'invalid_value' };
  return { row: { protocol, transport, path, clientUuid, trojanPassword, subscriptionId, upBytes, downBytes } };
}

const endpointsSection = {
  id: 'endpoints',

  export() {
    const rows = db
      .prepare('SELECT protocol, transport, path, client_uuid, trojan_password, subscription_id, up_bytes, down_bytes FROM inbounds ORDER BY id')
      .all()
      .map((row) => ({
        protocol: row.protocol,
        transport: row.transport,
        path: row.path,
        clientUuid: row.client_uuid,
        trojanPassword: row.trojan_password,
        subscriptionId: row.subscription_id,
        upBytes: row.up_bytes,
        downBytes: row.down_bytes,
      }));
    return { globalSubscriptionId: getConfigValue('global_subscription_id'), rows };
  },

  validate(data) {
    if (!isPlainObject(data) || !Array.isArray(data.rows) || data.rows.length > MAX_ROWS) {
      return { ok: false, error: 'invalid_section' };
    }
    const globalId = data.globalSubscriptionId;
    if (globalId !== null && typeof globalId !== 'string') return { ok: false, error: 'invalid_section' };
    if (globalId !== null && !TOKEN_RE.test(globalId)) return { ok: false, error: 'invalid_value' };

    const rows = [];
    const combos = new Set();
    const paths = new Set();
    for (const item of data.rows) {
      const { row, error } = cleanRow(item);
      if (error) return { ok: false, error };
      const combo = `${row.protocol}:${row.transport}`;
      // Each endpoint is one protocol and transport pair with its own path.
      if (combos.has(combo) || paths.has(row.path)) return { ok: false, error: 'duplicate' };
      combos.add(combo);
      paths.add(row.path);
      rows.push(row);
    }
    return { ok: true, data: { globalSubscriptionId: globalId, rows } };
  },

  restore(data) {
    db.prepare('DELETE FROM inbounds').run();
    // Numbering starts again from 1 (a row's internal port follows its id, see cores/ports.js).
    db.prepare("DELETE FROM sqlite_sequence WHERE name = 'inbounds'").run();
    const insert = db.prepare(
      `INSERT INTO inbounds (protocol, transport, path, client_uuid, trojan_password, subscription_id, up_bytes, down_bytes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const row of data.rows) {
      insert.run(row.protocol, row.transport, row.path, row.clientUuid, row.trojanPassword, row.subscriptionId, row.upBytes, row.downBytes);
    }
    if (data.globalSubscriptionId !== null) setConfigValue('global_subscription_id', data.globalSubscriptionId);
  },
};

module.exports = endpointsSection;
