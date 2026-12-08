// Fills the {placeholders} of a user-written name template (config names now; the info text and the
// subscription name later). Pure functions: no database and no other module, so they are easy to test.
'use strict';

// Replaces every {name} in `template` with `values[name]`. Names are case-insensitive, so `values` must
// use lower-case keys (for example `{ flag, protocol, protocolnumber }` fills {Flag} and {ProtocolNumber}).
// A placeholder with no matching key stays as typed. Spaces left at either end (for example when {flag}
// is empty) are removed.
function fillTemplate(template, values) {
  return String(template)
    .replace(/\{(\w+)\}/g, (match, name) => {
      const key = name.toLowerCase();
      return Object.hasOwn(values, key) && values[key] !== undefined && values[key] !== null ? String(values[key]) : match;
    })
    .trim();
}

// A running number as text, zero-padded to `width` digits (padNumber(3, 2) is "03"). The width is chosen
// by the caller from the size of the list, so client apps that sort server lists alphabetically keep the
// right order ("01" .. "10", not "1", "10", "2").
function padNumber(number, width) {
  return String(number).padStart(width, '0');
}

module.exports = { fillTemplate, padNumber };
