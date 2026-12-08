// Backup section registry: the one list of backup sections. The export and restore code only loops over this
// list, so nothing else knows which sections exist. To add a section, write a module in sections/ and add it
// here; to remove one, delete it from here. The format of the file (format.js) never changes for it.
//
// A section module exports { id, export, validate, restore }; the contract (what each function returns and which
// error codes validate uses) is written at the top of sections/settings.js. The order matters: it is the order in
// which sections are listed, validated and restored.
'use strict';

const settingsSection = require('./sections/settings');
const endpointsSection = require('./sections/endpoints');
const chainConfigsSection = require('./sections/chainConfigs');
const telegramSection = require('./sections/telegram');
const decoyNotesSection = require('./sections/decoyNotes');
const adminSection = require('./sections/admin');

const BACKUP_SECTIONS = [
  settingsSection,
  endpointsSection,
  chainConfigsSection,
  telegramSection,
  decoyNotesSection,
  adminSection,
];

// The ids of all sections, in registry order. checkEnvelope() in format.js takes this as its known ids.
function listSectionIds() {
  return BACKUP_SECTIONS.map((section) => section.id);
}

// The section with this id, or null when this panel does not know it.
function getSection(id) {
  return BACKUP_SECTIONS.find((section) => section.id === id) || null;
}

module.exports = { BACKUP_SECTIONS, listSectionIds, getSection };
