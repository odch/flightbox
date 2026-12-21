'use strict';

const { normalizeEmail } = require('../../auth/signInEmail');
const { CentralSignInRejected } = require('../domain/errors');
const { centralProfileOf } = require('../domain/centralProfile');

/**
 * Takes the pilot app's profile over for the pilot signed in here, whom
 * the pilot app's link brought ("Flightbox … öffnen" with a profile token),
 * as the silent sign-in does (signInWithCentralLogin.js, 5):
 *  1. checks the profile token (profileTokens.js: the login's, for the
 *     pilot app's profile endpoint, scope pilot-profile:read alone, from
 *     the pilot app itself, at most 2 minutes);
 *  2. requires the session's verified address to be the token's: a link
 *     of one pilot never changes another's profile;
 *  3. reads the pilot app's profile with the token (appProfiles.js) and
 *     takes it over into the session user's profile (rtdbProfiles.js:
 *     name, phone, aircraft, the address and centralProfileSyncedAt).
 * `session`: {uid, email, emailVerified} of the Firebase ID token. Resolves
 * {applied: true}, or {applied: false, reason: 'no-profile'} when the pilot
 * app has no usable profile (the profile here stays; the pilot app's
 * PUT /app/profile, functions/pilotApp, answers 'incomplete' for that, and
 * its 'no-profile' means that there is no profile here). Rejects with
 * CentralSignInRejected when 1 or 2 do not hold, with another error when
 * the login's keys, the pilot app or the database fail.
 */
async function takeOverAppProfile({
  request,
  session,
  profileTokens,
  appProfiles,
  profiles,
  aircraftCategories = [],
  now = () => new Date(),
}) {
  const claims = await profileTokens.verify(request.token);
  const email = normalizeEmail(claims.email);
  if (!email) {
    throw new CentralSignInRejected('profile token: no usable e-mail');
  }
  if (session.emailVerified !== true || normalizeEmail(session.email) !== email) {
    throw new CentralSignInRejected('profile token: another account');
  }
  const fields = centralProfileOf(await appProfiles.fetchProfile(request.token), { aircraftCategories });
  if (!fields) {
    return { applied: false, reason: 'no-profile' };
  }
  await profiles.takeOver(session.uid, fields, { email, now });
  return { applied: true };
}

module.exports = { takeOverAppProfile };
