// Backup section: admin password (the single row of `admin_users`, see auth.js). Follows the section contract
// written at the top of settings.js.
//
// Data: { passwordHash }, the bcrypt hash of the admin password, never the password itself. It is a secret: with it
// an attacker can try passwords offline, so the backup file must be kept private. `passwordHash` is null only when
// the table has no row (the panel creates one at start, so this does not normally happen); restoring null changes
// nothing. Not stored: the row id and `created_at`. Restore updates the existing row, so the id and the session of
// the admin who restores stay valid; it destroys no session itself.
'use strict';

const { db } = require('../../db');

// A bcrypt hash as bcryptjs writes it: version, cost, then 53 characters of salt and hash (60 in all).
const BCRYPT_RE = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

const adminSection = {
  id: 'admin',

  export() {
    const row = db.prepare('SELECT password_hash FROM admin_users ORDER BY id LIMIT 1').get();
    return { passwordHash: row ? row.password_hash : null };
  },

  validate(data) {
    if (!isPlainObject(data) || (data.passwordHash !== null && typeof data.passwordHash !== 'string')) {
      return { ok: false, error: 'invalid_section' };
    }
    if (data.passwordHash !== null && !BCRYPT_RE.test(data.passwordHash)) {
      return { ok: false, error: 'invalid_value' };
    }
    return { ok: true, data: { passwordHash: data.passwordHash } };
  },

  restore(data) {
    if (data.passwordHash === null) return;
    const existing = db.prepare('SELECT id FROM admin_users ORDER BY id LIMIT 1').get();
    if (existing) {
      db.prepare('UPDATE admin_users SET password_hash = ? WHERE id = ?').run(data.passwordHash, existing.id);
    } else {
      db.prepare('INSERT INTO admin_users (password_hash) VALUES (?)').run(data.passwordHash);
    }
  },
};

module.exports = adminSection;
