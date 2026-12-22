'use strict';

/**
 * Signs the account with the verified, normalized `email` (and the
 * login's account id `sub`) in to this instance, by the port of the auth
 * mode the composition chose (http/centralSignInRoutes.js; exactly one is
 * given):
 *  - `issuer` (firebaseAuth: false, adapters/sessionIssuer.js):
 *    issuer.issueFor({email, sub}) → {uid, credential}, a personal
 *    instance session; Firebase Authentication is never asked;
 *  - `users` (Firebase Authentication, adapters/firebaseUsers.js):
 *    users.signInFor(email) → {uid, token}; the credential is the custom
 *    token.
 * Resolves to {uid, credential}: `uid` keys the pilot's profile, the
 * credential is what the client gets (http/centralSignInRoutes.js answers
 * it by the mode).
 */
async function signInAccount({ issuer, users }, { email, sub }) {
  if (issuer) {
    return issuer.issueFor({ email, sub });
  }
  const { uid, token } = await users.signInFor(email);
  return { uid, credential: token };
}

module.exports = { signInAccount };
