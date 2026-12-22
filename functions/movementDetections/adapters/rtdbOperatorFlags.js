'use strict';

// Operator flags port of the operator check on the Admin SDK: whether a
// login has the operator check turned on
// (/logins/<uid>/movementDetectionVisible, set in the admin console).

const { isRecordKey } = require('../../account/domain/recordKey');

/**
 * `db` is an Admin SDK database (or a stand-in with the same ref API).
 */
function createRtdbOperatorFlags(db) {
  return {
    // Only a stored `true` counts; a uid that cannot be a database key has
    // no flag and is not read.
    async loadVisibleFlag(uid) {
      if (!isRecordKey(uid)) {
        return false;
      }
      const snapshot = await db.ref(`/logins/${uid}/movementDetectionVisible`).once('value');
      return snapshot.val() === true;
    },
  };
}

module.exports = { createRtdbOperatorFlags };
