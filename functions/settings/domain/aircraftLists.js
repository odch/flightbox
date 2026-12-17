'use strict';

// The club aircraft and the home-base aircraft admins keep, each stored as
// registration -> true at /settings/aircrafts/club and /homeBase. Fees,
// reports and the customs app tell those aircraft apart by them
// (functions/fees, functions/movements, functions/homebasedAircraft).

// A registration as the admin form writes it (src/util/aircrafts.ts):
// capitals and digits, as long as a movement's immatriculation may be.
const REGISTRATION_PATTERN = /^[A-Z0-9]{1,20}$/;

// Entries stored by earlier versions may have another shape; one that is a
// key of the database can still be removed.
const MAX_STORED_KEY_LENGTH = 64;
// eslint-disable-next-line no-control-regex
const NOT_A_DATABASE_KEY = /[.#$[\]/\u0000-\u001f\u007f]/;

// Far more than an aerodrome keeps, few enough to show on one page
const MAX_REGISTRATIONS = 1000;

// Stable, machine-readable reasons ({field, reason}). API clients may branch
// on them, so existing values must not change.
const REASONS = Object.freeze({
  INVALID: 'invalid',
});

const invalid = () => ({ validationErrors: [{ field: 'registration', reason: REASONS.INVALID }] });

/** The registration to add (trimmed, in capitals): {registration} or {validationErrors}. */
function registrationOf(value) {
  const registration = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return REGISTRATION_PATTERN.test(registration) ? { registration } : invalid();
}

/** The registration to remove, exactly as stored: {registration} or {validationErrors}. */
function storedRegistrationOf(value) {
  return typeof value === 'string' && value !== '' && value.length <= MAX_STORED_KEY_LENGTH
    && !NOT_A_DATABASE_KEY.test(value)
    ? { registration: value }
    : invalid();
}

const isList = stored => Boolean(stored) && typeof stored === 'object' && !Array.isArray(stored);

/** The stored registrations, sorted. */
function registrationsFromStore(stored) {
  return isList(stored) ? Object.keys(stored).sort() : [];
}

// Changes, total on whatever is stored (they run in a transaction, which
// may first see a stale or empty value): an addition beyond the limit
// leaves the list as it is, and the caller then finds the registration
// missing.
function withRegistration(stored, registration) {
  const list = isList(stored) ? stored : {};
  if (Object.prototype.hasOwnProperty.call(list, registration)
    || Object.keys(list).length >= MAX_REGISTRATIONS) {
    return list;
  }
  return { ...list, [registration]: true };
}

function withoutRegistration(stored, registration) {
  if (!isList(stored)) {
    return {};
  }
  const rest = { ...stored };
  delete rest[registration];
  return rest;
}

module.exports = {
  MAX_REGISTRATIONS,
  REASONS,
  registrationOf,
  storedRegistrationOf,
  registrationsFromStore,
  withRegistration,
  withoutRegistration,
};
