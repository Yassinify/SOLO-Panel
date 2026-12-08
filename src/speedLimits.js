// Admin-settable speed limits for the Xray traffic that passes through Node (see xray/proxy.js).
// One shared limit per direction for all connections together, in KB/s (1 KB = 1024 bytes).
// "up" is client to server, "down" is server to client. Empty means unlimited.
// Persisted in app_config; changes apply to running connections without a core restart.
// The Telegram proxy is not covered.
'use strict';

const { Transform } = require('stream');
const { getConfigValue, setConfigValue } = require('./db');

const BYTES_PER_KB = 1024;
// The settings are re-read from the database at most this often (a limit is checked for every chunk).
const SETTINGS_CACHE_MS = 1000;
// A chunk is sent in slices of about this much time at the current limit, so a low limit
// does not hold a whole chunk for seconds, and a slice is never smaller than the minimum.
const SLICE_SECONDS = 0.1;
const MIN_SLICE_BYTES = 1024;

// A stored or submitted value as whole KB/s, or null for unlimited (empty, not a number, below 1).
function normalizeKbs(value) {
  if (value === null || value === undefined || value === '') return null;
  const kbs = Number(value);
  if (!Number.isFinite(kbs) || kbs < 1) return null;
  return Math.floor(kbs);
}

// Current limits straight from app_config: { upKbs, downKbs }, each a number or null (unlimited).
function getSpeedLimits() {
  return {
    upKbs: normalizeKbs(getConfigValue('speed_limit_up_kbs')),
    downKbs: normalizeKbs(getConfigValue('speed_limit_down_kbs')),
  };
}

let cachedLimits = null;
let cachedAt = 0;

// Same as getSpeedLimits(), but read from the database at most once per SETTINGS_CACHE_MS.
function currentLimits() {
  const now = performance.now();
  if (cachedLimits === null || now - cachedAt > SETTINGS_CACHE_MS) {
    cachedLimits = getSpeedLimits();
    cachedAt = now;
  }
  return cachedLimits;
}

// Persist new limits. null/undefined/''/below 1 means unlimited.
function setSpeedLimits({ upKbs, downKbs }) {
  const up = normalizeKbs(upKbs);
  const down = normalizeKbs(downKbs);
  setConfigValue('speed_limit_up_kbs', up === null ? '' : String(up));
  setConfigValue('speed_limit_down_kbs', down === null ? '' : String(down));
  cachedLimits = null;
}

// Bytes per second for a direction, or null when that direction is unlimited.
function bytesPerSecond(direction) {
  const kbs = direction === 'up' ? currentLimits().upKbs : currentLimits().downKbs;
  return kbs === null ? null : kbs * BYTES_PER_KB;
}

// One shared schedule per direction: the time (performance.now() ms) at which the next slice may be
// sent. Every connection reserves its slice here, so all connections together stay under the limit.
const nextFreeAt = { up: 0, down: 0 };

// Reserves the next slot of `bytes` and returns how many ms the caller must wait before sending.
function reserveSlot(direction, bytes, rate) {
  const now = performance.now();
  const start = Math.max(now, nextFreeAt[direction]);
  nextFreeAt[direction] = start + (bytes / rate) * 1000;
  return start - now;
}

// Passes data through unchanged while the direction is unlimited, and delays it to the shared
// limit otherwise. The limit is checked for every slice, so a change applies at once.
class Throttle extends Transform {
  constructor(direction) {
    super();
    this.direction = direction;
    this.timer = null;
  }

  _transform(chunk, encoding, callback) {
    this._sendFrom(chunk, 0, callback);
  }

  // Sends chunk[offset..] slice by slice; `callback` runs after the last slice has been passed on.
  _sendFrom(chunk, offset, callback) {
    const rate = bytesPerSecond(this.direction);
    if (rate === null) {
      this.push(offset === 0 ? chunk : chunk.subarray(offset));
      callback();
      return;
    }

    const sliceBytes = Math.max(MIN_SLICE_BYTES, Math.floor(rate * SLICE_SECONDS));
    const slice = chunk.subarray(offset, offset + sliceBytes);
    const wait = reserveSlot(this.direction, slice.length, rate);
    const sendSlice = () => {
      this.timer = null;
      this.push(slice);
      const next = offset + slice.length;
      if (next >= chunk.length) callback();
      else this._sendFrom(chunk, next, callback);
    };
    if (wait > 0) this.timer = setTimeout(sendSlice, wait);
    else sendSlice();
  }

  _destroy(error, callback) {
    clearTimeout(this.timer);
    callback(error);
  }
}

// source.pipe(destination) with the speed limit of `direction` ('up' or 'down') in between.
// The throttle stays in the path even while unlimited, so a limit set later applies to a running
// connection. It is dropped when the destination closes (data already held back has no receiver).
function pipeThrottled(source, destination, direction) {
  const throttle = new Throttle(direction);
  source.pipe(throttle).pipe(destination);
  destination.once('close', () => throttle.destroy());
  return throttle;
}

module.exports = { getSpeedLimits, setSpeedLimits, pipeThrottled };
