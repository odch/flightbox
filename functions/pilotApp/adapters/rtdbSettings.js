'use strict';

const { getDatabase } = require('firebase-admin/database');

// The aerodrome's settings the pilot app gets (GET /app/config), as its
// admins stored them in the Realtime Database; domain/appConfig.js checks
// them.
function createRtdbSettings({ db = getDatabase } = {}) {
  return {
    async privacyPolicyUrl() {
      const snapshot = await db().ref('/settings/privacyPolicyUrl').once('value');
      return snapshot.val();
    },
  };
}

module.exports = { createRtdbSettings };
