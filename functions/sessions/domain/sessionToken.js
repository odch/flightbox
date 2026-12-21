'use strict';

const crypto = require('crypto');

// The token of an instance session: 32 bytes of a CSPRNG, written as
// base64url without padding (43 characters). The holder presents it; the
// database keeps only its SHA-256 in hex (the session key), so a copy of
// the database signs no one in.

const TOKEN_BYTES = 32;
const TOKEN_LENGTH = 43;

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const KEY_PATTERN = /^[0-9a-f]{64}$/;

// A Buffer or Uint8Array, also of another realm (no instanceof)
const isByteArray = value => ArrayBuffer.isView(value)
  && Object.prototype.toString.call(value) === '[object Uint8Array]';

/**
 * The token of exactly TOKEN_BYTES random bytes (a Buffer or Uint8Array).
 * Throws on anything else, so a short read of the random source never
 * becomes a weak token.
 */
function tokenOf(bytes) {
  if (!isByteArray(bytes) || bytes.length !== TOKEN_BYTES) {
    throw new TypeError(`a session token takes exactly ${TOKEN_BYTES} random bytes`);
  }
  return Buffer.from(bytes).toString('base64url');
}

/** Whether `value` has the form of a token (checked before any lookup). */
const isWellFormedToken = value => typeof value === 'string' && TOKEN_PATTERN.test(value);

/** Whether `value` has the form of a session key (64 lower-case hex). */
const isSessionKey = value => typeof value === 'string' && KEY_PATTERN.test(value);

/**
 * The session key of a token: its SHA-256 in lower-case hex. Throws on a
 * malformed token (without naming it) instead of hashing it.
 */
function sessionKeyOf(token) {
  if (!isWellFormedToken(token)) {
    throw new TypeError('not a session token');
  }
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

// The grant of a guest or kiosk session: what binds it to the access
// token its sign-in checked (/settings/<kind>AccessToken), so that a
// rotation of that token ends every session issued with the old one at
// once (../README.md, Model). A hash, so the records do not hold the
// access token itself; the prefix keeps it apart from a session key.
const GRANT_PREFIX = 'flightbox-shared-session-grant:';

/**
 * The grant of an access token (a non-empty string): SHA-256 in lower-case
 * hex. Throws on anything else, without naming it.
 */
function grantOf(accessToken) {
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    throw new TypeError('not an access token');
  }
  return crypto.createHash('sha256').update(GRANT_PREFIX + accessToken, 'utf8').digest('hex');
}

/** Whether `value` has the form of a grant (64 lower-case hex). */
const isGrant = value => typeof value === 'string' && KEY_PATTERN.test(value);

module.exports = {
  TOKEN_BYTES,
  TOKEN_LENGTH,
  tokenOf,
  isWellFormedToken,
  sessionKeyOf,
  isSessionKey,
  grantOf,
  isGrant,
};
