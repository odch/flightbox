'use strict';

const { getAuth } = require('firebase-admin/auth');
const { getDatabase } = require('firebase-admin/database');
const logger = require('firebase-functions/logger');
const { requestId } = require('../../api/http/requestId');
const { appAuth, requireAdmin } = require('../../api/http/appAuth');
const { asyncRoute } = require('../../api/http/asyncRoute');
const { validationError } = require('../../api/http/errors');
const { jsonBody, isJsonObject, invalidBody } = require('../../api/http/jsonBody');
const { helpTextOf, helpTextFromStore } = require('../domain/helpText');
const { createRtdbHelpTextStore } = require('../adapters/rtdbHelpTextStore');
const { createRtdbReadAccessStore } = require('../adapters/rtdbReadAccessStore');
const { createRtdbSettingStore } = require('../adapters/rtdbSettingStore');
const { registerReadAccessRoutes } = require('./readAccessRoutes');
const { registerSingleSettingRoutes } = require('./singleSettingRoutes');
const { registerSettingListRoutes } = require('./settingListRoutes');
const { registerPrivacyPolicyRoutes } = require('./privacyPolicyRoutes');
const { loggableUid } = require('../../api/sessionIdentity');

const HELP_TEXT_PATHS = ['/settings/help-text', '/api/settings/help-text'];

// The text has at most 2000 characters: a few KB, even with every character
// escaped in JSON.
const BODY_LIMIT_BYTES = 16 * 1024;

function getHelpText(store) {
  return asyncRoute(async (req, res) => {
    const text = helpTextFromStore(await store.loadHelpText());
    res.set('Cache-Control', 'no-store');
    res.status(200).json({ text });
  });
}

function putHelpText(store) {
  return asyncRoute(async (req, res) => {
    if (!isJsonObject(req.body)) {
      throw invalidBody('The body must be a JSON object');
    }
    const { text, validationErrors } = helpTextOf(req.body);
    if (validationErrors) {
      throw validationError(validationErrors);
    }
    await store.saveHelpText(text);
    logger.info(text === null ? 'Help text removed' : 'Help text saved', {
      requestId: req.requestId,
      uid: loggableUid(req.actor.uid),
    });
    res.set('Cache-Control', 'no-store');
    res.status(200).json({ text });
  });
}

/**
 * GET /settings/help-text (also under /api): the text at the top of the help
 * page, {text: string|null}, for every signed-in user, guest and kiosk
 * sessions included. PUT /settings/help-text with {text}: admins set the
 * text (at most 2000 characters, trimmed) or remove it (null or an empty
 * text); the answer is the stored text, as GET gives it. Also the list of
 * the logins with read access (readAccessRoutes.js), the settings with one
 * value (singleSettingRoutes.js), the lists among the settings
 * (settingListRoutes.js) and, where the app's address is known (`appUrl`),
 * the privacy policy Flightbox builds (privacyPolicyRoutes.js). Firebase ID tokens only. Errors in the envelope
 * of functions/api/http/errors.js.
 */
function registerSettingsRoutes(app, {
  auth = getAuth,
  db = getDatabase,
  authMode,
  sessions,
  now,
  appUrl,
  pprEnabled = false,
  helpTextStore = createRtdbHelpTextStore({ db }),
  readAccessStore = createRtdbReadAccessStore({ db }),
  settingStore = createRtdbSettingStore({ db }),
} = {}) {
  const authenticate = appAuth({ auth, db, authMode, sessions, now });
  app.get(HELP_TEXT_PATHS, requestId, authenticate, getHelpText(helpTextStore));
  app.put(HELP_TEXT_PATHS, requestId, authenticate, requireAdmin,
    jsonBody({ limit: BODY_LIMIT_BYTES }), putHelpText(helpTextStore));
  registerReadAccessRoutes(app, { authenticate, requestId, store: readAccessStore });
  registerSingleSettingRoutes(app, { authenticate, requestId, store: settingStore });
  registerSettingListRoutes(app, { authenticate, requestId, store: settingStore });
  if (typeof appUrl === 'string') {
    registerPrivacyPolicyRoutes(app, { authenticate, requestId, store: settingStore, appUrl, pprEnabled, now });
  }
}

module.exports = { registerSettingsRoutes, HELP_TEXT_PATHS };
