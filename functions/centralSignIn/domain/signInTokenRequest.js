'use strict';

// What the web app sends with a token of the pilot app's link
// (src/util/centralSignIn): {token}, a sign-in token (POST
// /auth/central/token) or a profile token (POST /auth/central/profile).
// Checked for shape only (a JWT of reasonable length); signInTokens.js and
// profileTokens.js decide whether it is valid.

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
