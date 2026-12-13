'use strict';

const { normalizeEmail } = require('../../auth/signInEmail');
const { CentralSignInRejected } = require('../domain/errors');

/**
 * Signs the pilot the login sent back in to this instance:
 *  1. redeems the code with the PKCE verifier (login.redeemCode);
 *  2. checks the ID token (signature, issuer, this client, nonce);
 *  3. reads the verified address from userinfo for the same account;
 *  4. returns a Firebase custom token for the user with that address
 *     (created if needed), as the e-mail code sign-in does.
 * Rejects with CentralSignInRejected when any of it does not hold.
 */
async function signInWithCentralLogin({ request, login, idTokens, users }) {
  const { idToken, accessToken } = await login.redeemCode({
    code: request.code,
    codeVerifier: request.codeVerifier,
  });
  const { sub } = await idTokens.verify(idToken, { nonce: request.nonce });
  const info = await login.userinfo(accessToken);
  if (info.sub !== sub) {
    throw new CentralSignInRejected('userinfo of another account');
  }
  if (info.email_verified !== true) {
    throw new CentralSignInRejected('no verified e-mail');
  }
  const email = normalizeEmail(info.email);
  if (!email) {
    throw new CentralSignInRejected('no usable e-mail');
  }
  return users.customTokenFor(email);
}

module.exports = { signInWithCentralLogin, CentralSignInRejected };
