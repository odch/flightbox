'use strict';

const { normalizeEmail } = require('../../auth/signInEmail');
const { CentralSignInRejected } = require('../domain/errors');
const { centralProfileOf } = require('../domain/centralProfile');
const { redeemLoginAnswer } = require('./redeemLoginAnswer');

// Whose profile the web app may take over: the verified address of the
// login's account, with a token that reads that account's profile in the
// pilot app. `name` for the reasons of a refusal.

async function accountOfLinkToken({ token }, { profileTokens }) {
  const { email } = await profileTokens.verify(token);
  return { name: 'profile token', email, accessToken: token };
}

async function accountOfLoginAnswer(request, { login, idTokens }) {
  const { claims, accessToken, forProfile } = await redeemLoginAnswer({ request, login, idTokens });
  if (!forProfile) {
    throw new CentralSignInRejected('login answer: not for the profile');
  }
  if (claims.email_verified !== true) {
    throw new CentralSignInRejected('login answer: no verified e-mail');
  }
  return { name: 'login answer', email: claims.email, accessToken };
}

/**
 * Takes the pilot app's profile over for the pilot signed in here, as the
 * silent sign-in does (signInWithCentralLogin.js, 5), but signs no one in:
 *  1. finds the login's account in `request`, either
 *     - {token}, the profile token of the pilot app's link ("Flightbox …
 *       öffnen", profileTokens.js: the login's, for the pilot app's profile
 *       endpoint, scope pilot-profile:read alone, from the pilot app
 *       itself, at most 2 minutes), or
 *     - {code, codeVerifier, nonce}, the login's answer to the web app,
 *       which asked it in the background as the profile here is empty
 *       (src/util/centralSignIn.ts askForCentralProfile): redeemed and
 *       checked as at the silent sign-in, with the profile's scope;
 *  2. requires the session's verified address to be that account's: neither
 *     a link nor another account signed in at the login changes the
 *     profile of the pilot signed in here;
 *  3. reads the pilot app's profile with the token (appProfiles.js) and
 *     takes it over into the session user's profile (rtdbProfiles.js:
 *     name, phone, aircraft, the address and centralProfileSyncedAt); with
 *     a code only while that is still empty: the web app does not wait for
 *     it forever, and what the pilot saved meanwhile stays.
 * `session`: {uid, email, emailVerified} of the session. Resolves
 * {applied: true}, or {applied: false, reason}, the profile here as it was:
 *   no-profile  the pilot app has no usable one (its PUT /app/profile,
 *               functions/pilotApp, answers 'incomplete' for that, and its
 *               'no-profile' means that there is no profile here);
 *   not-empty   with a code: the pilot saved something here meanwhile.
 * Rejects with CentralSignInRejected when 1 or 2 do not hold, with another
 * error when the login, the pilot app or the database fail.
 */
async function takeOverAppProfile({
  request,
  session,
  profileTokens,
  login,
  idTokens,
  appProfiles,
  profiles,
  aircraftCategories = [],
  now = () => new Date(),
}) {
  const byLink = request.token !== undefined;
  const account = byLink
    ? await accountOfLinkToken(request, { profileTokens })
    : await accountOfLoginAnswer(request, { login, idTokens });
  const email = normalizeEmail(account.email);
  if (!email) {
    throw new CentralSignInRejected(`${account.name}: no usable e-mail`);
  }
  if (session.emailVerified !== true || normalizeEmail(session.email) !== email) {
    throw new CentralSignInRejected(`${account.name}: another account`);
  }
  const fields = centralProfileOf(await appProfiles.fetchProfile(account.accessToken), { aircraftCategories });
  if (!fields) {
    return { applied: false, reason: 'no-profile' };
  }
  if (byLink) {
    await profiles.takeOver(session.uid, fields, { email, now });
    return { applied: true };
  }
  return (await profiles.takeOverEmpty(session.uid, fields, { email, now }))
    ? { applied: true }
    : { applied: false, reason: 'not-empty' };
}

module.exports = { takeOverAppProfile };
