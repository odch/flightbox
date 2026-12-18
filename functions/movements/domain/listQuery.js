'use strict';

const { hasOwn } = require('./normalize');

// The query of the web app's movement list (GET /app/movements/list) and
// the limits of its answer. Pure.
//
//   page mode  ?limit=<1..100>[&before=<ms>]  the newest `limit` movements
//              of both types older than `before` (exclusive)
//   span mode  ?from=<ms>[&to=<ms>]           the movements in [from, to]
//              (both inclusive; without `to` up to the newest)
//
// Times are milliseconds since the epoch, as decimal integers without a
// sign or leading zeros.

const LIST_LIMITS = Object.freeze({
  // Rows of one page.
  MAX_PAGE_SIZE: 100,
  // Rows of one span (and of the refetch of a loaded window).
  MAX_WINDOW: 1000,
  // The latest time a query can name: keeps the 13 digits of the
  // createdBy_orderKey (orderKey.js), whose order is the reverse time order.
  MAX_TIME_MS: 8999999999999,
  // Rows read at one cutoff time per type.
  MAX_TIE: 1000,
  // Follow-up queries per type when stored rows that are not listed took
  // the place of listed ones.
  MAX_REFILLS: 3,
  // Newest own movements per type the frequent aerodromes are counted over.
  FREQUENT_FETCH: 50,
  // Aerodromes in that answer.
  MAX_FREQUENT: 5,
});

const LIST_REASONS = Object.freeze({
  REQUIRED: 'required',
  INVALID_FORMAT: 'invalid-format',
  OUT_OF_RANGE: 'out-of-range',
  NOT_ALLOWED: 'not-allowed',
  BEFORE_FROM: 'before-from',
  UNKNOWN_PARAMETER: 'unknown-parameter',
});

const LIMIT_PATTERN = /^[1-9][0-9]{0,2}$/;
const TIME_PATTERN = /^(0|[1-9][0-9]{0,12})$/;
const KNOWN_PARAMETERS = Object.freeze(['limit', 'before', 'from', 'to']);

// A repeated name arrives as an array (Express' simple query parser) and is
// no string, so it is refused as invalid-format.
function numberOf(query, field, pattern, max, errors) {
  const raw = query[field];
  if (typeof raw !== 'string' || !pattern.test(raw)) {
    errors.push({ field, reason: LIST_REASONS.INVALID_FORMAT });
    return undefined;
  }
  const value = Number(raw);
  if (value > max) {
    errors.push({ field, reason: LIST_REASONS.OUT_OF_RANGE });
    return undefined;
  }
  return value;
}

function parseSpan(query, errors) {
  if (hasOwn(query, 'limit')) {
    errors.push({ field: 'limit', reason: LIST_REASONS.NOT_ALLOWED });
  }
  if (hasOwn(query, 'before')) {
    errors.push({ field: 'before', reason: LIST_REASONS.NOT_ALLOWED });
  }
  const fromMs = numberOf(query, 'from', TIME_PATTERN, LIST_LIMITS.MAX_TIME_MS, errors);
  const toMs = hasOwn(query, 'to') ? numberOf(query, 'to', TIME_PATTERN, LIST_LIMITS.MAX_TIME_MS, errors) : null;
  if (fromMs !== undefined && toMs !== undefined && toMs !== null && toMs < fromMs) {
    errors.push({ field: 'to', reason: LIST_REASONS.BEFORE_FROM });
  }
  return { mode: 'span', fromMs, toMs };
}

function parsePage(query, errors) {
  if (hasOwn(query, 'to')) {
    errors.push({ field: 'to', reason: LIST_REASONS.NOT_ALLOWED });
  }
  let limit;
  if (hasOwn(query, 'limit')) {
    limit = numberOf(query, 'limit', LIMIT_PATTERN, LIST_LIMITS.MAX_PAGE_SIZE, errors);
  } else {
    errors.push({ field: 'limit', reason: LIST_REASONS.REQUIRED });
  }
  const beforeMs = hasOwn(query, 'before')
    ? numberOf(query, 'before', TIME_PATTERN, LIST_LIMITS.MAX_TIME_MS, errors)
    : null;
  return { mode: 'page', limit, beforeMs };
}

/**
 * Pure. The list query as {value: {mode: 'page', limit, beforeMs|null}} or
 * {value: {mode: 'span', fromMs, toMs|null}}, or {validationErrors} (a list
 * of {field, reason}; an unknown parameter once, its name not echoed).
 */
function parseListQuery(query) {
  const errors = [];
  if (Object.keys(query).some(name => !KNOWN_PARAMETERS.includes(name))) {
    errors.push({ field: 'query', reason: LIST_REASONS.UNKNOWN_PARAMETER });
  }
  const value = hasOwn(query, 'from') ? parseSpan(query, errors) : parsePage(query, errors);
  return errors.length > 0 ? { validationErrors: errors } : { value };
}

/** Pure. For routes without parameters: {value: {}} or {validationErrors}. */
function parseNoQuery(query) {
  return Object.keys(query).length > 0
    ? { validationErrors: [{ field: 'query', reason: LIST_REASONS.UNKNOWN_PARAMETER }] }
    : { value: {} };
}

module.exports = { LIST_LIMITS, LIST_REASONS, parseListQuery, parseNoQuery };
