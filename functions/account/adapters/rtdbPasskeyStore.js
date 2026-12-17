'use strict';

const { getDatabase } = require('firebase-admin/database');
const { isRecordKey } = require('../domain/recordKey');

// The passkeys at /webauthnCredentials/<uid> (Admin SDK), written by the
// webauthn functions (functions/auth). GET /users/me/passkeys lists the own
// ones for the web app, so that the database rules can lock the node for
// clients.
const PATH = '/webauthnCredentials';

function createRtdbPasskeyStore({ db = getDatabase } = {}) {
  return {
    // The stored credentials of the uid as they are (null if none), public
    // keys included: domain/passkeys.js answers only the public fields.
    // A uid that is no single key is never read.
    async loadPasskeys(uid) {
      if (!isRecordKey(uid)) {
        return null;
      }
      const snapshot = await db().ref(`${PATH}/${uid}`).once('value');
      return snapshot.val();
    },
  };
}

module.exports = { createRtdbPasskeyStore };
