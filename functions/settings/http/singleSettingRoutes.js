'use strict';

const logger = require('firebase-functions/logger');
const { requireAdmin } = require('../../api/http/appAuth');
const { asyncRoute } = require('../../api/http/asyncRoute');
const { validationError } = require('../../api/http/errors');
const { jsonBody, isJsonObject, invalidBody } = require('../../api/http/jsonBody');
const { READERS, SINGLE_SETTINGS, settingValueOf } = require('../domain/singleSettings');
const { loggableUid } = require('../../api/sessionIdentity');

// A value is a URL, a number, a flag or a token: well below 4 KB in JSON
const BODY_LIMIT_BYTES = 4 * 1024;

const pathsOf = setting => [`/settings/${setting.name}`, `/api/settings/${setting.name}`];

function sendValue(res, value) {
  res.set('Cache-Control', 'no-store');
  res.status(200).json({ value });
}

function getSetting(setting, store) {
  return asyncRoute(async (req, res) => {
    sendValue(res, setting.fromStore(await store.load(setting.node)));
  });
}

function putSetting(setting, store) {
  return asyncRoute(async (req, res) => {
    if (!isJsonObject(req.body)) {
      throw invalidBody('The body must be a JSON object');
    }
    const { value, validationErrors } = settingValueOf(setting, req.body);
    if (validationErrors) {
      throw validationError(validationErrors);
    }
    await store.save(setting.node, value);
    // Without the value: some are personal or secret
    logger.info('Setting saved', { requestId: req.requestId, uid: loggableUid(req.actor.uid), setting: setting.name });
    sendValue(res, setting.fromStore(value));
  });
}

// Who may read: nobody signs in for a public value
function readersOf(setting, authenticate) {
  switch (setting.read) {
    case READERS.PUBLIC:
      return [];
    case READERS.SIGNED_IN:
      return [authenticate];
    default:
      return [authenticate, requireAdmin];
  }
}

/**
 * The settings with one value each (domain/singleSettings.js), all
 * answering {value} (null when unset):
 * GET /settings/<name> (also under /api): for the readers of the setting.
 * PUT /settings/<name> with {value}: admins set it (null removes it);
 * the answer is the stored value, as GET gives it.
 * Errors in the envelope of functions/api/http/errors.js.
 */
function registerSingleSettingRoutes(app, { authenticate, requestId, store }) {
  for (const setting of SINGLE_SETTINGS) {
    const paths = pathsOf(setting);
    app.get(paths, requestId, ...readersOf(setting, authenticate), getSetting(setting, store));
    if (setting.inputOf) {
      app.put(paths, requestId, authenticate, requireAdmin,
        jsonBody({ limit: BODY_LIMIT_BYTES }), putSetting(setting, store));
    }
  }
}

module.exports = { registerSingleSettingRoutes };
