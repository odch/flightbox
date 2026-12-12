'use strict';

const { getDatabase } = require('firebase-admin/database');
const { appUserUid } = require('../../api/appUser');
const { LOGIN_UID_PREFIX } = require('../../api/http/appAuth');

// Realtime Database implementation of the profile store port (see
// functions/pilotApp/application/getOwnProfile.js). Reads with the Admin
// SDK: only the profile of the caller's own app user, which the use case
// narrows down to the fields the pilot app gets.

// Characters that are not allowed in a Realtime Database key.
const INVALID_KEY_CHARS = /[.#$[\]/]/;

// Loaded on first use, like the movement repository's.
const defaultAuth = () => require('firebase-admin/auth').getAuth();

function createRtdbProfileStore({ db = getDatabase, auth = defaultAuth } = {}) {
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
  };
}

module.exports = { createRtdbProfileStore };
