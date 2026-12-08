// Backup section: Chain Configs (the `chain_configs` table). Follows the section contract written at the top of
// settings.js.
//
// Data: { items: [{ name, source, enabled }] }, in id order. `source` is the share link text; it is checked again
// with the same parser that accepts it on the dashboard (chain/parse.js). Not stored: the row id (a restore numbers
// the rows again from 1, in file order) and the two timestamps (set to the restore time). An empty list is valid and
// leaves the panel without Chain Configs. Restore replaces every row and reloads nothing.
'use strict';

const { db } = require('../../db');
const { parseShareLink } = require('../../chain/parse');

// Same bound as MAX_NAME_LENGTH in chain/store.js.
const MAX_NAME_LENGTH = 100;
// Only a bound against a huge file; the dashboard has no fixed limit.
const MAX_ITEMS = 200;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

// Whether the parser accepts the link. Any parser failure means the value is not allowed.
function isValidLink(source) {
  try {
    parseShareLink(source);
    return true;
  } catch (_) {
    return false;
  }
}

// One entry of the file as a clean item, or { error } with the contract code.
function cleanItem(item) {
  if (!isPlainObject(item)) return { error: 'invalid_item' };
  const { name, source, enabled } = item;
  if (typeof name !== 'string' || typeof source !== 'string' || typeof enabled !== 'boolean') {
    return { error: 'invalid_item' };
  }
  const cleanName = name.trim();
  if (!cleanName || cleanName.length > MAX_NAME_LENGTH || !isValidLink(source)) {
    return { error: 'invalid_value' };
  }
  // The store keeps the link trimmed.
  return { item: { name: cleanName, source: source.trim(), enabled } };
}

const chainConfigsSection = {
  id: 'chainConfigs',

  export() {
    const items = db
      .prepare('SELECT name, source, enabled FROM chain_configs ORDER BY id')
      .all()
      .map((row) => ({ name: row.name, source: row.source, enabled: row.enabled === 1 }));
    return { items };
  },

  validate(data) {
    if (!isPlainObject(data) || !Array.isArray(data.items) || data.items.length > MAX_ITEMS) {
      return { ok: false, error: 'invalid_section' };
    }
    const items = [];
    for (const entry of data.items) {
      const { item, error } = cleanItem(entry);
      if (error) return { ok: false, error };
      items.push(item);
    }
    return { ok: true, data: { items } };
  },

  restore(data) {
    db.prepare('DELETE FROM chain_configs').run();
    // Numbering starts again from 1.
    db.prepare("DELETE FROM sqlite_sequence WHERE name = 'chain_configs'").run();
    const insert = db.prepare('INSERT INTO chain_configs (name, source, enabled) VALUES (?, ?, ?)');
    for (const item of data.items) insert.run(item.name, item.source, item.enabled ? 1 : 0);
  },
};

module.exports = chainConfigsSection;
