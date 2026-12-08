// The content of the subscription output, as one ordered list: the panel info entry, the volume
// warning, the time warning, then the configs. The raw subscription feed (server.js) is built from
// this list. Later features (selection popup, config names, chained configs, JSON output) read the
// same list, so nothing else decides what the output holds.
'use strict';

const { version: APP_VERSION } = require('../package.json');
const inbounds = require('./inbounds');
const { orderInbounds } = require('./priority');
const { isRowEnabled, getEnabledAlpnValues, getEnabledFingerprints } = require('./modes');
const { getUsageSummary } = require('./subscriptionLimits');
const { getConfigNameTemplate, getInfoTemplate, getShowInfo, getWarnUsage, getWarnDays, getExcludedConfigKeys } = require('./outputSettings');
const { fillTemplate } = require('./remarkTemplates');
const { buildAllClientEntries, toUri, buildUsageInfoLink } = require('./xray/links');
const { formatBytes, formatGbOrMb, formatUsagePair, regionFlag, currentRegion } = require('./utils');
const { translate, savedLanguage } = require('./i18n');
const chainStore = require('./chain/store');
const { parseShareLink } = require('./chain/parse');

// Starts the name of every chained config.
const CHAIN_SYMBOL = '⛓️‍💥';

// What the output is built from: the rows that are currently served, in priority order (rows whose
// mode is turned off are left out), the enabled ALPN and fingerprint values, and the config name template.
function getOutputSelection() {
  const enabledRows = inbounds.listInbounds().filter((row) => isRowEnabled(row));
  return {
    rows: orderInbounds(enabledRows),
    alpnValues: getEnabledAlpnValues(),
    fingerprints: getEnabledFingerprints(),
    nameTemplate: getConfigNameTemplate(),
  };
}

// Stable identity of one config in the manual selection: `protocol|transport|alpn|fingerprint`. It does not
// depend on the remark, so changing the name template keeps the admin's selection.
function configKey(entry) {
  return `${entry.protocol}|${entry.transport}|${entry.alpn}|${entry.fingerprint}`;
}

// Every config the current modes produce, with whether the manual selection keeps it (for the selection popup).
// The running numbers in the remarks count the whole list, so an unticked config leaves a gap instead of
// renumbering the others.
function listSelectableConfigs(externalHost) {
  const { rows, alpnValues, fingerprints, nameTemplate } = getOutputSelection();
  const excluded = new Set(getExcludedConfigKeys());
  return buildAllClientEntries(rows, externalHost, alpnValues, fingerprints, nameTemplate).map((entry) => {
    const key = configKey(entry);
    return { key, remark: entry.remark, protocol: entry.protocol, transport: entry.transport, included: !excluded.has(key) };
  });
}

// A non-functional entry (see buildUsageInfoLink in xray/links.js) that only carries text.
function textItem(kind, text) {
  return { kind, remark: text, uri: buildUsageInfoLink(text) };
}

// The text of the volume warning entry, or null while the entry does not exist (no usage limit, or more than 10% of it
// left). The admin's warning setting is not looked at here: it only decides whether an existing entry is served.
function volumeWarningText(usageSummary, lang) {
  if (usageSummary.unlimitedUsage || usageSummary.usagePercentLeft > 0.1) return null;
  return translate(lang, 'output.warnUsage', { amount: formatGbOrMb(usageSummary.usageLeftBytes) });
}

// The text of the time warning entry, or null while the entry does not exist (no end date, or 5 days or more left).
function timeWarningText(usageSummary, lang) {
  if (usageSummary.unlimitedDays || usageSummary.daysLeft >= 5) return null;
  const key = usageSummary.daysLeft === 1 ? 'output.warnDaysOne' : 'output.warnDaysMany';
  return translate(lang, key, { count: usageSummary.daysLeft });
}

// Days left, usage and version, so a client app's server list shows them directly. The text comes from the
// admin's information template (outputSettings.js); the placeholder values keep the old wording, e.g. "5 Days"
// and "1.20 GB / 80 GB".
function infoItem(usageSummary) {
  const days = usageSummary.unlimitedDays ? 'Unlimited' : `${usageSummary.daysLeft} Days`;
  const usage = usageSummary.unlimitedUsage
    ? `${formatBytes(usageSummary.usageUsedBytes)} / Unlimited`
    : formatUsagePair(usageSummary.usageUsedBytes, usageSummary.usageTotalGB);
  const usageLimit = usageSummary.unlimitedUsage ? 'Unlimited' : `${usageSummary.usageTotalGB} GB`;
  const usageLeft = usageSummary.unlimitedUsage ? 'Unlimited' : formatGbOrMb(usageSummary.usageLeftBytes);
  return textItem('info', fillTemplate(getInfoTemplate(), {
    days,
    usage,
    usageused: formatBytes(usageSummary.usageUsedBytes),
    usagelimit: usageLimit,
    usageleft: usageLeft,
    version: APP_VERSION,
    flag: regionFlag(),
    region: currentRegion().name,
  }));
}

// The panel entries of the output as they exist right now, with their real text and whether the admin's setting keeps
// them (for the selection popup): the information entry always, a warning only while its condition is met. Built from
// the same helpers as buildSubscriptionOutput(), so the popup and the output cannot disagree. `key` names the entry
// (`info`, `volumeWarning`, `timeWarning`).
function listSelectablePanelEntries() {
  const usageSummary = getUsageSummary(inbounds.getTotalTrafficBytes());
  const lang = savedLanguage();
  const entries = [{ key: 'info', remark: infoItem(usageSummary).remark, included: getShowInfo() }];
  const volumeText = volumeWarningText(usageSummary, lang);
  if (volumeText !== null) entries.push({ key: 'volumeWarning', remark: volumeText, included: getWarnUsage() });
  const timeText = timeWarningText(usageSummary, lang);
  if (timeText !== null) entries.push({ key: 'timeWarning', remark: timeText, included: getWarnDays() });
  return entries;
}

// One chained item per ticked config for each enabled Chain Config. A chained item has no share link: the
// JSON output (chain/xrayJson.js) builds its config from `entry` (the SOLO side) and `chain.outbound` (the
// user's own server, parsed from the Chain Config link). A Chain Config whose link no longer parses is skipped.
function buildChainedItems(entries) {
  const items = [];
  const enabledConfigs = chainStore.list().filter((config) => config.enabled);
  // With two or more enabled Chain Configs each name gets the Chain Config name, so the copies can be told apart.
  const addChainName = enabledConfigs.length >= 2;
  for (const chainConfig of enabledConfigs) {
    let outbound;
    try {
      outbound = parseShareLink(chainConfig.source).outbound;
    } catch {
      continue;
    }
    for (const entry of entries) {
      items.push({
        kind: 'chainedConfig',
        remark: `${CHAIN_SYMBOL} ${entry.remark}${addChainName ? ` - ${chainConfig.name}` : ''}`,
        entry,
        chain: { id: chainConfig.id, name: chainConfig.name, outbound },
      });
    }
  }
  return items;
}

// The ordered output for a request to `externalHost`. Each item is { kind, remark, uri }, where kind
// is 'info', 'volumeWarning', 'timeWarning' or 'config'; a 'config' item also holds its `entry`
// (the structured link from xray/links.js). The info entry is left out when the admin turned it off. The
// warnings only appear once the limit is close (10% or less of the usage left, or fewer than 5 days left)
// and only while the admin left the matching warning setting on. The warning texts follow the language the
// admin last chose in the panel; their digits stay Latin. Configs the admin unticked in the manual selection
// (outputSettings.js) are left out. With `includeChained`, items of kind 'chainedConfig' (see buildChainedItems)
// follow the plain configs; they have no `uri`, so only the JSON output may ask for them.
function buildSubscriptionOutput(externalHost, { includeChained = false } = {}) {
  const { rows, alpnValues, fingerprints, nameTemplate } = getOutputSelection();
  const excluded = new Set(getExcludedConfigKeys());
  const entries = buildAllClientEntries(rows, externalHost, alpnValues, fingerprints, nameTemplate)
    .filter((entry) => !excluded.has(configKey(entry)));
  const usageSummary = getUsageSummary(inbounds.getTotalTrafficBytes());

  const lang = savedLanguage();
  const items = getShowInfo() ? [infoItem(usageSummary)] : [];
  const volumeText = volumeWarningText(usageSummary, lang);
  if (getWarnUsage() && volumeText !== null) items.push(textItem('volumeWarning', volumeText));
  const timeText = timeWarningText(usageSummary, lang);
  if (getWarnDays() && timeText !== null) items.push(textItem('timeWarning', timeText));
  for (const entry of entries) {
    items.push({ kind: 'config', remark: entry.remark, uri: toUri(entry), entry });
  }
  if (includeChained) items.push(...buildChainedItems(entries));
  return items;
}

module.exports = { getOutputSelection, buildSubscriptionOutput, configKey, listSelectableConfigs, listSelectablePanelEntries };
