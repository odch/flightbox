'use strict';

const { isSessionKey } = require('../domain/sessionToken');

// The checks every session store makes before it touches its data. The
// messages never name the value: it may be a token passed by mistake.

function checkedKey(key) {
  if (!isSessionKey(key)) {
    throw new TypeError('not a session key');
  }
  return key;
}

function checkedKeys(keys) {
  if (!Array.isArray(keys)) {
    throw new TypeError('not a list of session keys');
  }
  keys.forEach(checkedKey);
  return keys;
}

function checkedLimit(limit) {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new TypeError('not a positive integer limit');
  }
  return limit;
}

module.exports = { checkedKey, checkedKeys, checkedLimit };
