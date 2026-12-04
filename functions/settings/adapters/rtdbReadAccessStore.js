'use strict';

const { getDatabase } = require('firebase-admin/database');
const { normalizeEmail } = require('../../auth/signInEmail');
const { emailKey } = require('../domain/emailKey');

// Written only here (Admin SDK). The database rules lock the node for
// clients, but for the own entry of a login with a verified address, which
// the app reads to know whether its login has read access.
const READ_ACCESS_PATH = '/settings/readAccess';

const entryPath = email => `${READ_ACCESS_PATH}/${emailKey(email)}`;

/**
 * Whether the address is on the list, as the database rules check it (the
 * entry of its key is true). For the checks of the functions, e.g. the
 * movement API; the caller makes sure the address is verified.
 */
async function hasReadAccess(database, email) {
  const normalized = normalizeEmail(email);
  if (normalized === null) {
    return false;
  }
  const snapshot = await database.ref(entryPath(normalized)).once('value');
  return snapshot.val() === true;
}

function createRtdbReadAccessStore({ db = getDatabase } = {}) {
  return {
    // The stored list as it is ({key: true}; null if empty), checked by
    // the callers
    async loadReadAccess() {
      const snapshot = await db().ref(READ_ACCESS_PATH).once('value');
      return snapshot.val();
    },
    // `email` normalized (domain/readAccessList.js)
    async grantReadAccess(email) {
      await db().ref(entryPath(email)).set(true);
    },
    async revokeReadAccess(email) {
      await db().ref(entryPath(email)).remove();
    },
  };
}

module.exports = { createRtdbReadAccessStore, hasReadAccess, READ_ACCESS_PATH };
