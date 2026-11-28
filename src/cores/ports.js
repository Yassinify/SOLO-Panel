// Core-aware internal-port lookup for one `inbounds` row. Use this
// instead of xray/config.js's formula directly.
'use strict';

const { internalPortForInbound: xrayInternalPort } = require('../xray/config');

// Port rule per core, keyed by `inbounds.core`. Row ids are unique
// across cores (shared AUTOINCREMENT), so a further core could derive
// its loopback port from the row id with its own base range, as long as
// it stays clear of xray's range (10000+id) and its Stats API port
// (10085, which xray's rule already skips).
const PORT_RULES = {
  xray: xrayInternalPort,
};

function internalPortForRow(row) {
  const portForId = PORT_RULES[row.core];
  // Fail loudly: silently falling back to another core's rule would
  // route traffic to the wrong process.
  if (!portForId) throw new Error(`No internal port rule for core: ${row.core}`);
  return portForId(row.id);
}

module.exports = { internalPortForRow };
