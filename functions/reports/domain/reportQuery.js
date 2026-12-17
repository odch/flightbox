'use strict';

const { MIN_YEAR, MAX_YEAR, monthRange } = require('../airstat/zurichTime');

const REASONS = Object.freeze({
  REQUIRED: 'required',
  INVALID_FORMAT: 'invalid-format',
  NOT_ALLOWED: 'not-allowed',
  UNKNOWN_FIELD: 'unknown-field',
});

const YEAR = /^\d{4}$/;
const MONTH = /^(0?[1-9]|1[0-2])$/;

const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

// A repeated key arrives as an array and fails the string checks.
function yearOf(query, errors) {
  if (!own(query, 'year')) {
    errors.push({ field: 'year', reason: REASONS.REQUIRED });
    return undefined;
  }
  if (typeof query.year !== 'string' || !YEAR.test(query.year)) {
    errors.push({ field: 'year', reason: REASONS.INVALID_FORMAT });
    return undefined;
  }
  const year = Number(query.year);
  if (year < MIN_YEAR || year > MAX_YEAR) {
    errors.push({ field: 'year', reason: REASONS.NOT_ALLOWED });
    return undefined;
  }
  return year;
}

function monthOf(query, errors) {
  if (!own(query, 'month')) {
    errors.push({ field: 'month', reason: REASONS.REQUIRED });
    return undefined;
  }
  if (typeof query.month !== 'string' || !MONTH.test(query.month)) {
    errors.push({ field: 'month', reason: REASONS.INVALID_FORMAT });
    return undefined;
  }
  return Number(query.month);
}

// Absent is false; only the texts 'true' and 'false' are flags.
function flagOf(query, flag, errors) {
  if (!own(query, flag)) {
    return false;
  }
  if (query[flag] === 'true') {
    return true;
  }
  if (query[flag] === 'false') {
    return false;
  }
  errors.push({ field: flag, reason: REASONS.NOT_ALLOWED });
  return undefined;
}

// The delimiters of a CSV file by their query names; absent is the comma.
const DELIMITERS = Object.freeze({ comma: ',', semicolon: ';' });

function delimiterOf(query, errors) {
  if (!own(query, 'delimiter')) {
    return DELIMITERS.comma;
  }
  const name = query.delimiter;
  if (typeof name === 'string' && own(DELIMITERS, name)) {
    return DELIMITERS[name];
  }
  errors.push({ field: 'delimiter', reason: REASONS.NOT_ALLOWED });
  return undefined;
}

// The query of a report route: year and month, plus the route's boolean
// flags and, for a CSV the server builds, the delimiter. Unknown keys are
// refused, so a typo cannot silently answer the other variant of a report.
// `query` is the Express query object (it may have no prototype); `flags`
// and `withDelimiter` are fixed by the route, never input. Returns
// {query: {year, month, ...flags, delimiter?}} or {validationErrors} with
// the unknown keys in query order first, then year, month, the flags and
// the delimiter.
function reportQueryOf(query, { flags = [], withDelimiter = false } = {}) {
  const errors = [];
  const allowed = ['year', 'month', ...flags, ...(withDelimiter === true ? ['delimiter'] : [])];
  Object.keys(query).forEach(key => {
    if (!allowed.includes(key)) {
      errors.push({ field: key, reason: REASONS.UNKNOWN_FIELD });
    }
  });
  const result = { year: yearOf(query, errors), month: monthOf(query, errors) };
  flags.forEach(flag => {
    result[flag] = flagOf(query, flag, errors);
  });
  if (withDelimiter === true) {
    result.delimiter = delimiterOf(query, errors);
  }
  return errors.length > 0 ? { validationErrors: errors } : { query: result };
}

// Inclusive ISO bounds of the Zurich calendar month, as the engine reads
// it; throws a RangeError for a year or month outside its bounds.
const reportMonthRange = (year, month) => monthRange(year, month);

module.exports = { reportQueryOf, reportMonthRange, REASONS };
