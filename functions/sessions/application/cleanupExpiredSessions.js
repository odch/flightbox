'use strict';

const { BATCH_SIZE, removeInBatches } = require('./batches');

// Use case: remove the expired sessions (the scheduled
// cleanupExpiredSessions, functions/auth/cleanupExpiredSessions.js).
// Ports (../README.md, Ports): store (listExpiredKeys, removeAll), now.
//
// Accepted race: a key listed here is removed unconditionally. A verify
// that read the session just before its end and writes its touch after
// this listing has its session removed all the same; the holder signs in
// again. That fails closed, takes a use within milliseconds of the end,
// and a conditional removal would cost a transaction per session.

/**
 * Removes the sessions whose stored expiresAt is reached at now() (read
 * once), in batches of BATCH_SIZE and at most MAX_BATCHES of them; what
 * remains is left to the next run (verifySession refuses it anyway).
 * Resolves to {removed}.
 */
async function cleanupExpiredSessions({ store, now }) {
  const at = now();
  const { removed } = await removeInBatches(store, () => store.listExpiredKeys(at, BATCH_SIZE));
  return { removed };
}

module.exports = { cleanupExpiredSessions };
