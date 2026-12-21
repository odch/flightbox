'use strict';

const { isWellFormedToken, sessionKeyOf } = require('../domain/sessionToken');

// Use case: sign-out (not wired yet; FA4). Port (../README.md, Ports):
// store (remove).

/**
 * Ends the session of `token`. Idempotent: an unknown token and one
 * revoked before resolve as well; a malformed one does not reach the
 * store.
 */
async function revokeSession({ store, token }) {
  if (!isWellFormedToken(token)) {
    return;
  }
  await store.remove(sessionKeyOf(token));
}

module.exports = { revokeSession };
