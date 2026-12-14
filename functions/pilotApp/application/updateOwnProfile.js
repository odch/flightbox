'use strict';

const { normalizeEmail } = require('../../auth/signInEmail');
const { centralProfileOf } = require('../../centralSignIn/domain/centralProfile');

// Use case: the pilot app sends the pilot's profile after the pilot changed
// it there (PUT /app/profile), so this instance's profile of the pilot
// stays the same as the app's. Only a profile the web app's sign-in took
// over from the pilot app before (centralProfileSyncedAt,
// functions/centralSignIn) follows the app; a pilot who never signed in
// here through the central login keeps the profile they keep here.
// The caller is the pilot app with a token of the central login
// (pilotAppRoutes.js: requireCentralLogin, scope profile:write).
//
// Store port (functions/pilotApp/adapters/rtdbProfileStore.js):
//   appUserUidOf(actor)  -> as for getOwnProfile.js
//   loadProfile(uid)     -> as for getOwnProfile.js
//   takeOver(uid, fields, {email, now})
//                        -> sets name, phone and aircraft, the e-mail and
//                           centralProfileSyncedAt
//                           (functions/centralSignIn/adapters/rtdbProfiles.js)

const isLinked = stored =>
  stored !== null && typeof stored === 'object' && typeof stored.centralProfileSyncedAt === 'string';

/**
 * `appProfile`: the pilot app's profile, as its profile endpoint for
 * Flightbox answers it ({givenName, familyName, phone, aircraft};
 * functions/centralSignIn/domain/centralProfile.js).
 * Resolves with {applied: true} or {applied: false, reason}:
 *  - 'no-user': no app user here with the caller's e-mail;
 *  - 'not-linked': the profile here is not the pilot app's;
 *  - 'incomplete': the app's profile has no first and last name (the
 *    profile here stays, as on the sign-in).
 */
async function updateOwnProfile({ store, actor, appProfile, aircraftCategories, now = () => new Date() }) {
  const email = normalizeEmail(actor.email);
  const uid = email ? await store.appUserUidOf(actor) : null;
  if (!uid) {
    return { applied: false, reason: 'no-user' };
  }
  if (!isLinked(await store.loadProfile(uid))) {
    return { applied: false, reason: 'not-linked' };
  }
  const fields = centralProfileOf(appProfile, { aircraftCategories });
  if (!fields) {
    return { applied: false, reason: 'incomplete' };
  }
  await store.takeOver(uid, fields, { email, now });
  return { applied: true };
}

module.exports = { updateOwnProfile };
