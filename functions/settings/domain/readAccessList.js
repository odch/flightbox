'use strict';

const { normalizeEmail } = require('../../auth/signInEmail');
const { emailKey, emailOfKey } = require('./emailKey');

// The logins with read access («Leserechte» in the admin area), by e-mail
// address: they see every movement, as admins do, but change only their
// own. The database rules, the app and the movement API check the verified
// address of a login against the list, stored as
// /settings/readAccess/<emailKey(address)>: true.

// Enough for the staff of an aerodrome, few enough to show on one page
const MAX_READ_ACCESS_ENTRIES = 100;

// Stable, machine-readable reasons ({field, reason}). API clients may branch
// on them, so existing values must not change.
const REASONS = Object.freeze({
  INVALID: 'invalid',
});

/**
 * The address to grant or revoke read access, as the sign-in normalizes it
 * (trimmed, lower-cased; functions/auth/signInEmail.js), so it matches the
 * address of the login: {email} or {validationErrors: [{field, reason}]}.
 */
function readAccessEmailOf(value) {
  const email = normalizeEmail(value);
  return email === null
    ? { validationErrors: [{ field: 'email', reason: REASONS.INVALID }] }
    : { email };
}

/**
 * The addresses of the stored list ({key: true}), sorted. Entries the rules
 * never match are left out, e.g. ones changed in the console to another
 * value or under a key that is not the one of a normalized address.
 */
function emailsFromStore(stored) {
  if (!stored || typeof stored !== 'object') {
    return [];
  }
  return Object.keys(stored)
    .filter(key => stored[key] === true)
    .map(key => ({ key, email: emailOfKey(key) }))
    .filter(({ key, email }) => normalizeEmail(email) === email && emailKey(email) === key)
    .map(({ email }) => email)
    .sort();
}

module.exports = { MAX_READ_ACCESS_ENTRIES, REASONS, readAccessEmailOf, emailsFromStore };
