'use strict';

const { getDatabase } = require('firebase-admin/database');

// The changes of the aerodrome status at /status (Admin SDK). The database
// rules lock the node for clients: admins read and change it through the
// API, everybody else reads the current status through the public API
// (functions/api/fetchAerodromeStatus.js). A new change triggers the
// webhook (functions/webhook).
const PATH = '/status';

function createRtdbStatusStore({ db = getDatabase } = {}) {
  return {
    // The `count` newest changes by time as stored (null if none)
    async latest(count) {
      const snapshot = await db().ref(PATH)
        .orderByChild('timestamp')
        .limitToLast(count)
        .once('value');
      return snapshot.val();
    },

    async add(record) {
      const ref = db().ref(PATH).push();
      await ref.set(record);
      return ref.key;
    },
  };
}

module.exports = { createRtdbStatusStore };
