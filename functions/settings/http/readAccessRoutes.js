'use strict';

const logger = require('firebase-functions/logger');
const { requireAdmin } = require('../../api/http/appAuth');
const { asyncRoute } = require('../../api/http/asyncRoute');
const { ApiError, validationError } = require('../../api/http/errors');
const { MAX_READ_ACCESS_ENTRIES, readAccessEmailOf, emailsFromStore } = require('../domain/readAccessList');
const { loggableUid } = require('../../api/sessionIdentity');

const READ_ACCESS_PATHS = ['/settings/read-access', '/api/settings/read-access'];
const READ_ACCESS_ENTRY_PATHS = READ_ACCESS_PATHS.map(path => `${path}/:email`);

async function storedEmails(store) {
  return emailsFromStore(await store.loadReadAccess());
}

function sendEmails(res, emails) {
  res.set('Cache-Control', 'no-store');
  res.status(200).json({ emails });
}

// The address of the path (decoded by Express), normalized
function emailOfPath(req) {
  const { email, validationErrors } = readAccessEmailOf(req.params.email);
  if (validationErrors) {
    throw validationError(validationErrors);
  }
  return email;
}

function getReadAccess(store) {
  return asyncRoute(async (req, res) => {
    sendEmails(res, await storedEmails(store));
  });
}

function grantReadAccess(store) {
  return asyncRoute(async (req, res) => {
    const email = emailOfPath(req);
    const emails = await storedEmails(store);
    if (!emails.includes(email)) {
      if (emails.length >= MAX_READ_ACCESS_ENTRIES) {
        throw new ApiError('failed-precondition', `At most ${MAX_READ_ACCESS_ENTRIES} logins can have read access`, {
          reason: 'too-many-entries',
        });
      }
      await store.grantReadAccess(email);
      // Without the address: the logs keep no personal data
      logger.info('Read access granted', { requestId: req.requestId, uid: loggableUid(req.actor.uid) });
    }
    sendEmails(res, await storedEmails(store));
  });
}

function revokeReadAccess(store) {
  return asyncRoute(async (req, res) => {
    const email = emailOfPath(req);
    await store.revokeReadAccess(email);
    logger.info('Read access revoked', { requestId: req.requestId, uid: loggableUid(req.actor.uid) });
    sendEmails(res, await storedEmails(store));
  });
}

/**
 * For admins only (after `authenticate`, appAuth of api/http/appAuth.js), all
 * answering {emails} (sorted, after the change):
 * GET /settings/read-access (also under /api): the addresses with read access.
 * PUT /settings/read-access/<address>: grants read access (at most 100).
 * DELETE /settings/read-access/<address>: revokes it.
 * The address is URL-encoded in the path and normalized as at the sign-in.
 * Both changes may be repeated. Errors in the envelope of
 * functions/api/http/errors.js.
 */
function registerReadAccessRoutes(app, { authenticate, requestId, store }) {
  app.get(READ_ACCESS_PATHS, requestId, authenticate, requireAdmin, getReadAccess(store));
  app.put(READ_ACCESS_ENTRY_PATHS, requestId, authenticate, requireAdmin, grantReadAccess(store));
  app.delete(READ_ACCESS_ENTRY_PATHS, requestId, authenticate, requireAdmin, revokeReadAccess(store));
}

module.exports = { registerReadAccessRoutes, READ_ACCESS_PATHS };
