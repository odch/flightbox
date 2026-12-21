'use strict';

const { normalizeEmail } = require('../../auth/signInEmail');
const { centralProfileOf } = require('../../centralSignIn/domain/centralProfile');

// Use case: the pilot app sends the pilot's profile after the pilot changed
// it there (PUT /app/profile), so this instance's profile of the pilot
// stays the same as the app's. Once the pilot has a complete profile in
// the pilot app (first and last name), that is the original: the profile
// of the pilot's app user here becomes its copy, whether the web app's
// sign-in took it over before (centralProfileSyncedAt,
// functions/centralSignIn) or the pilot kept it here alone. It is taken
// over as the sign-in does, which links it: from then on the pilot edits
// it in the pilot app (src/util/centralSignIn.ts centralProfileEditUrl).
// A pilot without a profile here gets none: in session mode every valid
// address has a key, also of a pilot who never used this instance.
// The caller is the pilot app with a token of the central login
// (pilotAppRoutes.js: requireCentralLogin, scope profile:write).
//
// Store port (functions/pilotApp/adapters/rtdbProfileStore.js):
//   appUserUidOf(actor)  -> as for getOwnProfile.js
//   takeOverExisting(uid, fields, {email, now})
//                        -> true: the profile stored there took name, phone
//                           and aircraft, the e-mail and
//                           centralProfileSyncedAt over; false: there is
//                           none (no value, or one that is no object), and
//                           nothing is written. Checked and written in one
//                           transaction, so a profile removed meanwhile does
//                           not come into being again
//                           (functions/centralSignIn/adapters/rtdbProfiles.js)

/**
 * `appProfile`: the pilot app's profile, as its profile endpoint for
 * Flightbox answers it ({givenName, familyName, phone, aircraft};
 * functions/centralSignIn/domain/centralProfile.js).
 * Resolves with {applied: true} (name, phone and aircraft are the app's,
 * also where the pilot entered others here; the e-mail and
 * centralProfileSyncedAt set; the other fields stay) or {applied: false,
 * reason}, writing nothing:
 *  - 'no-user': no app user here with the caller's e-mail;
 *  - 'incomplete': the app's profile has no first and last name (the
 *    profile here stays, as on the sign-in);
 *  - 'no-profile': the app user has no profile here. Not the reason of
 *    the same name of POST /auth/central/profile, which means that the
 *    pilot app has none ('incomplete' here).
 */
async function updateOwnProfile({ store, actor, appProfile, aircraftCategories, now = () => new Date() }) {
  const email = normalizeEmail(actor.email);
  const uid = email ? await store.appUserUidOf(actor) : null;
  if (!uid) {
    return { applied: false, reason: 'no-user' };
  }
  const fields = centralProfileOf(appProfile, { aircraftCategories });
  if (!fields) {
    return { applied: false, reason: 'incomplete' };
  }
  if (!(await store.takeOverExisting(uid, fields, { email, now }))) {
    return { applied: false, reason: 'no-profile' };
  }
  return { applied: true };
}

module.exports = { updateOwnProfile };
