'use strict';

const { onSchedule } = require('firebase-functions/v2/scheduler');
const { logger } = require('firebase-functions/v2');
const { createInstanceSessions } = require('../sessions');
const { createRtdbCounterpartLimiter } = require('../movements/adapters/rtdbCounterpartLimiter');
const { loggableStoreError } = require('../sessions/http/loggableStoreError');

// The hourly cleanup where Firebase Authentication is off (firebaseAuth:
// false; functions/index.js exports it then, in place of
// cleanupExpiredSignInCodes and cleanupExpiredWebauthnChallenges):
//  - removes the expired instance sessions from the Realtime Database
//    store (functions/sessions cleanupExpiredSessions; what one run
//    leaves is left to the next, verifySession refuses it anyway);
//  - prunes the pilot app's counterpart check limits whose hour has
//    passed (movements/adapters/rtdbCounterpartLimiter.js), which
//    cleanupExpiredSignInCodes prunes with Firebase Authentication.
// Logs counts only, never a session key. Both run, also when the other
// fails; a failure fails the run (logged without session keys).

/**
 * One run. Ports: `sessions` (sessions/index.js createInstanceSessions),
 * `counterpartLimits` ({pruneExpired(now) → count}), `now` (ms),
 * `log` (logger-like: info, error).
 */
async function cleanupExpired({ sessions, counterpartLimits, now = Date.now, log = logger }) {
  const failures = [];
  let removedSessions = null;
  let prunedLimits = null;
  try {
    ({ removed: removedSessions } = await sessions.cleanupExpired());
  } catch (error) {
    failures.push(loggableStoreError(error));
  }
  try {
    prunedLimits = await counterpartLimits.pruneExpired(now());
  } catch (error) {
    failures.push(loggableStoreError(error));
  }
  log.info('Expired sessions cleaned up', { removedSessions, prunedCounterpartLimits: prunedLimits });
  if (failures.length > 0) {
    failures.forEach(error => log.error('Cleanup of expired sessions failed', { error: error.message }));
    throw failures[0];
  }
  return { removedSessions, prunedCounterpartLimits: prunedLimits };
}

exports.cleanupExpired = cleanupExpired;

exports.cleanupExpiredSessions = onSchedule(
  { region: 'europe-west1', schedule: 'every 60 minutes' },
  () => cleanupExpired({
    sessions: createInstanceSessions(),
    counterpartLimits: createRtdbCounterpartLimiter(),
  }).then(() => undefined)
);
