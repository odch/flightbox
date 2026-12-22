'use strict';

const { getDatabase, ServerValue } = require('firebase-admin/database');

// The change marker of the movement list (Admin SDK): a counter at
// movementChanges/version (locked for clients) that the triggers
// (triggers/movementChanges.js) bump on every write of a movement or an
// association, and that the app polls (GET /app/movements/version) to know
// when to read its list again.
//
// Port changeMarker:
//   read(): Promise<number>  the version, 0 when absent or not a
//                            non-negative safe integer
//   bump(): Promise<void>    increments it atomically on the server

const PATH = 'movementChanges/version';

const versionOf = value => (Number.isSafeInteger(value) && value >= 0 ? value : 0);

function createRtdbMovementChangeMarker({ db = getDatabase } = {}) {
  return {
    async read() {
      const snapshot = await db().ref(PATH).once('value');
      return versionOf(snapshot.val());
    },

    // No transaction: the increment is applied by the database itself, so
    // concurrent bumps never get lost.
    async bump() {
      await db().ref(PATH).set(ServerValue.increment(1));
    },
  };
}

module.exports = { createRtdbMovementChangeMarker };
