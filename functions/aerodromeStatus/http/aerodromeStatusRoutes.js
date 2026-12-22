'use strict';

const { getAuth } = require('firebase-admin/auth');
const { getDatabase } = require('firebase-admin/database');
const logger = require('firebase-functions/logger');
const { requestId } = require('../../api/http/requestId');
const { appAuth, requireAdmin } = require('../../api/http/appAuth');
const { asyncRoute } = require('../../api/http/asyncRoute');
const { validationError } = require('../../api/http/errors');
const { jsonBody, isJsonObject, invalidBody } = require('../../api/http/jsonBody');
const aerodromeStatus = require('../application/aerodromeStatus');
const { createRtdbStatusStore } = require('../adapters/rtdbStatusStore');
const { createRtdbAuthors } = require('../adapters/rtdbAuthors');
const { loggableUid } = require('../../api/sessionIdentity');

const HISTORY_PATHS = ['/aerodrome/status/history', '/api/aerodrome/status/history'];

// The text has at most 5000 characters: well below this, even with every
// character escaped in JSON.
const BODY_LIMIT_BYTES = 64 * 1024;

function getHistory(store) {
  return asyncRoute(async (req, res) => {
    const result = await aerodromeStatus.loadStatusHistory({ store });
    res.set('Cache-Control', 'no-store');
    res.status(200).json({ history: result.history });
  });
}

function postChange(store, authors, now) {
  return asyncRoute(async (req, res) => {
    if (!isJsonObject(req.body)) {
      throw invalidBody('The body must be a JSON object');
    }
    const result = await aerodromeStatus.changeStatus({
      store, authors, actor: req.actor, input: req.body, now,
    });
    if (!result.ok) {
      throw validationError(result.validationErrors);
    }
    logger.info('Aerodrome status changed', {
      requestId: req.requestId,
      uid: loggableUid(req.actor.uid),
      key: result.entry.key,
      status: result.entry.status,
    });
    res.set('Cache-Control', 'no-store');
    res.status(201).json({ entry: result.entry });
  });
}

/**
 * The aerodrome status for its admins, Firebase ID tokens only (the current
 * status for everybody stays GET /aerodrome/status, functions/api):
 * GET /aerodrome/status/history (also under /api): the last ten changes,
 *   newest first, {history: [{key, status, details, timestamp, by, uid,
 *   firstname, lastname, email}]}.
 * POST /aerodrome/status/history with {status, details}: a new change, which
 *   becomes the current status (201 {entry}); who made it comes from the
 *   token and the admin's profile.
 * Errors in the envelope of functions/api/http/errors.js.
 */
function registerAerodromeStatusRoutes(app, {
  auth = getAuth,
  db = getDatabase,
  authMode,
  sessions,
  store = createRtdbStatusStore({ db }),
  authors = createRtdbAuthors({ db }),
  now = Date.now,
} = {}) {
  const authenticate = appAuth({ auth, db, authMode, sessions, now });
  app.get(HISTORY_PATHS, requestId, authenticate, requireAdmin, getHistory(store));
  app.post(HISTORY_PATHS, requestId, authenticate, requireAdmin,
    jsonBody({ limit: BODY_LIMIT_BYTES }), postChange(store, authors, now));
}

module.exports = { registerAerodromeStatusRoutes };
