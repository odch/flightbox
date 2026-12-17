'use strict';

const { normalizeEmail } = require('../../auth/signInEmail');
const { CentralSignInRejected } = require('../domain/errors');
const { centralProfileOf } = require('../domain/centralProfile');

// The login's scope for the pilot app's profile endpoint (odch/flightbox-app,
// services/login PILOT_PROFILE_SCOPE). With it the access token is for that
// endpoint, and the ID token carries the e-mail claims.
const PILOT_PROFILE_SCOPE = 'pilot-profile:read';

const hasScope = (scope, wanted) => String(scope || '').split(' ').includes(wanted);

/**
 * Signs the pilot the login sent back in to this instance:
 *  1. redeems the code with the PKCE verifier (login.redeemCode);
 *  2. checks the ID token (signature, issuer, this client, nonce);
 *  3. takes the verified address from the ID token when the access token is
 *     for the pilot app's profile (pilot-profile:read), else from userinfo
 *     for the same account;
 *  4. returns a Firebase custom token for the user with that address
 *     (created if needed), as the e-mail code sign-in does;
 *  5. with the profile scope and `appProfiles`/`profiles`, takes over the
 *     pilot app's profile (name, phone, aircraft) into this instance's
 *     profile of the user. Its failure does not fail the sign-in: it is
 *     reported to `onProfileFailure` and the profile stays as it was.
 * Rejects with CentralSignInRejected when 1 to 3 do not hold.
 */
async function signInWithCentralLogin({
  request,
  login,
  idTokens,
  users,
  appProfiles = null,
  profiles = null,
  aircraftCategories = [],
  now = () => new Date(),
  onProfileFailure = () => {},
}) {
  const { idToken, accessToken, scope } = await login.redeemCode({
    code: request.code,
    codeVerifier: request.codeVerifier,
  });
  const claims = await idTokens.verify(idToken, { nonce: request.nonce });
  const withProfile = hasScope(scope, PILOT_PROFILE_SCOPE);
  const identity = withProfile ? claims : await login.userinfo(accessToken);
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
  const { uid, token } = await users.signInFor(email);
  if (withProfile && appProfiles && profiles) {
    try {
      const fields = centralProfileOf(await appProfiles.fetchProfile(accessToken), { aircraftCategories });
      if (fields) {
        await profiles.takeOver(uid, fields, { email, now });
      }
    } catch (error) {
      onProfileFailure(error);
    }
  }
  return token;
}

module.exports = { signInWithCentralLogin, CentralSignInRejected, PILOT_PROFILE_SCOPE };
