'use strict';

const { normalizeEmail } = require('../../auth/signInEmail');
const { CentralSignInRejected } = require('../domain/errors');
const { centralProfileOf } = require('../domain/centralProfile');
const { redeemLoginAnswer } = require('./redeemLoginAnswer');
const { signInAccount } = require('./signInAccount');

/**
 * Signs the pilot the login sent back in to this instance:
 *  1. redeems the code with the PKCE verifier, and
 *  2. checks the ID token (signature, issuer, this client, nonce;
 *     redeemLoginAnswer.js);
 *  3. takes the verified address from the ID token when the access token is
 *     for the pilot app's profile (pilot-profile:read), else from userinfo
 *     for the same account;
 *  4. signs the account with that address in by the port of the auth
 *     mode (signInAccount.js): with `users`, a Firebase custom token for
 *     the user with that address (created if needed), as the e-mail code
 *     sign-in does; with `issuer` (firebaseAuth: false), a personal
 *     instance session of the address and the login's sub;
 *  5. with the profile scope and `appProfiles`/`profiles`, takes over the
 *     pilot app's profile (name, phone, aircraft) into this instance's
 *     profile of the user (the uid of 4). Its failure does not fail the
 *     sign-in: it is reported to `onProfileFailure` and the profile stays
 *     as it was. Only after 4: a sign-in that fails there changes no
 *     profile.
 * Resolves to the credential of 4 (the custom token, or {token, session}
 * of the session). Rejects with CentralSignInRejected when 1 to 3 do not
 * hold.
 */
async function signInWithCentralLogin({
  request,
  login,
  idTokens,
  users,
  issuer,
  appProfiles = null,
  profiles = null,
  aircraftCategories = [],
  now = () => new Date(),
  onProfileFailure = () => {},
}) {
  const { claims, accessToken, forProfile } = await redeemLoginAnswer({ request, login, idTokens });
  const identity = forProfile ? claims : await login.userinfo(accessToken);
  if (identity.sub !== claims.sub) {
    throw new CentralSignInRejected('userinfo of another account');
  }
  if (identity.email_verified !== true) {
    throw new CentralSignInRejected('no verified e-mail');
  }
  const email = normalizeEmail(identity.email);
  if (!email) {
    throw new CentralSignInRejected('no usable e-mail');
  }
  const { uid, credential } = await signInAccount({ issuer, users }, { email, sub: claims.sub });
  if (forProfile && appProfiles && profiles) {
    try {
      const fields = centralProfileOf(await appProfiles.fetchProfile(accessToken), { aircraftCategories });
      if (fields) {
        await profiles.takeOver(uid, fields, { email, now });
      }
    } catch (error) {
      onProfileFailure(error);
    }
  }
  return credential;
}

module.exports = { signInWithCentralLogin };
