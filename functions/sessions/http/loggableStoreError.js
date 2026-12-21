'use strict';

// Errors of the session store (../README.md, Ports) as they may be
// logged. The store only ever sees session keys, never tokens; a key
// (SHA-256 in hex) can still appear in an error, e.g. in a database path,
// and no log line names one. Every inbound adapter that logs a store
// error goes through here: the API's authentication
// (api/http/sessionAuthentication.js), the sign-ins that issue sessions,
// the sign-out and the cleanup.

// A session key as it could appear in a store error
const SESSION_KEYS = /[0-9a-f]{64}/g;
const redact = text => String(text).replace(SESSION_KEYS, '<session key>');

/**
 * An error of the session store as it may be logged: message and stack
 * without session keys; the code kept.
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

module.exports = { loggableStoreError };
