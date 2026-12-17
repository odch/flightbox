'use strict';

const { getDatabase } = require('firebase-admin/database');
const { isRecordKey } = require('../domain/recordKey');

// The login records at /logins/<uid> (Admin SDK): the flags of a session
// (admin, links, hintsDismissable, movementDetectionVisible), set by hand
// in the console (projects/Configuration.md). GET /users/me/session serves
// the flags to the web app, so that the database rules can lock the node
// for clients.
const PATH = '/logins';

function createRtdbLoginStore({ db = getDatabase } = {}) {
  return {
    // The stored record as it is (null if none), checked by the callers.
    // A uid that is no single key is never read.
    async loadLogin(uid) {
      if (!isRecordKey(uid)) {
        return null;
      }
      const snapshot = await db().ref(`${PATH}/${uid}`).once('value');
      return snapshot.val();
    },
  };
}

module.exports = { createRtdbLoginStore };
