// Backup restore engine. A backup file is untrusted input (edited by hand, damaged, or written by another panel
// version), so a restore runs in separate stages and a failure in any stage changes nothing:
//   1. readBackup()  parses the file text and checks the envelope (format.js)
//   2. validate      every chosen section is checked before anything is written
//   3. write         the chosen sections are written in one SQLite transaction
//   4. reload        cores and the Telegram proxy are brought in line with the restored data
// Sections are always handled in registry order (registry.js).
'use strict';

const { checkEnvelope } = require('./format');
const { BACKUP_SECTIONS, listSectionIds } = require('./registry');
const { db } = require('../db');
const inbounds = require('../inbounds');
const tgSettings = require('../telproxy/settings');
const tgStats = require('../telproxy/stats');
const tgRuntime = require('../telproxy/runtime');

// Longest backup text accepted, in characters. A real file is far smaller (even 500 Telegram clients with every
// section stays well under 1 MB); this only stops a huge upload from being parsed.
const MAX_BACKUP_CHARS = 2 * 1024 * 1024;

// Reads the text of a backup file and checks its envelope. Nothing is validated per section and nothing is written.
//
// Success: { ok: true, backup: { formatVersion, panelVersion, createdAt, sectionIds, ignoredSectionIds, sections } }
//   sectionIds and ignoredSectionIds are described in checkEnvelope() (format.js); `sections` is the raw, still
//   untrusted data of every section in the file.
// Failure: { ok: false, error } with a code of checkEnvelope() (invalid_backup, invalid_format_version,
//   unsupported_format_version, no_known_sections) or backup_too_large. Text that is not JSON is invalid_backup.
function readBackup(text) {
  if (typeof text !== 'string') return { ok: false, error: 'invalid_backup' };
  if (text.length > MAX_BACKUP_CHARS) return { ok: false, error: 'backup_too_large' };

  let value;
  try {
    // A file saved by some editors starts with a byte order mark, which JSON.parse refuses.
    value = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (_) {
    return { ok: false, error: 'invalid_backup' };
  }

  const checked = checkEnvelope(value, listSectionIds());
  if (!checked.ok) return checked;
  const { ok, ...info } = checked;
  return { ok: true, backup: { ...info, sections: value.sections } };
}

// Validates the chosen sections of a backup read by readBackup(). Nothing is written, and the first section that
// fails stops the check. chosenIds is a list of section ids, each present in the file and listed once; left out, it
// means every known section of the file. Any other list (empty, repeated, not a section of this file) is refused.
//
// Success: { ok: true, plan } where plan is [{ section, data }] in registry order, `data` being the cleaned data that
// section.validate() returned, the only thing section.restore() accepts.
// Failure: { ok: false, error, sectionId? }: invalid_sections for a bad choice, otherwise the code of the section's
// validate() (invalid_section, invalid_item, invalid_value, duplicate) with the id of that section.
function validateChosenSections(backup, chosenIds) {
  const ids = chosenIds === undefined ? backup.sectionIds : chosenIds;
  const choiceOk = Array.isArray(ids) && ids.length > 0 && new Set(ids).size === ids.length &&
    ids.every((id) => typeof id === 'string' && backup.sectionIds.includes(id));
  if (!choiceOk) return { ok: false, error: 'invalid_sections' };

  const plan = [];
  for (const section of BACKUP_SECTIONS) {
    if (!ids.includes(section.id)) continue;
    let result;
    try {
      result = section.validate(backup.sections[section.id]);
    } catch (err) {
      // validate() must not throw; if it does, the section is refused instead of the restore crashing.
      console.error(`[backup] validating section '${section.id}' failed:`, err.message);
      return { ok: false, error: 'invalid_section', sectionId: section.id };
    }
    if (!result.ok) return { ok: false, error: result.error, sectionId: section.id };
    plan.push({ section, data: result.data });
  }
  return { ok: true, plan };
}

// Puts the Telegram settings of `saved` back after a failed write. The Telegram section saves its settings through
// telproxy/settings.js, which keeps an in-memory copy that a rollback does not undo; writing the old values again
// restores that copy (and the database already holds them).
function putBackTelegramSettings(saved) {
  try {
    tgSettings.setSecret(saved.secret);
    tgSettings.setMode(saved.mode);
    tgSettings.setEnabled(saved.enabled);
    tgSettings.setCredentials(saved.proxyUser, saved.proxyPass);
  } catch (err) {
    console.error('[backup] could not put the Telegram settings back:', err.message);
  }
}

// Writes the plan of validateChosenSections() in one SQLite transaction: either every chosen section is restored or
// the database is left as it was. Synchronous. Reloads nothing; the caller does that after a success.
// Returns { ok: true } or { ok: false, error: 'restore_failed' } (a database error, logged).
function writeSections(plan) {
  const telegramChosen = plan.some(({ section }) => section.id === 'telegram');
  // A copy, because the setters change the object that getSettings() returns.
  const savedTelegram = telegramChosen ? { ...tgSettings.getSettings() } : null;
  try {
    db.transaction(() => {
      for (const { section, data } of plan) section.restore(data);
    })();
    return { ok: true };
  } catch (err) {
    console.error('[backup] restore failed, nothing was changed:', err.message);
    if (savedTelegram) putBackTelegramSettings(savedTelegram);
    return { ok: false, error: 'restore_failed' };
  }
}

// The sections that decide which endpoints the cores serve: the endpoint rows themselves, and the settings that
// hold the mode toggles and the limits. Cores are reloaded only when one of them was restored, so restoring, say,
// the decoy notes never interrupts live connections.
const CORE_SECTION_IDS = ['settings', 'endpoints'];

// Brings the running parts in line with the data just written. Call it after a successful writeSections().
//   endpoints  missing protocol and transport combinations are seeded again (a file may hold fewer rows)
//   telegram   the usage counters in memory are replaced and the proxy restarts, dropping live connections that
//              used the old secret or credentials
//   cores      reloaded after `endpoints` or `settings`; reloadCores() itself keeps them stopped while a limit is reached
// Returns true when the cores were reloaded or did not need it, false when the reload failed (the data is restored
// either way; the failure is logged, and the health monitor's recovery (recovery.js) retries an unhealthy core).
async function applyRestoredData(plan) {
  const chosen = new Set(plan.map(({ section }) => section.id));
  if (chosen.has('endpoints')) inbounds.ensureGeneratedInbounds();
  if (chosen.has('telegram')) {
    tgStats.reload();
    tgRuntime.restart();
  }
  if (!CORE_SECTION_IDS.some((id) => chosen.has(id))) return true;
  try {
    await inbounds.reloadCores();
    return true;
  } catch (err) {
    console.error('[backup] cores could not be reloaded after the restore:', err.message);
    return false;
  }
}

// The whole restore: read, validate, write, reload. `text` is the content of the backup file and `chosenIds` the
// section ids to restore (see validateChosenSections()). Never throws for bad input.
//
// Success: { ok: true, restoredSectionIds, ignoredSectionIds, coresReloaded }
//   ignoredSectionIds  ids in the file that this panel does not know; they were skipped
//   coresReloaded      false when the data was restored but the cores failed to reload
// Failure: { ok: false, error, sectionId? }: a code of readBackup() or validateChosenSections(), or restore_failed.
// On any failure nothing was changed.
async function restoreBackup(text, chosenIds) {
  const read = readBackup(text);
  if (!read.ok) return read;
  const validated = validateChosenSections(read.backup, chosenIds);
  if (!validated.ok) return validated;
  const written = writeSections(validated.plan);
  if (!written.ok) return written;
  const coresReloaded = await applyRestoredData(validated.plan);
  return {
    ok: true,
    restoredSectionIds: validated.plan.map(({ section }) => section.id),
    ignoredSectionIds: read.backup.ignoredSectionIds,
    coresReloaded,
  };
}

module.exports = { MAX_BACKUP_CHARS, readBackup, validateChosenSections, writeSections, restoreBackup };
