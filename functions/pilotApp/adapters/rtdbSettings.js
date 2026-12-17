'use strict';

const { getDatabase } = require('firebase-admin/database');

// The aerodrome's settings the pilot app gets (GET /app/config), as its
// admins stored them in the Realtime Database; domain/appConfig.js checks
// them.
function createRtdbSettings({ db = getDatabase } = {}) {
  const read = async path => (await db().ref(path).once('value')).val();
  return {
    privacyPolicyUrl: () => read('/settings/privacyPolicyUrl'),
    // Whether pilots see the aerodrome status: the switch on the admins'
    // status page, which also shows it on the start page here.
    aerodromeStatus: () => read('/settings/aerodromeStatusBannerEnabled'),
  };
}

module.exports = { createRtdbSettings };
