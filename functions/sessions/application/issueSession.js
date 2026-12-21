'use strict';

const { InvalidSessionRequest } = require('../domain/errors');
const { subjectOf, newRecord, sessionViewOf } = require('../domain/session');
const { TOKEN_BYTES, tokenOf, sessionKeyOf } = require('../domain/sessionToken');

// Use case: start an instance session (the sign-ins of firebaseAuth:
// false: functions/centralSignIn, functions/auth). Ports (../README.md,
// Ports): store (create), now, randomBytes. The plain token leaves here
// once and is never stored or logged.

/**
 * Starts a session for a request {kind, email?, sub?} (domain/session.js
 * subjectOf; the caller has verified the e-mail). Resolves to {token,
 * session}: the token, to hand to the holder once, and the session view.
 * Rejects with InvalidSessionRequest, before drawing bytes or storing.
 */
async function issueSession({ store, now, randomBytes, request }) {
  const result = subjectOf(request);
  if (!result.ok) {
    throw new InvalidSessionRequest(result.reason);
  }
  const token = tokenOf(await randomBytes(TOKEN_BYTES));
  const record = newRecord(result.subject, now());
  await store.create(sessionKeyOf(token), record);
  return { token, session: sessionViewOf(record) };
}

module.exports = { issueSession };
