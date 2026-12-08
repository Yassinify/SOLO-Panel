// Admin-written text settings of the subscription output, kept in `app_config`: the config name template,
// the subscription name, the configuration information text with its on/off setting, the on/off
// settings of the volume and time warning entries, and the configs left out by the manual selection.
'use strict';

const { getConfigValue, setConfigValue } = require('./db');

// Placeholders are filled by remarkTemplates.js. The default reproduces the old full remark.
const DEFAULT_CONFIG_NAME_TEMPLATE = '{flag} {protocol} - {transport} - {alpn} - {fingerprint}';
// What the old "Simplified config names" toggle (`simple_remarks` = '1') produced, e.g. "NL VLESS - 01".
const SIMPLE_CONFIG_NAME_TEMPLATE = '{flag} {protocol} - {ProtocolNumber}';
const MAX_TEMPLATE_LENGTH = 200;
// The subscription name client apps show (the Profile-Title header). Placeholders: {version}, {flag}, {region}.
// The default reproduces the old fixed name, e.g. "Solo Panel - 1.4.11".
const DEFAULT_SUBSCRIPTION_NAME_TEMPLATE = 'Solo Panel - {version}';
// The configuration information entry: the text of the dummy entry at the top of the output. Placeholders: {days},
// {usage} (used / total), {usageUsed}, {usageLimit}, {usageLeft}, {version}, {flag}, {region}. The default
// reproduces the old fixed text.
const DEFAULT_INFO_TEMPLATE = '📅 {days} | 📊 {usage} | Version: {version}';

// The config name template. A panel that has not saved one yet follows the old toggle, so existing
// settings keep their output: toggle on gives the simple template, otherwise the default.
// The toggle is read straight from `app_config` (its own module is removed in a later step).
function getConfigNameTemplate() {
  const stored = getConfigValue('config_name_template');
  if (stored) return stored;
  return getConfigValue('simple_remarks') === '1' ? SIMPLE_CONFIG_NAME_TEMPLATE : DEFAULT_CONFIG_NAME_TEMPLATE;
}

// Saves the template, limited to MAX_TEMPLATE_LENGTH characters. An empty value restores the default.
function setConfigNameTemplate(value) {
  const template = String(value === undefined || value === null ? '' : value).trim().slice(0, MAX_TEMPLATE_LENGTH);
  setConfigValue('config_name_template', template || DEFAULT_CONFIG_NAME_TEMPLATE);
}

// The subscription name template; a panel that has not saved one gets the default.
function getSubscriptionNameTemplate() {
  return getConfigValue('subscription_name') || DEFAULT_SUBSCRIPTION_NAME_TEMPLATE;
}

// Saves the template, limited to MAX_TEMPLATE_LENGTH characters. An empty value restores the default.
function setSubscriptionNameTemplate(value) {
  const template = String(value === undefined || value === null ? '' : value).trim().slice(0, MAX_TEMPLATE_LENGTH);
  setConfigValue('subscription_name', template || DEFAULT_SUBSCRIPTION_NAME_TEMPLATE);
}

// The information entry text; a panel that has not saved one gets the default.
function getInfoTemplate() {
  return getConfigValue('info_template') || DEFAULT_INFO_TEMPLATE;
}

// Saves the template, limited to MAX_TEMPLATE_LENGTH characters. An empty value restores the default.
function setInfoTemplate(value) {
  const template = String(value === undefined || value === null ? '' : value).trim().slice(0, MAX_TEMPLATE_LENGTH);
  setConfigValue('info_template', template || DEFAULT_INFO_TEMPLATE);
}

// Whether the information entry is part of the output. On unless the admin turned it off.
function getShowInfo() {
  return getConfigValue('show_info') !== '0';
}

function setShowInfo(enabled) {
  setConfigValue('show_info', enabled ? '1' : '0');
}

// Whether the volume warning entry (usage almost used up) is part of the output. On unless the admin turned it off.
function getWarnUsage() {
  return getConfigValue('warn_usage') !== '0';
}

function setWarnUsage(enabled) {
  setConfigValue('warn_usage', enabled ? '1' : '0');
}

// Whether the time warning entry (few days left) is part of the output. On unless the admin turned it off.
function getWarnDays() {
  return getConfigValue('warn_days') !== '0';
}

function setWarnDays(enabled) {
  setConfigValue('warn_days', enabled ? '1' : '0');
}

// Configs the admin unticked in the manual selection popup. A key is `protocol|transport|alpn|fingerprint`.
// Only the excluded keys are stored (a JSON array in `output_excluded`), so a config that appears later is
// included by default.
const MAX_EXCLUDED_KEY_LENGTH = 200;

function getExcludedConfigKeys() {
  try {
    const parsed = JSON.parse(getConfigValue('output_excluded') || '[]');
    return Array.isArray(parsed) ? parsed.filter((key) => typeof key === 'string') : [];
  } catch (_) {
    return [];
  }
}

// Saves the excluded keys: strings only, no duplicates, no empty or overlong keys.
function setExcludedConfigKeys(keys) {
  const list = Array.isArray(keys) ? keys : [];
  const clean = list.filter((key) => typeof key === 'string' && key.length > 0 && key.length <= MAX_EXCLUDED_KEY_LENGTH);
  setConfigValue('output_excluded', JSON.stringify(Array.from(new Set(clean))));
}

module.exports = {
  DEFAULT_CONFIG_NAME_TEMPLATE,
  DEFAULT_SUBSCRIPTION_NAME_TEMPLATE,
  DEFAULT_INFO_TEMPLATE,
  MAX_TEMPLATE_LENGTH,
  getConfigNameTemplate,
  setConfigNameTemplate,
  getSubscriptionNameTemplate,
  setSubscriptionNameTemplate,
  getInfoTemplate,
  setInfoTemplate,
  getShowInfo,
  setShowInfo,
  getWarnUsage,
  setWarnUsage,
  getWarnDays,
  setWarnDays,
  getExcludedConfigKeys,
  setExcludedConfigKeys,
};
