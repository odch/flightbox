'use strict';

// Input of the operator check's read routes: the day in the path, a row id
// in the path and the registration of the pilot hints in the query. Each
// parser returns {value} or {validationErrors: [{field, reason}]} and runs
// before anything is read. Unknown query parameters are refused without
// echoing their names.

const { MIN_YEAR, MAX_YEAR } = require('../../reports/airstat/zurichTime');
const { isValidDate, normalizeRegistration } = require('../model');

// The row ids match.js builds ('m_', 'c_', 't_', 'd_', 'x_', 's_', 'n_' and
// their parts), and nothing that could leave the row's path.
const ROW_ID_RE = /^[A-Za-z0-9_-]{1,200}$/;
const MAX_REGISTRATION_LENGTH = 20;
const REGISTRATION_INPUT_RE = /^[A-Za-z0-9-]+$/;

const error = (field, reason) => ({ field, reason });

const resultOf = (validationErrors, value) => (validationErrors.length > 0 ? { validationErrors } : { value });

const errorsOf = parsed => parsed.validationErrors || [];

// A strict calendar date within the years the Zurich day window supports.
function dateErrors(value) {
  if (!isValidDate(value)) {
    return [error('date', 'invalid-format')];
  }
  const year = Number(value.slice(0, 4));
  return year < MIN_YEAR || year > MAX_YEAR ? [error('date', 'out-of-range')] : [];
}

const parseDate = value => resultOf(dateErrors(value), value);

const parseRowId = value => resultOf(
  typeof value === 'string' && ROW_ID_RE.test(value) ? [] : [error('rowId', 'invalid-format')],
  value,
);

const unknownParameterErrors = (query, allowed) => (
  Object.keys(query || {}).some(name => !allowed.includes(name)) ? [error('query', 'unknown-parameter')] : []
);

// The length counts what was sent (hyphens included); the value is the
// registration as match.js stores it on a row (upper case, no separators).
function registrationErrors(raw) {
  if (raw === undefined || raw === '') {
    return [error('registration', 'required')];
  }
  if (typeof raw !== 'string') {
    return [error('registration', 'invalid-format')];
  }
  if (raw.length > MAX_REGISTRATION_LENGTH) {
    return [error('registration', 'too-long')];
  }
  if (!REGISTRATION_INPUT_RE.test(raw) || normalizeRegistration(raw) === '') {
    return [error('registration', 'invalid-format')];
  }
  return [];
}

function parseRegistrationQuery(query) {
  const raw = (query || {}).registration;
  const ownErrors = registrationErrors(raw);
  const validationErrors = [...ownErrors, ...unknownParameterErrors(query, ['registration'])];
  return resultOf(validationErrors, ownErrors.length === 0 ? normalizeRegistration(raw) : undefined);
}

const parseNoQuery = query => resultOf(unknownParameterErrors(query, []), {});

module.exports = {
  ROW_ID_RE,
  MAX_REGISTRATION_LENGTH,
  REGISTRATION_INPUT_RE,
  errorsOf,
  parseDate,
  parseRowId,
  parseRegistrationQuery,
  parseNoQuery,
};
