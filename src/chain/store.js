// Storage of Chain Configs (table `chain_configs`, see db.js). A Chain Config
// is a share link the connection passes through after SOLO. This module only
// reads and writes rows; the link itself is validated by parse.js.
'use strict';

const { db } = require('../db');
const { parseShareLink, ChainLinkError } = require('./parse');

const MAX_NAME_LENGTH = 100;

// Turn a database row into the object the rest of the app uses.
function toChainConfig(row) {
  return {
    id: row.id,
    name: row.name,
    source: row.source,
    enabled: row.enabled === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// All Chain Configs, oldest first.
function list() {
  return db.prepare('SELECT * FROM chain_configs ORDER BY id ASC').all().map(toChainConfig);
}

// Add a Chain Config. The link is validated by the parser first, so a bad link
// never reaches the database. An empty name falls back to the name stored in
// the link. Throws ChainLinkError (stable `code`, English `message`) on bad input.
function add({ name, source }) {
  const parsed = parseShareLink(source);
  const finalName = String(name || '').trim() || String(parsed.remark || '').trim();
  if (!finalName) throw new ChainLinkError('missing_name', 'Enter a name.');
  if (finalName.length > MAX_NAME_LENGTH) {
    throw new ChainLinkError('name_too_long', `The name is longer than ${MAX_NAME_LENGTH} characters.`);
  }
  const result = db
    .prepare('INSERT INTO chain_configs (name, source) VALUES (?, ?)')
    .run(finalName, String(source).trim());
  return toChainConfig(db.prepare('SELECT * FROM chain_configs WHERE id = ?').get(result.lastInsertRowid));
}

// Change the name and/or the link of a Chain Config. A field that is left out
// (undefined) keeps its current value. A new link is validated by the parser
// first. Returns the updated config, or null when the id does not exist.
// Throws ChainLinkError (stable `code`, English `message`) on bad input.
function edit(id, { name, source } = {}) {
  const current = db.prepare('SELECT * FROM chain_configs WHERE id = ?').get(id);
  if (!current) return null;

  let finalSource = current.source;
  if (source !== undefined) {
    parseShareLink(source);
    finalSource = String(source).trim();
  }

  let finalName = current.name;
  if (name !== undefined) {
    finalName = String(name).trim();
    if (!finalName) throw new ChainLinkError('missing_name', 'Enter a name.');
    if (finalName.length > MAX_NAME_LENGTH) {
      throw new ChainLinkError('name_too_long', `The name is longer than ${MAX_NAME_LENGTH} characters.`);
    }
  }

  db.prepare("UPDATE chain_configs SET name = ?, source = ?, updated_at = datetime('now') WHERE id = ?")
    .run(finalName, finalSource, id);
  return toChainConfig(db.prepare('SELECT * FROM chain_configs WHERE id = ?').get(id));
}

// Delete a Chain Config. Returns true when a row was deleted, false when the id does not exist.
function remove(id) {
  return db.prepare('DELETE FROM chain_configs WHERE id = ?').run(id).changes > 0;
}

// Turn a Chain Config on or off. Returns the updated config, or null when the id does not exist.
function setEnabled(id, enabled) {
  const result = db
    .prepare("UPDATE chain_configs SET enabled = ?, updated_at = datetime('now') WHERE id = ?")
    .run(enabled ? 1 : 0, id);
  if (result.changes === 0) return null;
  return toChainConfig(db.prepare('SELECT * FROM chain_configs WHERE id = ?').get(id));
}

module.exports = { list, add, edit, remove, setEnabled };
