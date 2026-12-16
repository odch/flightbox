'use strict';

const { getDatabase } = require('firebase-admin/database');

// The registers at the root of the database (Admin SDK), written by the
// scheduled functions updateAircraftList.js and updateAerodromes.js. The
// database rules lock them for clients, which read them through the API.
const PATHS = Object.freeze({
  aircrafts: '/aircrafts',
  aerodromes: '/aerodromes',
});

function createRtdbReferenceStore({ db = getDatabase } = {}) {
  return {
    // The stored register as it is (null if none), checked by the callers
    async load(register) {
      if (!Object.prototype.hasOwnProperty.call(PATHS, register)) {
        throw new Error(`Not a register: ${register}`);
      }
      const snapshot = await db().ref(PATHS[register]).once('value');
      return snapshot.val();
    },
  };
}

module.exports = { createRtdbReferenceStore };
