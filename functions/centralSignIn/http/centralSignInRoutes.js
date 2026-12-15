'use strict';

const logger = require('firebase-functions/logger');
const { getAuth } = require('firebase-admin/auth');
const { getDatabase } = require('firebase-admin/database');
const { requestId } = require('../../api/http/requestId');
const { asyncRoute } = require('../../api/http/asyncRoute');
const { jsonBody } = require('../../api/http/jsonBody');
const { ApiError } = require('../../api/http/errors');
const { validateCentralLogin } = require('../../api/http/centralLoginConfig');
const { signInRequestOf } = require('../domain/signInRequest');
const { signInTokenRequestOf, MAX_LENGTH: MAX_TOKEN_LENGTH } = require('../domain/signInTokenRequest');
const { CentralSignInRejected } = require('../domain/errors');
const { signInWithCentralLogin } = require('../application/signInWithCentralLogin');
const { signInWithAppToken } = require('../application/signInWithAppToken');
const { createSignInTokenVerifier } = require('../adapters/signInTokens');
const { createUsedSignInTokens } = require('../adapters/usedSignInTokens');
const { createLoginClient } = require('../adapters/loginClient');
const { createIdTokenVerifier } = require('../adapters/idTokens');
const { createFirebaseUsers } = require('../adapters/firebaseUsers');
const { createAppProfiles } = require('../adapters/appProfiles');
const { createRtdbProfiles } = require('../adapters/rtdbProfiles');

const PATHS = ['/auth/central', '/api/auth/central'];
const TOKEN_PATHS = ['/auth/central/token', '/api/auth/central/token'];
const BODY_LIMIT_BYTES = 2048;
const TOKEN_BODY_LIMIT_BYTES = MAX_TOKEN_LENGTH + 64;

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

/**
 * The centralLogin config ({issuer, jwksUri, audience}, from the generated
 * config) when it is valid, else null (logged): the sign-in tokens of the
 * pilot app are for its audience.
 */
function centralLoginConfigOf(config) {
  if (config === undefined || config === null) {
    return null;
  }
  try {
    const { issuer, jwksUri, audience } = validateCentralLogin(config);
    return { issuer, jwksUri, audience };
  } catch (error) {
    logger.error(`Invalid centralLogin config, sign-in tokens disabled: ${error.message}`);
    return null;
  }
}

function createTokenSignIn(config, { auth = getAuth, db = getDatabase, fetchImpl } = {}) {
  const tokens = createSignInTokenVerifier({ ...config, ...(fetchImpl ? { fetchImpl } : {}) });
  const usedTokens = createUsedSignInTokens({ db });
  const users = createFirebaseUsers({ auth });
  return async request => {
    const { token, sub } = await signInWithAppToken({
      request,
      tokens,
      usedTokens,
      users,
      onCleanupFailure: error => logger.warn('Used sign-in tokens not cleaned up', { reason: error.message }),
    });
    // The account, never the token or the address.
    logger.info('Signed in with a sign-in token of the pilot app', { sub });
    return token;
  };
}

function signInHandler(signIn, requestOf = signInRequestOf) {
  return asyncRoute(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const request = requestOf(req.body);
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
 *
 * POST /auth/central/token (also under /api), where centralLogin is valid
 * too: the pilot app's "Flightbox … öffnen" ({token}, a sign-in token the
 * pilot app got from the login for this instance, see
 * adapters/signInTokens.js), answers {token}, a Firebase custom token for
 * the pilot with the token's verified address. Each token signs in once.
 * 400 for a malformed body, 401 for a token that is not such a token, has
 * expired or was used, 500 when the login's keys or the database cannot be
 * reached.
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
  const loginConfig = centralLoginConfigOf(projectConfig.centralLogin);
  if (loginConfig) {
    const tokenSignIn = options.tokenSignIn || createTokenSignIn(loginConfig, options);
    app.post(TOKEN_PATHS, requestId, jsonBody({ limit: TOKEN_BODY_LIMIT_BYTES }),
      signInHandler(tokenSignIn, signInTokenRequestOf));
  }
  return true;
}

module.exports = { registerCentralSignInRoutes, centralSignInConfigOf, PATHS, TOKEN_PATHS };
