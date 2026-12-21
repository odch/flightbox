'use strict';

// Removing many sessions in bounded batches, for revokeSessionsOfKind.js
// and cleanupExpiredSessions.js. The store port is documented in
// ../README.md (Ports).

// Keys listed and removed at once (one multi-path update each).
const BATCH_SIZE = 100;
// Listings per call at most (BATCH_SIZE * MAX_BATCHES entries), so a
// store whose removals do not take effect cannot keep a call running.
const MAX_BATCHES = 100;

/**
 * Removes the keys `list()` gives ({keys, listed}, the store's listings),
 * batch by batch, until a listing lists no entry at all or MAX_BATCHES
 * listings were made. A listing of entries but no session key (names the
 * store removed itself) goes on: there may be sessions after them.
 * Resolves to {removed, complete}.
 */
async function removeInBatches(store, list) {
  let removed = 0;
  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    const { keys, listed } = await list();
    if (listed === 0) {
      return { removed, complete: true };
    }
    if (keys.length > 0) {
      const batchKeys = keys.slice(0, BATCH_SIZE);
      await store.removeAll(batchKeys);
      removed += batchKeys.length;
    }
  }
  return { removed, complete: false };
}

module.exports = { BATCH_SIZE, MAX_BATCHES, removeInBatches };
