'use strict';

// The operating status admins set for the aerodrome (open, restricted,
// closed) with a text. Each change is kept at /status; the newest one is
// the current status the public API answers (functions/api/
// fetchAerodromeStatus.js) and the webhook posts (functions/webhook).
const STATUSES = Object.freeze(['open', 'restricted', 'closed']);

const MAX_DETAILS_LENGTH = 5000;

// How many changes the admin page shows
const HISTORY_LENGTH = 10;

// Stable, machine-readable reasons ({field, reason}). API clients may branch
// on them, so existing values must not change.
const REASONS = Object.freeze({
  INVALID: 'invalid',
  NOT_A_STRING: 'not-a-string',
  TOO_LONG: 'too-long',
});

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function detailsError(details) {
  if (details === undefined || details === null) {
    return null;
  }
  if (typeof details !== 'string') {
    return REASONS.NOT_A_STRING;
  }
  return details.length > MAX_DETAILS_LENGTH ? REASONS.TOO_LONG : null;
}

/**
 * The change of a POST body {status, details}: details trimmed, with line
 * breaks as \n ('' if none). Returns {change: {status, details}} or
 * {validationErrors: [{field, reason}]}.
 */
function statusChangeOf(body) {
  const validationErrors = [];
  if (!STATUSES.includes(body.status)) {
    validationErrors.push({ field: 'status', reason: REASONS.INVALID });
  }
  const details = typeof body.details === 'string'
    ? body.details.replace(/\r\n?/g, '\n').trim()
    : body.details;
  const reason = detailsError(details);
  if (reason) {
    validationErrors.push({ field: 'details', reason });
  }
  if (validationErrors.length > 0) {
    return { validationErrors };
  }
  return { change: { status: body.status, details: details || '' } };
}

const nameOf = value => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

/**
 * Pure. The stored record of a change made by the admin `actor` ({uid,
 * email}) at `now` (ms): who made it by uid, e-mail and the name of their
 * profile (`author`: {firstname, lastname}, fields null if unknown), as
 * the admin page has always stored it (`by` is the uid). Missing values
 * are null, so the database leaves them out.
 */
function statusRecord({ change, actor, author, now }) {
  return {
    status: change.status,
    details: change.details,
    timestamp: now,
    by: actor.uid,
    uid: actor.uid,
    firstname: nameOf(author && author.firstname),
    lastname: nameOf(author && author.lastname),
    email: nameOf(actor.email),
  };
}

const STORED_TEXTS = Object.freeze(['status', 'details', 'by', 'uid', 'firstname', 'lastname', 'email']);

function storedStatus(key, stored) {
  const entry = { key };
  for (const field of STORED_TEXTS) {
    if (typeof stored[field] === 'string') {
      entry[field] = stored[field];
    }
  }
  entry.timestamp = stored.timestamp;
  return entry;
}

/**
 * Pure. The stored changes (part of the value at /status) as the admin
 * page shows them, newest first: [{key, status, details, timestamp, by,
 * uid, firstname, lastname, email}], fields the record lacks left out.
 * Entries without a time are skipped.
 */
function statusHistoryFromStore(stored) {
  if (!isObject(stored)) {
    return [];
  }
  return Object.keys(stored)
    .filter(key => isObject(stored[key]) && Number.isFinite(stored[key].timestamp))
    .map(key => storedStatus(key, stored[key]))
    .sort((a, b) => b.timestamp - a.timestamp || (a.key < b.key ? 1 : -1));
}

module.exports = {
  STATUSES,
  HISTORY_LENGTH,
  MAX_DETAILS_LENGTH,
  REASONS,
  statusChangeOf,
  statusRecord,
  statusHistoryFromStore,
};
