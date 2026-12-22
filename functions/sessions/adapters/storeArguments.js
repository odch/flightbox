'use strict';

const { isSessionKey, grantOf } = require('../domain/sessionToken');
const { isSharedKind } = require('../domain/session');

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

function checkedSharedKind(kind) {
  if (!isSharedKind(kind)) {
    throw new TypeError('not a shared session kind');
  }
  return kind;
}

// The grant of a stored access token, or null where none is set (or the
// value is no non-empty string: it signs no one in)
const grantOfStored = accessToken => (
  typeof accessToken === 'string' && accessToken.length > 0 ? grantOf(accessToken) : null
);

module.exports = { checkedKey, checkedKeys, checkedLimit, checkedSharedKind, grantOfStored };
