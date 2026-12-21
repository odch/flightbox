'use strict';

const { getDatabase } = require('firebase-admin/database');
const { isRecordKey } = require('../domain/recordKey');

// The profiles at /profiles/<uid> (Admin SDK). The database rules lock the
// node for clients, which read and change their own profile through the
// API (functions/account), so the domain is the only gate for what they
// write. Other writers: the central sign-in and the pilot app's PUT
// /app/profile (functions/pilotApp/application/updateOwnProfile.js), both
// through centralSignIn/adapters/rtdbProfiles.js.
const PATH = '/profiles';

const profilePath = uid => `${PATH}/${uid}`;

function createRtdbOwnProfileStore({ db = getDatabase } = {}) {
  return {
    // The stored profile as it is (null if none), checked by the callers.
    // A uid that is no single key is never read.
    async load(uid) {
      if (!isRecordKey(uid)) {
        return null;
      }
      const snapshot = await db().ref(profilePath(uid)).once('value');
      return snapshot.val();
    },

    // Runs fn(current) -> next in a transaction (first with null, then
    // with the stored value, as the SDK does) and resolves with the value
    // stored after the commit. fn never answers undefined, so the
    // transaction never aborts; its null removes the node. Every write is
    // such a transaction (no update()).
    async change(uid, fn) {
      if (!isRecordKey(uid)) {
        throw new Error('Invalid uid');
      }
      const { snapshot } = await db().ref(profilePath(uid)).transaction(current => fn(current));
      return snapshot.val();
    },
  };
}

module.exports = { createRtdbOwnProfileStore };
