'use strict';

// Shared enums and pure helpers of the movement detection backend (see
// projects/Configuration.md, `movementDetection`). Node built-ins and
// relative requires only.

const { isoUtcToLocal } = require('../reports/airstat/zurichTime');

const SOURCES = Object.freeze(['adsb', 'ogn']);
const KINDS = Object.freeze(['takeoff', 'landing', 'touch_and_go']);
const KIND_CODES = Object.freeze({ takeoff: 'T', landing: 'L', touch_and_go: 'G' });
const ADDRESS_TYPES = Object.freeze(['icao', 'flarm', 'ogn']);
const CATEGORIES = Object.freeze(['powered', 'glider', 'helicopter', 'other', 'unknown']);
const MOVEMENT_TYPES = Object.freeze(['departure', 'arrival']);

const REVIEW_STATUSES = Object.freeze(['open', 'in_clarification', 'done']);
const CLOSE_RESOLUTIONS = Object.freeze(['not_required', 'false_alarm']);
const REASONS_BY_RESOLUTION = Object.freeze({
  not_required: Object.freeze(['rescue_police', 'exempt', 'other']),
  false_alarm: Object.freeze(['wrong_aircraft', 'no_movement', 'duplicate', 'other']),
});
const MAX_NOTE_LENGTH = 1000;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// What the action route accepts as a detection id (see detectionId) and as
// the key of a recorded movement; the operator check's views filter with
// the same patterns, so they offer nothing an action would refuse.
const DETECTION_ID_RE = /^[a-z]+_[a-z]+_[0-9a-f]{6}_[TLG]_\d+(_\d+)?$/;
const MOVEMENT_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// Registrations are compared without separators and in upper case
// ('HB-XYZ' === 'HBXYZ'). Returns '' for anything that has no letters/digits.
function normalizeRegistration(value) {
  return typeof value === 'string' ? value.toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
}

function detectionId(source, addressType, address, kind, epochS) {
  return `${source}_${addressType}_${address}_${KIND_CODES[kind]}_${Math.floor(epochS / 60)}`;
}

const addressKey = (addressType, address) => `${addressType}_${address}`;

// '<departures|arrivals>_<key>', the key of match/movements and unlinked.
const movementRefKey = (type, key) => `${type}s_${key}`;

const localDateOfIso = iso => isoUtcToLocal(iso).date;

const localDateOfMs = ms => isoUtcToLocal(new Date(ms).toISOString()).date;

// A real calendar date in the strict 'YYYY-MM-DD' form.
function isValidDate(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) {
    return false;
  }
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

// Plain calendar arithmetic on 'YYYY-MM-DD' (UTC math on the date string).
function addDays(date, days) {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

// Deep copy without keys whose value is undefined (the Admin SDK rejects
// them anywhere in a value). Arrays keep their order; null is kept, it means
// delete in a multi-path update.
function compact(value) {
  if (Array.isArray(value)) {
    return value.filter(item => item !== undefined).map(compact);
  }
  if (value !== null && typeof value === 'object') {
    const result = {};
    Object.keys(value).forEach(key => {
      if (value[key] !== undefined) {
        result[key] = compact(value[key]);
      }
    });
    return result;
  }
  return value;
}

// Who did an operator action: never an `email: undefined`.
function byOf(req) {
  return req.fbUserEmail ? { uid: req.fbUserId, email: req.fbUserEmail } : { uid: req.fbUserId };
}

// Days of detections to keep: the movement retention of the tenant
// (/settings/movementRetentionDays) shortens the configured one, so no
// detection day outlives the anonymization of its movements.
const effectiveRetentionDays = (retentionDays, movementRetentionDays) => (
  Number.isInteger(movementRetentionDays) && movementRetentionDays > 0
    ? Math.min(retentionDays, movementRetentionDays)
    : retentionDays);

module.exports = {
  SOURCES,
  KINDS,
  KIND_CODES,
  ADDRESS_TYPES,
  CATEGORIES,
  MOVEMENT_TYPES,
  REVIEW_STATUSES,
  CLOSE_RESOLUTIONS,
  REASONS_BY_RESOLUTION,
  MAX_NOTE_LENGTH,
  DETECTION_ID_RE,
  MOVEMENT_KEY_RE,
  DAY_MS,
  isPlainObject,
  normalizeRegistration,
  detectionId,
  addressKey,
  movementRefKey,
  localDateOfIso,
  localDateOfMs,
  isValidDate,
  addDays,
  compact,
  byOf,
  effectiveRetentionDays,
};
