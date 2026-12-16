'use strict';

const { getDatabase } = require('firebase-admin/database');

// Characters that are not allowed in a Realtime Database key
const INVALID_KEY_CHARS = /[.#$[\]/]/;

// The names of the admins who change the status, from their profiles at
// /profiles/<uid> (Admin SDK).
function createRtdbAuthors({ db = getDatabase } = {}) {
  return {
    // {firstname, lastname} of the profile of `uid`, null if it has none
    async nameOf(uid) {
      if (typeof uid !== 'string' || uid === '' || INVALID_KEY_CHARS.test(uid)) {
        return null;
      }
      const [firstname, lastname] = await Promise.all(['firstname', 'lastname'].map(async field =>
        (await db().ref(`/profiles/${uid}/${field}`).once('value')).val()));
      return firstname === null && lastname === null ? null : { firstname, lastname };
    },
  };
}

module.exports = { createRtdbAuthors };
