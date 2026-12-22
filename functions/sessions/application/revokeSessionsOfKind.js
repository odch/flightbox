'use strict';

const { InvalidSessionRequest } = require('../domain/errors');
const { sharedKindRefusal } = require('../domain/session');
const { BATCH_SIZE, removeInBatches } = require('./batches');

// Use case: end every guest or every kiosk session, when the sign-in
// token of that kind is rotated (functions/auth/
// revokeSharedSessionsOnTokenRotation.js). Port (../README.md, Ports):
// store (listKeysOfKind, removeAll).

/**
 * Ends every session of a shared kind (guest or kiosk). Resolves to
 * {removed}; rejects with InvalidSessionRequest for any other kind
 * (without using the store), and with an Error when sessions of the kind
 * may remain after MAX_BATCHES batches: a rotation must not seem done
 * when it is not.
 */
async function revokeSessionsOfKind({ store, kind }) {
  const refusal = sharedKindRefusal(kind);
  if (refusal !== null) {
    throw new InvalidSessionRequest(refusal);
  }
  const { removed, complete } = await removeInBatches(store, () => store.listKeysOfKind(kind, BATCH_SIZE));
  if (!complete) {
    throw new Error(`sessions of kind ${kind} remain after ${removed} removed`);
  }
  return { removed };
}

module.exports = { revokeSessionsOfKind };
