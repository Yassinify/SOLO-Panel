// Backup section: decoy notes (the `decoy_notes` table, see decoy.js). Follows the section contract written at the
// top of settings.js.
//
// Data: { items: [{ body, createdAt }] }, oldest first. `createdAt` is the stored time text (UTC, as SQLite writes
// it). Not stored: the row id (a restore numbers the rows again from 1, in file order). An empty list is valid.
// Restore replaces every row and reloads nothing (the notes API reads the table on each request).
'use strict';

const { db } = require('../../db');

// Same bounds as the notes API in decoy.js (MAX_NOTE_LENGTH and MAX_NOTES).
const MAX_BODY_LENGTH = 200;
const MAX_NOTES = 50;

// SQLite datetime('now') form: YYYY-MM-DD HH:MM:SS
const CREATED_AT_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

// One entry of the file as a clean item, or { error } with the contract code.
function cleanItem(item) {
  if (!isPlainObject(item)) return { error: 'invalid_item' };
  const { body, createdAt } = item;
  if (typeof body !== 'string' || typeof createdAt !== 'string') return { error: 'invalid_item' };
  const cleanBody = body.trim();
  if (!cleanBody || cleanBody.length > MAX_BODY_LENGTH || !CREATED_AT_RE.test(createdAt)) {
    return { error: 'invalid_value' };
  }
  return { item: { body: cleanBody, createdAt } };
}

const decoyNotesSection = {
  id: 'decoyNotes',

  export() {
    const items = db
      .prepare('SELECT body, created_at FROM decoy_notes ORDER BY id ASC')
      .all()
      .map((row) => ({ body: row.body, createdAt: row.created_at }));
    return { items };
  },

  validate(data) {
    if (!isPlainObject(data) || !Array.isArray(data.items) || data.items.length > MAX_NOTES) {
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
    db.prepare('DELETE FROM decoy_notes').run();
    // Numbering starts again from 1.
    db.prepare("DELETE FROM sqlite_sequence WHERE name = 'decoy_notes'").run();
    const insert = db.prepare('INSERT INTO decoy_notes (body, created_at) VALUES (?, ?)');
    for (const item of data.items) insert.run(item.body, item.createdAt);
  },
};

module.exports = decoyNotesSection;
