// Backup section: panel settings (the `app_config` keys below).
//
// SECTION CONTRACT. Every module in src/backup/sections/ exports one object, and src/backup/registry.js lists
// them; the export and restore code only loops over that list.
//   id             key of the section in the "sections" object of the backup file
//   export()       reads the database and returns the data of the section as plain JSON values (synchronous)
//   validate(data) checks data read from a backup file, which is untrusted (edited by hand, or written by another
//                  panel version). It writes nothing. Returns { ok: true, data } with the cleaned data, the only
//                  thing restore() accepts, or { ok: false, error } with one stable code:
//                    invalid_section  the data has the wrong shape
//                    invalid_item     an entry is not an object, or lacks a field
//                    invalid_value    a value is not one this panel allows
//                    duplicate        something that must be unique appears twice
//   restore(data)  writes cleaned data to the database and replaces the current content of the section.
//                  Synchronous. It starts no transaction of its own: the restore engine runs every chosen section
//                  inside one SQLite transaction, so one failure undoes everything. It reloads nothing (cores,
//                  caches); the engine does that afterwards.
//
// This section: data is { items: [{ key, value }] }, one item per `app_config` key that is present. Only the keys
// listed in VALIDATORS are ever read or written, so a hand-edited file cannot reach the session secret, the schema
// version, the subscription id (section `endpoints`) or the Telegram keys (section `telegram`). A key this panel does
// not know is left out; a known key with a value that is not allowed fails the whole section. A key missing in
// the file keeps its current value. To back up a new setting, add its key and a check to VALIDATORS.
'use strict';

const { getConfigValue, setConfigValue } = require('../../db');
const { MODE_DIMENSIONS } = require('../../modes');
const { MAX_TEMPLATE_LENGTH } = require('../../outputSettings');

// Upper bound of items accepted from a file (the real count is about 30).
const MAX_ITEMS = 1000;
// Same bounds as the output selection (server.js and outputSettings.js).
const MAX_EXCLUDED_KEYS = 500;
const MAX_EXCLUDED_KEY_LENGTH = 200;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

// A stored on/off setting: '1' or '0'.
const isFlag = (value) => value === '0' || value === '1';

// A positive number written as stored by the settings code (no spaces, no empty text).
function isPositiveNumber(value) {
  const number = Number(value);
  return value !== '' && value === value.trim() && value.length <= 32 && Number.isFinite(number) && number > 0;
}
const isPositiveInteger = (value) => isPositiveNumber(value) && Number.isInteger(Number(value));

// '' means unlimited for the limit settings.
const emptyOr = (check) => (value) => value === '' || check(value);

// The name and text templates: 1 to MAX_TEMPLATE_LENGTH characters (an empty save stores the default instead).
const isTemplate = (value) => value.length > 0 && value.length <= MAX_TEMPLATE_LENGTH;

// The countdown start of the limits: an ISO date text.
const isDateText = (value) => value.length <= 40 && !Number.isNaN(Date.parse(value));

// The configs unticked in the output selection: a JSON array of non-empty strings.
function isExcludedList(value) {
  let list;
  try {
    list = JSON.parse(value);
  } catch (_) {
    return false;
  }
  return Array.isArray(list) && list.length <= MAX_EXCLUDED_KEYS &&
    list.every((key) => typeof key === 'string' && key.length > 0 && key.length <= MAX_EXCLUDED_KEY_LENGTH);
}

// Every key of this section, in file order, with the check its value must pass.
const VALIDATORS = new Map([
  ['limit_days', emptyOr(isPositiveInteger)],
  ['limit_usage_gb', emptyOr(isPositiveNumber)],
  ['limit_set_at', isDateText],
  ['speed_limit_up_kbs', emptyOr(isPositiveInteger)],
  ['speed_limit_down_kbs', emptyOr(isPositiveInteger)],
  ['config_name_template', isTemplate],
  ['subscription_name', isTemplate],
  ['info_template', isTemplate],
  ['simple_remarks', isFlag], // the old toggle, still read while no name template is saved
  ['show_info', isFlag],
  ['warn_usage', isFlag],
  ['warn_days', isFlag],
  ['output_excluded', isExcludedList],
  ['language', (value) => value === 'en' || value === 'fa'], // the languages of src/i18n/
]);
// One on/off flag per mode value (modes.js), for example mode_protocol_vless.
for (const [dimension, values] of Object.entries(MODE_DIMENSIONS)) {
  for (const value of values) VALIDATORS.set(`mode_${dimension}_${value}`, isFlag);
}

// Whether a mode flag is on once the file is applied: the value in the file, else the stored one (missing = on).
function modeEnabledAfterRestore(key, fileValues) {
  const value = fileValues.has(key) ? fileValues.get(key) : getConfigValue(key);
  return value === null ? true : value === '1';
}

const settingsSection = {
  id: 'settings',

  export() {
    const items = [];
    for (const key of VALIDATORS.keys()) {
      const value = getConfigValue(key);
      if (value !== null) items.push({ key, value });
    }
    return { items };
  },

  validate(data) {
    if (!isPlainObject(data) || !Array.isArray(data.items) || data.items.length > MAX_ITEMS) {
      return { ok: false, error: 'invalid_section' };
    }
    const items = [];
    const fileValues = new Map();
    for (const item of data.items) {
      if (!isPlainObject(item) || typeof item.key !== 'string' || typeof item.value !== 'string') {
        return { ok: false, error: 'invalid_item' };
      }
      const check = VALIDATORS.get(item.key);
      if (!check) continue; // not a key of this panel: left out
      if (fileValues.has(item.key)) return { ok: false, error: 'duplicate' };
      if (!check(item.value)) return { ok: false, error: 'invalid_value' };
      fileValues.set(item.key, item.value);
      items.push({ key: item.key, value: item.value });
    }
    // Like the dashboard, refuse a result that leaves a whole mode dimension switched off.
    for (const [dimension, values] of Object.entries(MODE_DIMENSIONS)) {
      if (!values.some((value) => modeEnabledAfterRestore(`mode_${dimension}_${value}`, fileValues))) {
        return { ok: false, error: 'invalid_value' };
      }
    }
    return { ok: true, data: { items } };
  },

  restore(data) {
    for (const { key, value } of data.items) setConfigValue(key, value);
  },
};

module.exports = settingsSection;
