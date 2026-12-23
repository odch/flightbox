'use strict';

const { getAuth } = require('firebase-admin/auth');
const { getDatabase } = require('firebase-admin/database');
const logger = require('firebase-functions/logger');
const { requestId } = require('../../api/http/requestId');
const { authModeOf } = require('../../api/http/authMode');
const { createAppUsers } = require('../../api/appUser');
const { appAuth, requireScope, requireCentralLogin } = require('../../api/http/appAuth');
const { createLoginTokenVerifier, PROFILE_READ_SCOPE, PROFILE_WRITE_SCOPE } = require('../../api/http/loginTokens');
const { asyncRoute } = require('../../api/http/asyncRoute');
const { ApiError } = require('../../api/http/errors');
const { jsonBody, isJsonObject, invalidBody } = require('../../api/http/jsonBody');
const { appConfigOf, profileSyncOf } = require('../domain/appConfig');
const { getOwnProfile } = require('../application/getOwnProfile');
const { updateOwnProfile } = require('../application/updateOwnProfile');
const { createRtdbProfileStore } = require('../adapters/rtdbProfileStore');
const { createRtdbSettings } = require('../adapters/rtdbSettings');

const CONFIG_PATHS = ['/app/config', '/api/app/config'];
const PROFILE_PATHS = ['/app/profile', '/api/app/profile'];

// The same for every caller; changed by a deploy or, the privacy policy's
// link, by an admin (shown within five minutes).
const CONFIG_CACHE_CONTROL = 'public, max-age=300';

// The pilot app's profile: names, a phone number and at most a few dozen
// aircraft.
const PROFILE_BODY_LIMIT_BYTES = 16 * 1024;

const PROFILE_MESSAGES = Object.freeze({
  'shared-session': 'Not available to shared sessions',
});

// Built per request (the settings may change): a config without the
// fields must not break loading the api function, only this route (500,
// logged), before the settings are read.
function configHandler(config, settings, ppr) {
  return asyncRoute(async (req, res) => {
    appConfigOf(config); // a config without the fields fails as such
    const [privacyPolicyUrl, aerodromeStatus] = await Promise.all([
      settings.privacyPolicyUrl(),
      settings.aerodromeStatus(),
    ]);
    const body = appConfigOf(config, { privacyPolicyUrl, aerodromeStatus, ppr });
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

function updateProfileHandler(store, aircraftCategories) {
  return asyncRoute(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!isJsonObject(req.body) || !isJsonObject(req.body.profile)) {
      throw invalidBody('The body must be {profile: {...}}');
    }
    const result = await updateOwnProfile({ store, actor: req.actor, appProfile: req.body.profile, aircraftCategories });
    logger.info('Profile from the pilot app', { requestId: req.requestId, ...result });
    res.status(200).json(result);
  });
}

/**
 * The routes of the pilot app (odch/flightbox-app), also under /api:
 *  - GET /app/config, public: the instance's configuration
 *    (domain/appConfig.js) with the aerodrome's privacy policy link and
 *    `ppr` (null, or its runway choice where the pilot app's PPR routes
 *    exist, functions/ppr/pilotAppRoutes.js);
 *  - GET /app/profile: the caller's own profile, {profile} (null when
 *    there is none; domain/profileView.js), for the Firebase ID token of a
 *    signed-in user (not guest or kiosk: 403 shared-session) and, where the
 *    config sets centralLogin, for access tokens of the central login with
 *    the scope profile:read (the profile of the app user with the token's
 *    verified e-mail);
 *  - PUT /app/profile, body {profile} (the pilot app's profile of the
 *    pilot): takes it over into the profile of the app user with the
 *    token's verified e-mail as the web app's sign-in does, which links
 *    it, also where the sign-in did not take it over before; never
 *    creates one (application/updateOwnProfile.js); {applied} or
 *    {applied: false, reason}. Only for access tokens of the central login
 *    with the scope profile:write: 403 to one without the scope and to a
 *    Firebase ID token (in session mode to a session token of this
 *    instance; a Firebase ID token is 401 there). Only on an instance that
 *    keeps the profile the same as the pilot app (domain/appConfig.js
 *    profileSyncOf, GET /app/config's centralLogin.profileSync): elsewhere
 *    the web app edits the profile itself, there is no such route, and a
 *    PUT gets the 404 of any unknown route.
 * Errors in the envelope of functions/api/http/errors.js.
 */
function registerPilotAppRoutes(app, config, {
  auth = getAuth,
  db = getDatabase,
  authMode = authModeOf(config),
  sessions,
  now,
  profileStore = createRtdbProfileStore({ db, appUsers: createAppUsers({ authMode, auth }) }),
  settings = createRtdbSettings({ db }),
  loginTokens = createLoginTokenVerifier(config.centralLogin),
  ppr = null,
} = {}) {
  const aircraftCategories = Array.isArray(config.aircraftCategories) ? config.aircraftCategories : [];
  const authenticate = appAuth({ auth, db, loginTokens, authMode, sessions, now });
  app.get(CONFIG_PATHS, requestId, configHandler(config, settings, ppr));
  app.get(PROFILE_PATHS, requestId, authenticate, requireScope(PROFILE_READ_SCOPE), profileHandler(profileStore));
  if (profileSyncOf(config)) {
    app.put(PROFILE_PATHS, requestId, authenticate, requireCentralLogin, requireScope(PROFILE_WRITE_SCOPE),
      jsonBody({ limit: PROFILE_BODY_LIMIT_BYTES }), updateProfileHandler(profileStore, aircraftCategories));
  }
}

module.exports = { registerPilotAppRoutes, CONFIG_PATHS, PROFILE_PATHS };
