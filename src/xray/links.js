// Builds every client-facing share link for one `inbounds` DB row.
// TLS is terminated by Railway's edge, not xray-core, so every link
// uses security=tls on the public port 443 -- ALPN/fingerprint are
// client-side hints only, they don't need to match xray-core config.
// One inbound row fans out into one link per (ALPN x fingerprint) combo.
//
// Each link is first built as a plain "entry" object (the structured
// link model below); serializers such as toUri() turn an entry into a
// client format.
'use strict';

const { ALPN_VARIANTS, FINGERPRINTS, regionFlag, currentRegion } = require('../utils');
const { labelForMode } = require('../modes');
const { fillTemplate, padNumber } = require('../remarkTemplates');
const { DEFAULT_CONFIG_NAME_TEMPLATE } = require('../outputSettings');
const { version: APP_VERSION } = require('../../package.json');

// Railway gives every service one HTTPS domain on the standard port.
const EXTERNAL_PORT = 443;

// Display name per core, used in remarks and labels. Unknown cores
// show their raw name.
const CORE_LABELS = { xray: 'Xray' };

function coreLabel(core) {
  return CORE_LABELS[core] || core;
}

// Grouping label for one DB row (used on the dashboard, which lists
// rows, not individual link variants).
function labelForInbound(inbound) {
  return `${coreLabel(inbound.core)} / ${inbound.protocol.toUpperCase()} / ${inbound.transport.toUpperCase()}`;
}

// Per-link remark from the admin's name template (see outputSettings.js and remarkTemplates.js), e.g.
// "🇺🇸 VLESS - WS - http/1.1 - Chrome". `numbers` holds the running numbers { number, protocolnumber } when the
// caller knows the whole list; without them {Number} and {ProtocolNumber} stay as typed. Port is never
// included -- every link uses the fixed EXTERNAL_PORT (443). A missing or empty template means the default.
function remarkFor(inbound, alpn, fingerprint, nameTemplate, numbers) {
  const template = typeof nameTemplate === 'string' && nameTemplate ? nameTemplate : DEFAULT_CONFIG_NAME_TEMPLATE;
  return fillTemplate(template, {
    flag: regionFlag(),
    region: currentRegion().name,
    protocol: inbound.protocol.toUpperCase(),
    transport: inbound.transport.toUpperCase(),
    alpn,
    fingerprint: labelForMode('fingerprint', fingerprint),
    version: APP_VERSION,
    ...numbers,
  });
}

// Query params shared by vless/trojan, built from a link entry.
function buildTransportParams(entry) {
  // VLESS URIs require an explicit `encryption` field (always 'none'
  // -- xray-core's transport-layer TLS handles encryption). Trojan
  // URIs don't use this field.
  const paramsObj = entry.protocol === 'vless' ? { encryption: 'none' } : {};
  Object.assign(paramsObj, {
    type: entry.transport,
    security: 'tls',
    alpn: entry.alpn,
    fp: entry.fingerprint,
    sni: entry.host,
    path: entry.path,
    host: entry.host,
  });
  const params = new URLSearchParams(paramsObj);
  if (entry.transport === 'xhttp') {
    params.set('mode', 'auto');
  }
  return params;
}

// Some (transport x ALPN x fingerprint) combinations never connect
// in practice (confirmed by real client testing):
//   - xhttp's browser fingerprints (chrome/firefox/safari/ios/android)
//     conflict with plain http/1.1 ALPN;
//   - xhttp's android fingerprint also conflicts with h2 ALPN;
//   - ws's android fingerprint conflicts with h2 ALPN (trojan/ws/h2/
//     android confirmed broken even though ws isn't xhttp).
// So the broken combination is never generated as a link anywhere.
function isBrokenCombo(transport, alpn, fingerprint) {
  if (transport === 'xhttp') {
    if (alpn === 'http/1.1' && ['chrome', 'firefox', 'safari', 'ios', 'android'].includes(fingerprint)) {
      return true;
    }
    if (alpn === 'h2' && fingerprint === 'android') {
      return true;
    }
  }
  if (transport === 'ws' && alpn === 'h2' && fingerprint === 'android') {
    return true;
  }
  return false;
}

// Build one link entry for one (inbound row x ALPN x fingerprint)
// combo: a plain object with everything a serializer needs (`core` is
// the core serving the row). Returns null if externalHost is unknown,
// the combo is broken, or the protocol has no link format.
function buildEntry({ inbound, externalHost, alpn, fingerprint, nameTemplate, numbers }) {
  if (!externalHost) return null;

  if (isBrokenCombo(inbound.transport, alpn, fingerprint)) return null;

  let secret;
  if (inbound.protocol === 'vless') secret = inbound.client_uuid;
  else if (inbound.protocol === 'trojan') secret = inbound.trojan_password;
  else return null;

  return {
    core: inbound.core,
    protocol: inbound.protocol,
    transport: inbound.transport,
    secret, // vless uuid or trojan password
    host: externalHost,
    port: EXTERNAL_PORT,
    path: inbound.path,
    alpn,
    fingerprint,
    remark: remarkFor(inbound, alpn, fingerprint, nameTemplate, numbers),
  };
}

// Serialize one entry as a vless:// or trojan:// share link.
function toUri(entry) {
  const params = buildTransportParams(entry).toString();
  return `${entry.protocol}://${entry.secret}@${entry.host}:${entry.port}?${params}#${encodeURIComponent(entry.remark)}`;
}

// Every entry for one inbound row (one per ALPN x fingerprint combo).
// alpnValues/fingerprints default to every variant; callers normally
// pass the admin's currently-enabled subsets (modes.js). A row alone has no list-wide numbering, so
// {Number} and {ProtocolNumber} in `nameTemplate` stay as typed (buildAllClientEntries() fills them).
function buildEntriesForInbound({ inbound, externalHost, alpnValues = ALPN_VARIANTS, fingerprints = FINGERPRINTS, nameTemplate }) {
  if (!externalHost) return [];

  const entries = [];
  for (const alpn of alpnValues) {
    for (const fingerprint of fingerprints) {
      const entry = buildEntry({ inbound, externalHost, alpn, fingerprint, nameTemplate });
      if (entry) entries.push(entry);
    }
  }
  return entries;
}

// Every entry for every inbound row -- the full subscription content, with remarks from `nameTemplate`
// (outputSettings.js). The full ordered (inbound, alpn, fingerprint) combo list is built first (excluding
// broken combos) so the running numbers are known: {Number} counts every config in the list, and
// {ProtocolNumber} counts within the config's own protocol. Both are zero-padded to the width of their
// list's size, so client apps that sort server lists alphabetically keep the right order ("01".. "10").
function buildAllClientEntries(inboundRows, externalHost, alpnValues = ALPN_VARIANTS, fingerprints = FINGERPRINTS, nameTemplate) {
  if (!externalHost) return [];

  const combos = [];
  for (const inbound of inboundRows) {
    for (const alpn of alpnValues) {
      for (const fingerprint of fingerprints) {
        if (isBrokenCombo(inbound.transport, alpn, fingerprint)) continue;
        combos.push({ inbound, alpn, fingerprint });
      }
    }
  }

  const protocolTotals = {};
  for (const combo of combos) {
    protocolTotals[combo.inbound.protocol] = (protocolTotals[combo.inbound.protocol] || 0) + 1;
  }
  const totalWidth = String(combos.length).length;

  const protocolCounters = {};
  const entries = [];
  combos.forEach((combo, index) => {
    const protocol = combo.inbound.protocol;
    protocolCounters[protocol] = (protocolCounters[protocol] || 0) + 1;
    const numbers = {
      number: padNumber(index + 1, totalWidth),
      protocolnumber: padNumber(protocolCounters[protocol], String(protocolTotals[protocol]).length),
    };
    const entry = buildEntry({ inbound: combo.inbound, externalHost, alpn: combo.alpn, fingerprint: combo.fingerprint, nameTemplate, numbers });
    if (entry) entries.push(entry);
  });
  return entries;
}

// Every link variant for one inbound row, as URI strings.
function buildLinksForInbound(options) {
  return buildEntriesForInbound(options).map(toUri);
}

// Every link variant for every inbound row, as URI strings.
function buildAllClientLinks(...args) {
  return buildAllClientEntries(...args).map(toUri);
}

// Non-functional "informational" entry for the raw subscription feed
// only, so a client app's server list shows days-left/usage-left
// directly. Points at 127.0.0.1:443 (never meant to be connected to)
// with a fixed all-zero dummy UUID.
function buildUsageInfoLink(remark) {
  const params = new URLSearchParams({ encryption: 'none', security: 'none', type: 'tcp' });
  return `vless://00000000-0000-0000-0000-000000000000@127.0.0.1:443?${params}#${encodeURIComponent(remark)}`;
}

module.exports = {
  buildAllClientLinks,
  buildLinksForInbound,
  buildAllClientEntries,
  buildEntriesForInbound,
  toUri,
  buildUsageInfoLink,
  labelForInbound,
};
