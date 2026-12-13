'use strict';

const { getAuth } = require('firebase-admin/auth');
const { getDatabase } = require('firebase-admin/database');
const { requestId } = require('../../api/http/requestId');
const { appAuth, requireScope } = require('../../api/http/appAuth');
const { createLoginTokenVerifier, PROFILE_READ_SCOPE } = require('../../api/http/loginTokens');
const { asyncRoute } = require('../../api/http/asyncRoute');
const { ApiError } = require('../../api/http/errors');
const { appConfigOf } = require('../domain/appConfig');
const { getOwnProfile } = require('../application/getOwnProfile');
const { createRtdbProfileStore } = require('../adapters/rtdbProfileStore');
const { createRtdbSettings } = require('../adapters/rtdbSettings');

const CONFIG_PATHS = ['/app/config', '/api/app/config'];
const PROFILE_PATHS = ['/app/profile', '/api/app/profile'];

// The same for every caller; changed by a deploy or, the privacy policy's
// link, by an admin (shown within five minutes).
const CONFIG_CACHE_CONTROL = 'public, max-age=300';

const PROFILE_MESSAGES = Object.freeze({
  'shared-session': 'Not available to shared sessions',
});

// Built per request (the settings may change): a config without the
// fields must not break loading the api function, only this route (500,
// logged), before the settings are read.
function configHandler(config, settings) {
  return asyncRoute(async (req, res) => {
    appConfigOf(config); // a config without the fields fails as such
    const body = appConfigOf(config, { privacyPolicyUrl: await settings.privacyPolicyUrl() });
    res.set('Cache-Control', CONFIG_CACHE_CONTROL);
    res.status(200).json(body);
  });
}

function profileHandler(store) {
  return asyncRoute(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const result = await getOwnProfile({ store, actor: req.actor });
    if (!result.ok) {
      throw new ApiError(result.code, PROFILE_MESSAGES[result.reason], { reason: result.reason });
    }
    res.status(200).json({ profile: result.profile });
  });
}

/**
 * The routes of the pilot app (odch/flightbox-app), also under /api:
 *  - GET /app/config, public: the instance's configuration
 *    (domain/appConfig.js) with the aerodrome's privacy policy link;
 *  - GET /app/profile: the caller's own profile, {profile} (null when
 *    there is none; domain/profileView.js), for the Firebase ID token of a
 *    signed-in user (not guest or kiosk: 403 shared-session) and, where the
 *    config sets centralLogin, for access tokens of the central login with
 *    the scope profile:read (the profile of the app user with the token's
 *    verified e-mail).
 * Errors in the envelope of functions/api/http/errors.js.
 */
function registerPilotAppRoutes(app, config, {
  auth = getAuth,
  db = getDatabase,
  profileStore = createRtdbProfileStore({ db, auth }),
  settings = createRtdbSettings({ db }),
  loginTokens = createLoginTokenVerifier(config.centralLogin),
} = {}) {
  app.get(CONFIG_PATHS, requestId, configHandler(config, settings));
  app.get(PROFILE_PATHS, requestId, appAuth({ auth, db, loginTokens }), requireScope(PROFILE_READ_SCOPE),
    profileHandler(profileStore));
}

module.exports = { registerPilotAppRoutes, CONFIG_PATHS, PROFILE_PATHS };
