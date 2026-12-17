'use strict';

// Characters the Realtime Database does not allow in a key; a value with
// one of them would address another node (or none) when put into a path.
const FORBIDDEN_KEY_CHARACTERS = /[.#$[\]/]/;

/**
 * Pure. Whether `value` can be one key of a database path, e.g. the uid in
 * /profiles/<uid>: a non-empty string without . # $ [ ] or /.
 */
function isRecordKey(value) {
  return typeof value === 'string' && value !== '' && !FORBIDDEN_KEY_CHARACTERS.test(value);
}

module.exports = { isRecordKey };
