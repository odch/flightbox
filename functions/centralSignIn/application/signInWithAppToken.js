'use strict';

const { normalizeEmail } = require('../../auth/signInEmail');
const { CentralSignInRejected } = require('../domain/errors');

/**
 * Signs the pilot in whom the pilot app sent with a sign-in token
 * ("Flightbox … öffnen"):
 *  1. checks the token (signInTokens.js: the login's, for this instance,
 *     scope sign-in alone, not expired, at most 2 minutes);
 *  2. takes its jti, once only (usedSignInTokens.js): a token used before,
 *     also at the same moment in another tab, is refused;
 *  3. returns a Firebase custom token for the user with the token's
 *     verified address (created if needed), as the e-mail code sign-in does.
 * Rejects with CentralSignInRejected when 1 or 2 do not hold. Long expired
 * entries of 2 are removed on the way; that failing fails nothing.
 */
async function signInWithAppToken({ request, tokens, usedTokens, users, onCleanupFailure = () => {} }) {
  const claims = await tokens.verify(request.token);
  const email = normalizeEmail(claims.email);
  if (!email) {
    throw new CentralSignInRejected('sign-in token: no usable e-mail');
  }
  if (!(await usedTokens.takeOnce(claims.jti, claims.exp))) {
    throw new CentralSignInRejected('sign-in token: used before');
  }
  const { token } = await users.signInFor(email);
  try {
    await usedTokens.removeExpired();
  } catch (error) {
    onCleanupFailure(error);
  }
  return { token, sub: claims.sub };
}

module.exports = { signInWithAppToken };
