'use strict';

const { getDatabase } = require('firebase-admin/database');
const { appUserUid } = require('../../api/appUser');
const { LOGIN_UID_PREFIX } = require('../../api/http/appAuth');
const { createRtdbProfiles } = require('../../centralSignIn/adapters/rtdbProfiles');

// Realtime Database implementation of the profile store port (see
// functions/pilotApp/application/getOwnProfile.js and
// updateOwnProfile.js). With the Admin SDK, only the profile of the
// caller's own app user: read, narrowed down by the use case to the fields
// the pilot app gets; written as the central sign-in takes the pilot app's
// profile over.

// Characters that are not allowed in a Realtime Database key.
const INVALID_KEY_CHARS = /[.#$[\]/]/;

// Loaded on first use, like the movement repository's.
const defaultAuth = () => require('firebase-admin/auth').getAuth();

function createRtdbProfileStore({ db = getDatabase, auth = defaultAuth } = {}) {
  const profiles = createRtdbProfiles({ db });
  return {
    async appUserUidOf(actor) {
      if (actor.uid.startsWith(LOGIN_UID_PREFIX)) {
        return appUserUid(auth(), actor.email);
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

    takeOver: (uid, fields, options) => profiles.takeOver(uid, fields, options),
  };
}

module.exports = { createRtdbProfileStore };
