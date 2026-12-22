'use strict';

// The counterpart check of the pilot app (GET /app/movements/counterpart):
// whether this instance holds the other half of a pilot's flight, e.g. the
// arrival here of a departure the pilot recorded at another aerodrome,
// whoever recorded it. Pure: normalisation, the window rules and the match.
//
// Registrations are compared as the app stores them: upper case, without
// separators (src/util/aircrafts.ts REGISTRATION_REGEX, applied by the
// aircraft field of the wizard), so 'HB-KLA', 'hb kla' and 'HBKLA' are the
// same aircraft. The other aerodrome is the movement's `location`: the
// destination of a departure, the origin of an arrival (the wizards' labels
// "Zielflugplatz" and "Startflugplatz"), compared trimmed and upper-cased.

const { normalizeRegistration } = require('../../movementDetections/model');

const TYPES = Object.freeze(['departure', 'arrival']);

// A check covers at most this period, at most this far back.
const MAX_RANGE_MS = 24 * 60 * 60 * 1000;
const MAX_AGE_MS = 32 * 24 * 60 * 60 * 1000;

// The stored registration has at most 20 characters (validateMovement.js).
const MAX_REGISTRATION_LENGTH = 20;
// Longer input is no registration, whatever separators it holds.
const MAX_REGISTRATION_INPUT_LENGTH = 40;
const ICAO_CODE = /^[A-Z]{4}$/;
// dateTime as validateMovement.js requires it.
const STORED_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// A stored or requested location, trimmed and upper-cased; '' for none.
function normalizeLocation(value) {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

/**
 * The registration of a request, normalised, or null when it is none:
 * not a string, too long, or nothing left without separators.
 */
function registrationOf(value) {
  if (typeof value !== 'string' || value.length > MAX_REGISTRATION_INPUT_LENGTH) {
    return null;
  }
  const registration = normalizeRegistration(value);
  return registration !== '' && registration.length <= MAX_REGISTRATION_LENGTH ? registration : null;
}

// The ICAO code of a request (four letters, any case), upper-cased, or null.
function icaoCodeOf(value) {
  const location = normalizeLocation(value);
  return ICAO_CODE.test(location) ? location : null;
}

/**
 * The window rules, as [{field, reason}]: from <= to (`before-from`), at
 * most MAX_RANGE_MS long (`range-too-long`), from at most MAX_AGE_MS
 * before now (`too-old`). Times in ms since the epoch.
 */
function counterpartWindowErrors({ fromMs, toMs, nowMs }) {
  const errors = [];
  if (!(fromMs <= toMs)) {
    errors.push({ field: 'to', reason: 'before-from' });
  } else if (toMs - fromMs > MAX_RANGE_MS) {
    errors.push({ field: 'to', reason: 'range-too-long' });
  }
  if (fromMs < nowMs - MAX_AGE_MS) {
    errors.push({ field: 'from', reason: 'too-old' });
  }
  return errors;
}

/**
 * Whether the stored `movement` is a counterpart for `criteria`
 * ({immatriculation, location: normalised, as registrationOf and
 * icaoCodeOf give them; fromMs, toMs}): dateTime in [fromMs, toMs]
 * (inclusive), the same registration and the same location. A movement
 * that is no object or lacks a valid dateTime never matches, nor does one
 * without registration: anonymizeMovements.js removes it (with the names,
 * e-mail and owner), so anonymised movements never match, while their
 * location and dateTime stay. A free-text location never equals an ICAO
 * code.
 */
function isCounterpart(movement, { immatriculation, location, fromMs, toMs }) {
  if (!isPlainObject(movement)
    || typeof movement.dateTime !== 'string' || !STORED_DATE_TIME.test(movement.dateTime)) {
    return false;
  }
  const ms = Date.parse(movement.dateTime);
  const registration = normalizeRegistration(movement.immatriculation);
  return ms >= fromMs && ms <= toMs
    && registration !== '' && registration === immatriculation
    && ICAO_CODE.test(location) && normalizeLocation(movement.location) === location;
}

module.exports = {
  TYPES,
  MAX_RANGE_MS,
  MAX_AGE_MS,
  normalizeRegistration,
  normalizeLocation,
  registrationOf,
  icaoCodeOf,
  counterpartWindowErrors,
  isCounterpart,
};
