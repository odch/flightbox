'use strict';

const { getDatabase } = require('firebase-admin/database');
const { hasReadAccess } = require('../../settings/adapters/rtdbReadAccessStore');

// The read-access list at /settings/readAccess (Admin SDK), written by the
// settings API. Checked with the normalization and key of
// functions/settings, as the movement API checks it.
function createRtdbReadAccessList({ db = getDatabase } = {}) {
  return {
    // Whether the address is listed; an address that does not normalize
    // (no string, not an address) is not, and is never read
    isListed(email) {
      return hasReadAccess(db(), email);
    },
  };
}

module.exports = { createRtdbReadAccessList };
