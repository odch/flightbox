'use strict';

// A message of the contact form (src/components/MessageForm) to the
// aerodrome's admins: who wrote it (name, e-mail, phone if given) and the
// text. The limits are those the database rules had for /messages.
const LIMITS = Object.freeze({
  name: 200,
  email: 254,
  phone: 30,
  message: 5000,
});

// The address check of the form (src/components/MessageForm/validate.tsx)
// and of the former database rules.
const EMAIL_PATTERN = /^(([^<>()[\]\\.,;:\s@"]+(\.[^<>()[\]\\.,;:\s@"]+)*)|(".+"))@((\[[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}])|(([a-zA-Z\-0-9]+\.)+[a-zA-Z]{2,}))$/;

// The keys the database gives pushed messages
const MESSAGE_KEY_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

// Stable, machine-readable reasons ({field, reason}). API clients may branch
// on them, so existing values must not change.
const REASONS = Object.freeze({
  REQUIRED: 'required',
  NOT_A_STRING: 'not-a-string',
  TOO_LONG: 'too-long',
  INVALID: 'invalid',
});

const FIELDS = Object.freeze(['name', 'email', 'phone', 'message']);
const OPTIONAL = new Set(['phone']);

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// A trimmed text with line breaks as \n, '' if none was given
function textOf(value) {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : value;
}

function fieldError(field, value) {
  if (value === undefined || value === null || value === '') {
    return OPTIONAL.has(field) ? null : REASONS.REQUIRED;
  }
  if (typeof value !== 'string') {
    return REASONS.NOT_A_STRING;
  }
  if (value.length > LIMITS[field]) {
    return REASONS.TOO_LONG;
  }
  if (field === 'email' && !EMAIL_PATTERN.test(value)) {
    return REASONS.INVALID;
  }
  return null;
}

/**
 * The message of a POST body {name, email, phone?, message}: texts trimmed,
 * other fields ignored, an empty phone left out. Returns {message} or
 * {validationErrors: [{field, reason}]}.
 */
function messageOf(body) {
  const values = Object.fromEntries(FIELDS.map(field => [field, textOf(body[field])]));
  const validationErrors = FIELDS
    .map(field => ({ field, reason: fieldError(field, values[field]) }))
    .filter(({ reason }) => reason !== null);
  if (validationErrors.length > 0) {
    return { validationErrors };
  }
  const message = { name: values.name, email: values.email };
  if (typeof values.phone === 'string' && values.phone !== '') {
    message.phone = values.phone;
  }
  message.message = values.message;
  return { message };
}

/**
 * Pure. The stored record of a message sent at `now` (ms): the database
 * keeps the time also negated, as messages always had it.
 */
function messageRecord(message, now) {
  return { ...message, timestamp: now, negativeTimestamp: -now };
}

/**
 * The key of a stored message in a path ({key} or {validationErrors}).
 */
function messageKeyOf(value) {
  return typeof value === 'string' && MESSAGE_KEY_PATTERN.test(value)
    ? { key: value }
    : { validationErrors: [{ field: 'key', reason: REASONS.INVALID }] };
}

const STORED_FIELDS = Object.freeze(['name', 'email', 'phone', 'message']);

function storedMessage(key, stored) {
  const message = { key };
  for (const field of STORED_FIELDS) {
    if (typeof stored[field] === 'string') {
      message[field] = stored[field];
    }
  }
  if (Number.isFinite(stored.timestamp)) {
    message.timestamp = stored.timestamp;
  }
  return message;
}

/**
 * Pure. The stored messages (the value at /messages) as the admins read
 * them, newest first (the database's keys grow with the time):
 * [{key, name, email, phone?, message, timestamp}]. Fields of another type
 * are left out, entries that are no objects skipped.
 */
function messagesFromStore(stored) {
  if (!isObject(stored)) {
    return [];
  }
  return Object.keys(stored)
    .filter(key => isObject(stored[key]))
    .sort()
    .reverse()
    .map(key => storedMessage(key, stored[key]));
}

module.exports = {
  LIMITS,
  REASONS,
  messageOf,
  messageRecord,
  messageKeyOf,
  messagesFromStore,
};
