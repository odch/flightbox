'use strict';

const { getDatabase } = require('firebase-admin/database');

// Written only here (Admin SDK): the database rules lock the node for
// clients, which read and change the text through the API.
const HELP_TEXT_PATH = '/settings/helpText';

function createRtdbHelpTextStore({ db = getDatabase } = {}) {
  const ref = () => db().ref(HELP_TEXT_PATH);
  return {
    // The stored value as it is (null if none), checked by the callers
    async loadHelpText() {
      const snapshot = await ref().once('value');
      return snapshot.val();
    },
    // null removes the text
    async saveHelpText(text) {
      await ref().set(text);
    },
  };
}

module.exports = { createRtdbHelpTextStore, HELP_TEXT_PATH };
