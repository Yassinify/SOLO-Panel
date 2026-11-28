// Enforces the admin's usage (GB) and time (days) limits. When either
// limit is reached, every core is stopped so no proxy traffic is
// served; when the limit stops being reached (limit raised, usage
// reset, end date changed) the cores are started again.
// inbounds.reloadCore() already refuses to start a core while the
// limit is reached, so this module only has to detect the transition
// and trigger a reload. Runs on a timer, and on demand right after
// the admin changes limits or resets usage.
'use strict';

const inbounds = require('./inbounds');
const { listCores } = require('./cores');
const { isExhausted } = require('./subscriptionLimits');

// Usage counters only update every ~30s (see xray/statsPoller.js), but
// the day limit can expire at any moment, so check often. The check
// itself is one cheap SQLite SUM.
const CHECK_INTERVAL_MS = 15000;

let timer = null;
// Last limit state the cores were reloaded for. null until start().
let lastExhausted = null;
let checking = false;

function limitReached() {
  return isExhausted(inbounds.getTotalTrafficBytes());
}

// Reload cores if the limit state changed since the last check, or if
// a core is still running although the limit has been reached.
async function enforceNow() {
  if (checking) return; // an overlapping check is already handling it
  checking = true;
  try {
    const exhausted = limitReached();
    const coreStillRunning = listCores().some((core) => core.status() === 'running');
    if (exhausted !== lastExhausted || (exhausted && coreStillRunning)) {
      // reloadCores() stops cores while exhausted and starts them otherwise.
      await inbounds.reloadCores();
      lastExhausted = exhausted;
      console.log(`[limits] ${exhausted ? 'limit reached: cores stopped' : 'limit no longer reached: cores started'}`);
    }
  } finally {
    checking = false;
  }
}

function start() {
  if (timer) return;
  // Boot already starts cores through reloadCores() (which respects
  // the limit), so only remember the current state here.
  lastExhausted = limitReached();
  timer = setInterval(() => {
    enforceNow().catch((err) => console.error('[limits]', err.message));
  }, CHECK_INTERVAL_MS);
}

function stop() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

module.exports = { start, stop, enforceNow };
