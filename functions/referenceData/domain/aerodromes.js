'use strict';

// The aerodromes at /aerodromes: the European aerodromes by ICAO code, each
// with its name (in capitals), country and time zone, as
// functions/updateAerodromes.js stores them. The app offers them as
// locations and asks to confirm one that is not among them.

const ICAO_PATTERN = /^[A-Z0-9]{2,8}$/;

// Stable, machine-readable reasons ({field, reason}). API clients may branch
// on them, so existing values must not change.
const REASONS = Object.freeze({
  INVALID: 'invalid',
});

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const stringField = (name, value) => (typeof value === 'string' && value !== '' ? { [name]: value } : {});

/** The code asked for (trimmed, in capitals): {icao} or {validationErrors}. */
function icaoOf(value) {
  const icao = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return ICAO_PATTERN.test(icao)
    ? { icao }
    : { validationErrors: [{ field: 'icao', reason: REASONS.INVALID }] };
}

// One aerodrome; a field that is missing or of another shape is left out
function aerodromeOf(icao, stored) {
  return {
    icao,
    ...stringField('name', stored.name),
    ...stringField('country', stored.country),
    ...stringField('timezone', stored.timezone),
  };
}

/** The stored aerodromes as [{icao, name?, country?, timezone?}], sorted. */
function aerodromesFromStore(stored) {
  if (!isObject(stored)) {
    return [];
  }
  return Object.keys(stored)
    .filter(icao => isObject(stored[icao]))
    .sort()
    .map(icao => aerodromeOf(icao, stored[icao]));
}

/** The aerodrome of `icao` among the stored ones, or null. */
function aerodromeFromStore(stored, icao) {
  if (!isObject(stored) || !Object.prototype.hasOwnProperty.call(stored, icao) || !isObject(stored[icao])) {
    return null;
  }
  return aerodromeOf(icao, stored[icao]);
}

module.exports = { REASONS, icaoOf, aerodromesFromStore, aerodromeFromStore };
