'use strict';

const { getDatabase } = require('firebase-admin/database');
const { LOGIN_UID_PREFIX } = require('../../api/http/appAuth');
const { createRtdbProfiles } = require('../../centralSignIn/adapters/rtdbProfiles');

// Realtime Database implementation of the profile store port (see
// functions/pilotApp/application/getOwnProfile.js and
// updateOwnProfile.js). With the Admin SDK, only the profile of the
// caller's own app user: read, narrowed down by the use case to the fields
// the pilot app gets; written as the central sign-in takes the pilot app's
// profile over, but only where a profile is stored already.

// Characters that are not allowed in a Realtime Database key.
const INVALID_KEY_CHARS = /[.#$[\]/]/;

// Without appUsers: refuses to resolve a caller of the central login
// rather than guessing how (the mode is the composition's to decide).
const NO_APP_USERS = Object.freeze({
  uidOf: async () => {
    throw new Error('createRtdbProfileStore needs appUsers for a caller of the central login');
  },
});

// appUsers: {uidOf(email)}, the app user of a central login caller's
// e-mail (api/appUser.js createAppUsers, made by pilotAppRoutes.js for the
// composition's authMode); needed for such callers.
function createRtdbProfileStore({ db = getDatabase, appUsers = NO_APP_USERS } = {}) {
  const profiles = createRtdbProfiles({ db });
  return {
    async appUserUidOf(actor) {
      if (actor.uid.startsWith(LOGIN_UID_PREFIX)) {
        return appUsers.uidOf(actor.email);
      }
      return actor.uid;
    },

    async loadProfile(uid) {
      if (typeof uid !== 'string' || uid === '' || INVALID_KEY_CHARS.test(uid)) {
        return null;
      }
      const snapshot = await db().ref(`profiles/${uid}`).once('value');
      return snapshot.val();
    },

    takeOverExisting: (uid, fields, options) => profiles.takeOverExisting(uid, fields, options),
  };
}

module.exports = { createRtdbProfileStore };
