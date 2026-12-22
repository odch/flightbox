'use strict';

const { getDatabase } = require('firebase-admin/database');
const { createRateLimiter, hashedKey } = require('../../ppr/adapters/firebaseRateLimiter');

// The limit of the counterpart check (application/checkCounterpart.js): at
// most MAX_PER_WINDOW checks per caller and hour, counted in the database
// with the limiter of the PPR submissions, so it holds across function
// instances. The subject is the caller's uid (login:<account id> of the
// central login); stored only as its SHA-256 hash, so the node holds no
// identifier and no e-mail. Entries whose hour has passed are deleted by
// the hourly cleanup (auth/cleanupExpiredSignInCodes.js; where Firebase
// Authentication is off, auth/cleanupExpiredSessions.js).

const PATH = '/movementCounterpartRateLimits';
const WINDOW_MS = 60 * 60 * 1000;
const MAX_PER_WINDOW = 120;

function createRtdbCounterpartLimiter({ db = getDatabase } = {}) {
  return createRateLimiter({ path: PATH, windowMs: WINDOW_MS, maxPerWindow: MAX_PER_WINDOW, keyFor: hashedKey, db });
}

module.exports = { createRtdbCounterpartLimiter, PATH, WINDOW_MS, MAX_PER_WINDOW };
