'use strict';

const logger = require('firebase-functions/logger');
const { requestId } = require('../../api/http/requestId');
const { asyncRoute } = require('../../api/http/asyncRoute');
const { noStore } = require('../../api/http/noStore');
const { ApiError } = require('../../api/http/errors');
const { bearerToken } = require('../../api/http/bearerToken');
const { AUTH_MODES, requireAuthMode } = require('../../api/http/authMode');
const { loggableStoreError } = require('./loggableStoreError');
const { isWellFormedToken } = require('../domain/sessionToken');
const { revokeSession } = require('../application/revokeSession');

const PATHS = ['/auth/session/sign-out', '/api/auth/session/sign-out'];

function signOutHandler(store) {
  return asyncRoute(async (req, res) => {
    const token = bearerToken(req.get('Authorization'));
    if (!token) {
      throw new ApiError('unauthenticated', 'Authentication required');
    }
    if (!isWellFormedToken(token)) {
      // The reason only, never the bearer
      logger.info('Sign-out refused', { requestId: req.requestId, reason: 'malformed' });
      throw new ApiError('unauthenticated', 'Invalid token');
    }
    try {
      await revokeSession({ store, token });
    } catch (error) {
      // An outage is no sign-out; the store's error may name the key
      throw loggableStoreError(error);
    }
    logger.info('Instance session signed out', { requestId: req.requestId });
    res.status(204).end();
  });
}

/**
 * POST /auth/session/sign-out (also under /api): ends the instance
 * session (functions/sessions) whose token is the bearer
 * (`Authorization: Bearer <session token>`), and no other: revokeSession
 * removes exactly its record from `sessions` (the session store of the
 * composition). Registered only in session mode (firebaseAuth: false);
 * with Firebase Authentication the route does not exist, and `authMode`
 * 'firebase' registers nothing.
 *
 * - 204 without a body, also for a token of the right shape that names no
 *   session (unknown, expired, signed out before): idempotent, and the
 *   answer tells nobody whether a token was valid;
 * - 401 without a bearer, or for a bearer that is no session token
 *   (malformed); nothing is revoked then;
 * - 500 when the store cannot be written: an outage is no sign-out.
 * Never cached; the token and its key appear in no answer and no log
 * line. A sign-out at the central login ends no instance session (no
 * back-channel), and Firebase Authentication is never called.
 *
 * Returns whether the route was registered.
 */
function registerSignOutRoutes(app, { authMode, sessions } = {}) {
  requireAuthMode(authMode, 'registerSignOutRoutes');
  if (authMode !== AUTH_MODES.SESSION) {
    return false;
  }
  if (!sessions) {
    throw new Error('registerSignOutRoutes needs the session store (sessions)');
  }
  app.post(PATHS, noStore, requestId, signOutHandler(sessions));
  return true;
}

module.exports = { registerSignOutRoutes, PATHS };
