'use strict';

// The one check of an instance session's token (functions/sessions) for
// both middlewares of session mode (firebaseAuth: false): appAuth.js of
// the new routes and fbAuth.js of the legacy ones. They differ only in how
// they answer.

const { verifySession } = require('../../sessions/application/verifySession');
const { isWellFormedToken } = require('../../sessions/domain/sessionToken');
const { sessionIdentityOf } = require('../sessionIdentity');

// A session key (SHA-256 in hex) as it could appear in a store error,
// e.g. in a database path
const SESSION_KEYS = /[0-9a-f]{64}/g;
const redact = text => String(text).replace(SESSION_KEYS, '<session key>');

/**
 * An error of the session store as it may be logged: message and stack
 * without session keys. The store only ever sees keys, never tokens.
 */
function loggableStoreError(error) {
  const message = error instanceof Error ? error.message : error;
  const loggable = new Error(redact(message));
  loggable.stack = redact(error instanceof Error && error.stack ? error.stack : loggable.stack);
  if (error && typeof error.code === 'string') {
    loggable.code = error.code;
  }
  return loggable;
}

/**
 * Verifies `token` against the session store `sessions` at `now()`.
 * Resolves to {identity} ({uid, email|null, emailVerified}, see
 * sessionIdentity.js) or {rejected: 'malformed' | 'unknown-or-expired'}.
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
    return { identity: sessionIdentityOf(view) };
  } catch (error) {
    throw loggableStoreError(error);
  }
}

module.exports = { authenticateSession, loggableStoreError };
