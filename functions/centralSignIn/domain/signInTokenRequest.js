'use strict';

// What the web app sends when the pilot app opened it with a sign-in token
// (src/util/centralSignIn): {token}. Checked for shape only (a JWT of
// reasonable length); signInTokens.js decides whether it is valid.

const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const MAX_LENGTH = 4096;

/** Returns {token} when `body` is a well-formed request, else null. */
function signInTokenRequestOf(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return null;
  }
  const { token } = body;
  if (typeof token !== 'string' || token.length > MAX_LENGTH || !JWT.test(token)) {
    return null;
  }
  return { token };
}

module.exports = { signInTokenRequestOf, MAX_LENGTH };
