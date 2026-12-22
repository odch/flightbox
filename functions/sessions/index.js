'use strict';

const crypto = require('crypto');
const { issueSession } = require('./application/issueSession');
const { revokeSession } = require('./application/revokeSession');
const { revokeSessionsOfKind } = require('./application/revokeSessionsOfKind');
const { cleanupExpiredSessions } = require('./application/cleanupExpiredSessions');
const { createRtdbSessionStore } = require('./adapters/rtdbSessionStore');

// The instance sessions (README.md) as the inbound adapters use them
// where Firebase Authentication is off (firebaseAuth: false): the use
// cases bound to their ports. The composition roots (functions/api/
// index.js, functions/auth/*, functions/index.js) make one, with the
// Realtime Database store unless they hand in another.

/**
 * {issue(request), revoke(token), revokeKind(kind), cleanupExpired()}
 * over `store` (default: the Realtime Database store on getDatabase),
 * `now` (ms) and `randomBytes` (a CSPRNG). Builds nothing until a method
 * is called: no database is touched here.
 */
function createInstanceSessions({
  store = createRtdbSessionStore(),
  now = Date.now,
  randomBytes = crypto.randomBytes,
} = {}) {
  return {
    // → {token, session} (issueSession)
    issue: request => issueSession({ store, now, randomBytes, request }),
    revoke: token => revokeSession({ store, token }),
    // → {removed}
    revokeKind: kind => revokeSessionsOfKind({ store, kind }),
    // → {removed}
    cleanupExpired: () => cleanupExpiredSessions({ store, now }),
  };
}

module.exports = { createInstanceSessions };
