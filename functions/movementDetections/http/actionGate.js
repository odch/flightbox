'use strict';

const { getDatabase } = require('firebase-admin/database');
const logger = require('firebase-functions/logger');
const { GUEST_UID, KIOSK_UID } = require('../../api/http/appAuth');
const { authorizeOperatorAction } = require('../application/operatorCheck');
const { createRtdbOperatorFlags } = require('../adapters/rtdbOperatorFlags');
const { lazy } = require('./lazy');
const { loggableUid } = require('../../api/sessionIdentity');

// The gate of POST /v1/movement-detections/<date>/actions
// (functions/api/movementDetections.js), after fbAdminAuth: operator
// actions need the same access as reading the operator check, so an admin
// without movementDetectionVisible, who never sees the check, cannot post
// actions either, and neither can the shared guest and kiosk logins. The
// rule lives in the use case; this middleware only maps the legacy request
// to an actor and the result to the route's legacy answers:
//   403 {error: 'forbidden', message}  refused (the client's `forbidden`)
//   500 {error: 'internal_error'}      the flag could not be read

const FORBIDDEN = Object.freeze({
  error: 'forbidden',
  message: 'The operator check is not enabled for this login',
});

// fbAdminAuth has verified the token and checked /admins/<uid>.
const actorOf = req => ({
  uid: req.fbUserId,
  isAdmin: true,
  isGuest: req.fbUserId === GUEST_UID,
  isKiosk: req.fbUserId === KIOSK_UID,
});

/**
 * Returns the Express middleware. The flag reader is built on the first
 * request (from `db`, the Admin SDK by default) unless injected.
 */
function requireOperatorCheckForActions({ db = getDatabase, operatorFlags } = {}) {
  const flags = lazy(() => operatorFlags || createRtdbOperatorFlags(db()));
  return async function operatorCheckActionGate(req, res, next) {
    const uid = req.fbUserId;
    let result;
    try {
      result = await authorizeOperatorAction({ actor: actorOf(req) }, { operatorFlags: flags() });
    } catch (e) {
      logger.error('Movement detection action gate failed', { uid: loggableUid(uid), error: e.message });
      return res.status(500).send({ error: 'internal_error' });
    }
    if (!result.ok) {
      logger.info('Movement detection action refused', { uid: loggableUid(uid), reason: result.reason });
      return res.status(403).send(FORBIDDEN);
    }
    return next();
  };
}

module.exports = { requireOperatorCheckForActions };
