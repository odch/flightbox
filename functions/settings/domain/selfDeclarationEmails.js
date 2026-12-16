'use strict';

// The addresses that receive the customs self-declarations, stored as a
// list at /settings/customsSelfDeclarationEmails; every change is pushed to
// the customs app (functions/customs/selfDeclarationEmailsTrigger.js), which
// validates each address itself and reports the ones it rejects. So the
// check here is the permissive one of the admin form (src/util/emails.ts).

const MAX_EMAIL_LENGTH = 254;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Enough for the staff of an aerodrome, few enough to show on one page
const MAX_SELF_DECLARATION_EMAILS = 100;

// Stable, machine-readable reasons ({field, reason}). API clients may branch
// on them, so existing values must not change.
const REASONS = Object.freeze({
  INVALID: 'invalid',
});

const normalize = value => (typeof value === 'string' ? value.trim().toLowerCase() : '');

/**
 * The address of a change (trimmed, lower-cased): {email} or
 * {validationErrors: [{field, reason}]}.
 */
function selfDeclarationEmailOf(value) {
  const email = normalize(value);
  return email.length <= MAX_EMAIL_LENGTH && EMAIL_PATTERN.test(email)
    ? { email }
    : { validationErrors: [{ field: 'email', reason: REASONS.INVALID }] };
}

// An entry is an address, or an {email, registrations} object written by an
// earlier version (with aircraft per person); its aircraft no longer matter.
const entryEmail = entry => (entry && typeof entry === 'object' ? entry.email : entry);

/**
 * The stored list (an array, or an object for a sparse one) as unique,
 * normalized addresses in their order.
 */
function emailsFromStore(stored) {
  let entries = [];
  if (Array.isArray(stored)) {
    entries = stored;
  } else if (stored && typeof stored === 'object') {
    entries = Object.values(stored);
  }
  const emails = entries
    .map(entryEmail)
    .map(normalize)
    .filter(email => email !== '');
  return Array.from(new Set(emails));
}

// Changes, total on whatever is stored (they run in a transaction, which
// may first see a stale or empty value): adding to a full list leaves it
// as it is, the caller then finds the address missing.
function withEmail(stored, email) {
  const emails = emailsFromStore(stored);
  if (emails.includes(email) || emails.length >= MAX_SELF_DECLARATION_EMAILS) {
    return emails;
  }
  return [...emails, email];
}

function withoutEmail(stored, email) {
  return emailsFromStore(stored).filter(existing => existing !== email);
}

module.exports = {
  MAX_SELF_DECLARATION_EMAILS,
  REASONS,
  selfDeclarationEmailOf,
  emailsFromStore,
  withEmail,
  withoutEmail,
};
