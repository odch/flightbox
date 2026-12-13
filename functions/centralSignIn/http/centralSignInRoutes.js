'use strict';

const logger = require('firebase-functions/logger');
const { getAuth } = require('firebase-admin/auth');
const { getDatabase } = require('firebase-admin/database');
const { requestId } = require('../../api/http/requestId');
const { asyncRoute } = require('../../api/http/asyncRoute');
const { jsonBody } = require('../../api/http/jsonBody');
const { ApiError } = require('../../api/http/errors');
const { signInRequestOf } = require('../domain/signInRequest');
const { CentralSignInRejected } = require('../domain/errors');
const { signInWithCentralLogin } = require('../application/signInWithCentralLogin');
const { createLoginClient } = require('../adapters/loginClient');
const { createIdTokenVerifier } = require('../adapters/idTokens');
const { createFirebaseUsers } = require('../adapters/firebaseUsers');
const { createAppProfiles } = require('../adapters/appProfiles');
const { createRtdbProfiles } = require('../adapters/rtdbProfiles');

const PATHS = ['/auth/central', '/api/auth/central'];
const BODY_LIMIT_BYTES = 2048;

/**
 * Returns `config` (the generated config's centralSignIn, see
 * tasks/generateServerConfig.js buildCentralSignIn) when it has the four
 * fields (and profileUrl, if any, is a string), else null. The deploy
 * checked it; a broken file disables the route instead of breaking the api
 * function.
 */
function centralSignInConfigOf(config) {
  const fields = ['issuer', 'jwksUri', 'clientId', 'redirectUri'];
  if (config === null || typeof config !== 'object'
    || !fields.every(field => typeof config[field] === 'string' && config[field] !== '')
    || (config.profileUrl !== undefined && (typeof config.profileUrl !== 'string' || config.profileUrl === ''))) {
    return null;
  }
  return config;
}

function createSignIn(config, { auth = getAuth, db = getDatabase, fetchImpl, aircraftCategories = [] } = {}) {
  const login = createLoginClient({ ...config, fetchImpl });
  const idTokens = createIdTokenVerifier({ ...config, fetchImpl });
  const users = createFirebaseUsers({ auth });
  const appProfiles = config.profileUrl ? createAppProfiles({ profileUrl: config.profileUrl, fetchImpl }) : null;
  const profiles = createRtdbProfiles({ db });
  return request => signInWithCentralLogin({
    request,
    login,
    idTokens,
    users,
    appProfiles,
    profiles,
    aircraftCategories,
    // Signed in all the same; the message names the failure, never a token.
    onProfileFailure: error => logger.warn('Central profile not taken over', { reason: error.message }),
  });
}

function signInHandler(signIn) {
  return asyncRoute(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const request = signInRequestOf(req.body);
    if (!request) {
      throw new ApiError('invalid-argument', 'Invalid sign-in request', { reason: 'invalid-body' });
    }
    let token;
    try {
      token = await signIn(request);
    } catch (error) {
      if (error instanceof CentralSignInRejected) {
        // The reason names the check, never the code or a token.
        logger.warn('Central sign-in rejected', { requestId: req.requestId, reason: error.message });
        throw new ApiError('unauthenticated', 'Sign-in failed', { reason: 'sign-in-rejected' });
      }
      throw error;
    }
    res.status(200).json({ token });
  });
}

/**
 * POST /auth/central (also under /api): the web app's silent sign-in
 * through the central login, where the config has centralSignIn. Takes
 * {code, codeVerifier, nonce} (the login's answer and what the web app
 * kept), answers {token}, a Firebase custom token for the pilot with the
 * login's verified address. With centralSignIn.profileUrl the pilot app's
 * profile (name, phone, aircraft) becomes this user's profile on the way.
 * 400 for a malformed body, 401 when the login
 * refuses or its answer does not hold, 500 when it cannot be reached.
 * Errors in the envelope of functions/api/http/errors.js.
 */
function registerCentralSignInRoutes(app, projectConfig, options = {}) {
  const config = centralSignInConfigOf(projectConfig.centralSignIn);
  if (!config) {
    if (projectConfig.centralSignIn !== undefined) {
      logger.error('Invalid centralSignIn config, silent sign-in disabled');
    }
    return false;
  }
  const aircraftCategories = Array.isArray(projectConfig.aircraftCategories) ? projectConfig.aircraftCategories : [];
  const signIn = options.signIn || createSignIn(config, { aircraftCategories, ...options });
  app.post(PATHS, requestId, jsonBody({ limit: BODY_LIMIT_BYTES }), signInHandler(signIn));
  return true;
}

module.exports = { registerCentralSignInRoutes, centralSignInConfigOf, PATHS };
