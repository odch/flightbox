'use strict';

const { normalizeEmail } = require('../../auth/signInEmail');
const { CentralSignInRejected } = require('../domain/errors');
const { signInAccount } = require('./signInAccount');

/**
 * Signs the pilot in whom the pilot app sent with a sign-in token
 * ("Flightbox … öffnen"):
 *  1. checks the token (signInTokens.js: the login's, for this instance,
 *     scope sign-in alone, not expired, at most 2 minutes);
 *  2. takes its jti, once only (usedSignInTokens.js): a token used before,
 *     also at the same moment in another tab, is refused;
 *  3. signs the account with the token's verified address in by the
 *     port of the auth mode (signInAccount.js): with `users` a Firebase
 *     custom token for the user (created if needed), as the e-mail code
 *     sign-in does; with `issuer` (firebaseAuth: false) a personal
 *     instance session of the address and the token's sub.
 * Resolves to {token, sub}: `token` is the credential of 3 (the custom
 * token, or {token, session} of the session), `sub` the account. Rejects
 * with CentralSignInRejected when 1 or 2 do not hold. Long expired
 * entries of 2 are removed on the way; that failing fails nothing.
 */
async function signInWithAppToken({ request, tokens, usedTokens, users, issuer, onCleanupFailure = () => {} }) {
  const claims = await tokens.verify(request.token);
  const email = normalizeEmail(claims.email);
  if (!email) {
    throw new CentralSignInRejected('sign-in token: no usable e-mail');
  }
  if (!(await usedTokens.takeOnce(claims.jti, claims.exp))) {
    throw new CentralSignInRejected('sign-in token: used before');
  }
  const { credential } = await signInAccount({ issuer, users }, { email, sub: claims.sub });
  try {
    await usedTokens.removeExpired();
  } catch (error) {
    onCleanupFailure(error);
  }
  return { token: credential, sub: claims.sub };
}

module.exports = { signInWithAppToken };
