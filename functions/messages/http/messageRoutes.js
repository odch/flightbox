'use strict';

const { getAuth } = require('firebase-admin/auth');
const { getDatabase } = require('firebase-admin/database');
const logger = require('firebase-functions/logger');
const { requestId } = require('../../api/http/requestId');
const { appAuth, requireAdmin } = require('../../api/http/appAuth');
const { asyncRoute } = require('../../api/http/asyncRoute');
const { validationError } = require('../../api/http/errors');
const { jsonBody, isJsonObject, invalidBody } = require('../../api/http/jsonBody');
const { messageKeyOf } = require('../domain/message');
const messages = require('../application/messages');
const { createRtdbMessageStore } = require('../adapters/rtdbMessageStore');
const { loggableUid } = require('../../api/sessionIdentity');

const withApi = path => [path, `/api${path}`];

const MESSAGES_PATHS = withApi('/messages');
const MESSAGE_PATHS = withApi('/messages/:key');

// A message has at most 5000 characters, the other fields a few hundred:
// well below this, even with every character escaped in JSON.
const BODY_LIMIT_BYTES = 64 * 1024;

function keyParam(req) {
  const { key, validationErrors } = messageKeyOf(req.params.key);
  if (validationErrors) {
    throw validationError(validationErrors);
  }
  return key;
}

function getMessages(store) {
  return asyncRoute(async (req, res) => {
    const result = await messages.listMessages({ store });
    res.set('Cache-Control', 'no-store');
    res.status(200).json({ messages: result.messages });
  });
}

function postMessage(store, now) {
  return asyncRoute(async (req, res) => {
    if (!isJsonObject(req.body)) {
      throw invalidBody('The body must be a JSON object');
    }
    const result = await messages.sendMessage({ store, input: req.body, now });
    if (!result.ok) {
      throw validationError(result.validationErrors);
    }
    // Who wrote it stays in the database: the log names the session only
    logger.info('Message sent', { requestId: req.requestId, uid: loggableUid(req.actor.uid), key: result.key });
    res.set('Cache-Control', 'no-store');
    res.status(201).json({ key: result.key });
  });
}

function deleteMessage(store) {
  return asyncRoute(async (req, res) => {
    const key = keyParam(req);
    await messages.removeMessage({ store, key });
    logger.info('Message removed', { requestId: req.requestId, uid: loggableUid(req.actor.uid), key });
    res.status(204).end();
  });
}

/**
 * The messages of the contact form, Firebase ID tokens only:
 * POST /messages (also under /api) with {name, email, phone?, message}:
 *   everybody signed in, guest and kiosk sessions included, sends a
 *   message (201 {key}).
 * GET /messages: admins read them, newest first,
 *   {messages: [{key, name, email, phone?, message, timestamp}]}.
 * DELETE /messages/<key>: admins remove one (204, also if there was none).
 * Errors in the envelope of functions/api/http/errors.js.
 */
function registerMessageRoutes(app, {
  auth = getAuth,
  db = getDatabase,
  authMode,
  sessions,
  store = createRtdbMessageStore({ db }),
  now = Date.now,
} = {}) {
  const authenticate = appAuth({ auth, db, authMode, sessions, now });
  app.get(MESSAGES_PATHS, requestId, authenticate, requireAdmin, getMessages(store));
  app.post(MESSAGES_PATHS, requestId, authenticate,
    jsonBody({ limit: BODY_LIMIT_BYTES }), postMessage(store, now));
  app.delete(MESSAGE_PATHS, requestId, authenticate, requireAdmin, deleteMessage(store));
}

module.exports = { registerMessageRoutes };
