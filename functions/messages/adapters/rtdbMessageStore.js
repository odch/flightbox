'use strict';

const { getDatabase } = require('firebase-admin/database');

// The messages at /messages (Admin SDK). The database rules lock the node
// for clients, which send and read messages through the API;
// scheduledCleanupMessages (functions/cleanupMessages.js) removes those
// older than the retention period.
const PATH = '/messages';

// A key of one message, never a deeper path or another node
const KEY_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

function createRtdbMessageStore({ db = getDatabase } = {}) {
  return {
    // The stored messages as they are (null if none), checked by the callers
    async loadAll() {
      const snapshot = await db().ref(PATH).once('value');
      return snapshot.val();
    },

    async add(record) {
      const ref = db().ref(PATH).push();
      await ref.set(record);
      return ref.key;
    },

    async remove(key) {
      if (typeof key !== 'string' || !KEY_PATTERN.test(key)) {
        throw new Error('Not a message key');
      }
      await db().ref(`${PATH}/${key}`).remove();
    },
  };
}

module.exports = { createRtdbMessageStore };
