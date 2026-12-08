// Backup file format of SOLO Panel. A backup is one JSON file. The envelope (this file) is the same for every
// section; what a section stores inside it is defined by that section (src/backup/sections/) and listed in
// src/backup/registry.js. Nothing here knows which sections exist, so a new section never changes this file.
//
//   {
//     "app": "solo-panel-backup",
//     "formatVersion": 1,          layout of the file, see FORMAT_VERSION
//     "panelVersion": "1.4.12",    informational: the panel that wrote the file
//     "createdAt": 1764000000000,  epoch ms
//     "createdAtIso": "2025-11-24T16:00:00.000Z",
//     "sections": { "<sectionId>": <data of that section>, ... }
//   }
//
// Only the sections that were asked for are written, so a file can hold any subset.
// Never stored in any section: login sessions and the session secret.
'use strict';

const { version: APP_VERSION } = require('../../package.json');

// Identifies the file as a SOLO Panel backup.
const FORMAT_NAME = 'solo-panel-backup';

// Layout version of the file. Raise it only when the envelope or a section changes in a way an older panel could
// not read. A file with a higher version than this is refused when it is checked; a file with a lower version
// stays readable, so every section reader must keep accepting older layouts.
const FORMAT_VERSION = 1;

// The envelope of the file being created now. `sections` maps a section id to the data that section exported.
// createdAt is the moment this function runs.
function buildEnvelope(sections) {
  const now = Date.now();
  return {
    app: FORMAT_NAME,
    formatVersion: FORMAT_VERSION,
    panelVersion: APP_VERSION,
    createdAt: now,
    createdAtIso: new Date(now).toISOString(),
    sections,
  };
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

// Checks the envelope of a parsed backup file before anything is read from it. knownSectionIds is the list of
// section ids this panel can restore (the registry passes it in, so this file does not depend on the registry).
//
// Success: { ok: true, formatVersion, panelVersion, createdAt, sectionIds, ignoredSectionIds }
//   sectionIds         the known sections that are present in the file, in the order of knownSectionIds
//   ignoredSectionIds  ids in the file that this panel does not know (for example from a newer panel); they are
//                      never read, and the restore page can tell the admin they were skipped
// Failure: { ok: false, error } with one of these codes (the restore page turns each into a text):
//   invalid_backup              not a JSON object, wrong "app", or no "sections" object
//   invalid_format_version      formatVersion is not a whole number of at least 1
//   unsupported_format_version  the file comes from a newer panel than this one can read
//   no_known_sections           the file holds no section this panel can restore
// panelVersion and createdAt are informational: a missing or odd value reads as null and never fails the check.
function checkEnvelope(value, knownSectionIds) {
  if (!isPlainObject(value) || value.app !== FORMAT_NAME || !isPlainObject(value.sections)) {
    return { ok: false, error: 'invalid_backup' };
  }
  const version = value.formatVersion;
  if (!Number.isInteger(version) || version < 1) {
    return { ok: false, error: 'invalid_format_version' };
  }
  if (version > FORMAT_VERSION) {
    return { ok: false, error: 'unsupported_format_version' };
  }
  const present = (id) => value.sections[id] !== undefined && value.sections[id] !== null;
  const sectionIds = knownSectionIds.filter(present);
  if (sectionIds.length === 0) {
    return { ok: false, error: 'no_known_sections' };
  }
  const ignoredSectionIds = Object.keys(value.sections).filter((id) => !knownSectionIds.includes(id));
  return {
    ok: true,
    formatVersion: version,
    panelVersion: typeof value.panelVersion === 'string' ? value.panelVersion : null,
    createdAt: Number.isFinite(value.createdAt) ? value.createdAt : null,
    sectionIds,
    ignoredSectionIds,
  };
}

module.exports = { FORMAT_NAME, FORMAT_VERSION, buildEnvelope, checkEnvelope };
