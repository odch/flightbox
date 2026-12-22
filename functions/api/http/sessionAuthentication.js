'use strict';

// The one check of an instance session's token (functions/sessions) for
// both middlewares of session mode (firebaseAuth: false): appAuth.js of
// the new routes and fbAuth.js of the legacy ones. They differ only in how
// they answer.

const { verifySession } = require('../../sessions/application/verifySession');
const { isWellFormedToken } = require('../../sessions/domain/sessionToken');
const { sessionIdentityOf } = require('../sessionIdentity');
// Re-exported for the callers of FA3
const { loggableStoreError } = require('../../sessions/http/loggableStoreError');

/**
 * Verifies `token` against the session store `sessions` at `now()`.
 * Resolves to {identity, session} or {rejected: 'malformed' |
 * 'unknown-or-expired'}: identity {uid, email|null, emailVerified} (see
 * sessionIdentity.js), session {kind, expiresAt, absoluteExpiresAt} of
 * the session view after this verify (the times in ms).
 * A use that could not be written is no refusal: `onWarning(message)`
 * gets it without token or key. A store that cannot be read rejects with
 * a loggableStoreError, which the callers answer 500: an outage is no
 * sign-out.
 */
async function authenticateSession({ sessions, now, token, onWarning }) {
  const onFailure = (error) => onWarning(loggableStoreError(error).message);
  try {
    const view = await verifySession({ store: sessions, now, token, onFailure });
    if (!view) {
      return { rejected: isWellFormedToken(token) ? 'unknown-or-expired' : 'malformed' };
    }
    return {
      identity: sessionIdentityOf(view),
      session: { kind: view.kind, expiresAt: view.expiresAt, absoluteExpiresAt: view.absoluteExpiresAt },
    };
  } catch (error) {
    throw loggableStoreError(error);
  }
}

module.exports = { authenticateSession, loggableStoreError };
