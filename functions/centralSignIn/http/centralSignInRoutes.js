'use strict';

const logger = require('firebase-functions/logger');
const { getAuth } = require('firebase-admin/auth');
const { getDatabase } = require('firebase-admin/database');
const { requestId } = require('../../api/http/requestId');
const { asyncRoute } = require('../../api/http/asyncRoute');
const { jsonBody } = require('../../api/http/jsonBody');
const { ApiError } = require('../../api/http/errors');
const { AUTH_MODES, authModeOf } = require('../../api/http/authMode');
const { sessionAnswerOf } = require('../../sessions/http/sessionAnswer');
const { appAuth } = require('../../api/http/appAuth');
const { validateCentralLogin } = require('../../api/http/centralLoginConfig');
const { centralSignInConfigOf, takesAppProfile } = require('./centralSignInConfig');
const { signInRequestOf } = require('../domain/signInRequest');
const { signInTokenRequestOf, MAX_LENGTH: MAX_TOKEN_LENGTH } = require('../domain/signInTokenRequest');
const { CentralSignInRejected } = require('../domain/errors');
const { signInWithCentralLogin } = require('../application/signInWithCentralLogin');
const { signInWithAppToken } = require('../application/signInWithAppToken');
const { takeOverAppProfile } = require('../application/takeOverAppProfile');
const { createSignInTokenVerifier } = require('../adapters/signInTokens');
const { createProfileTokenVerifier } = require('../adapters/profileTokens');
const { createUsedSignInTokens } = require('../adapters/usedSignInTokens');
const { createLoginClient } = require('../adapters/loginClient');
const { createIdTokenVerifier } = require('../adapters/idTokens');
const { createFirebaseUsers } = require('../adapters/firebaseUsers');
const { createSessionIssuer } = require('../adapters/sessionIssuer');
const { createAppProfiles } = require('../adapters/appProfiles');
const { createRtdbProfiles } = require('../adapters/rtdbProfiles');
const { loggableUid } = require('../../api/sessionIdentity');
const { createInstanceSessions } = require('../../sessions');
const { createRtdbSessionStore } = require('../../sessions/adapters/rtdbSessionStore');

const PATHS = ['/auth/central', '/api/auth/central'];
const TOKEN_PATHS = ['/auth/central/token', '/api/auth/central/token'];
const PROFILE_PATHS = ['/auth/central/profile', '/api/auth/central/profile'];
const BODY_LIMIT_BYTES = 2048;
const TOKEN_BODY_LIMIT_BYTES = MAX_TOKEN_LENGTH + 64;

/**
 * The sign-in port of the auth mode (application/signInAccount.js), chosen
 * once where the routes are registered: {issuer} in session mode
 * (firebaseAuth: false; personal instance sessions in `sessions`, the
 * session store), else {users} (Firebase Authentication through `auth`).
 * Neither touches its backend before a sign-in.
 */
function signInPortOf({ authMode, auth = getAuth, sessions }) {
  if (authMode === AUTH_MODES.SESSION) {
    return { issuer: createSessionIssuer({ issue: createInstanceSessions({ store: sessions }).issue }) };
  }
  return { users: createFirebaseUsers({ auth }) };
}

// What the client gets for the credential of a sign-in, by the mode: a
// Firebase custom token as {token}; an instance session ({token,
// session}) as the session answer, without a `token` key
// (sessions/http/sessionAnswer.js).
const answerOfMode = authMode => (authMode === AUTH_MODES.SESSION ? sessionAnswerOf : token => ({ token }));

function createSignIn(config, { db = getDatabase, fetchImpl, aircraftCategories = [], signInPort } = {}) {
  const login = createLoginClient({ ...config, fetchImpl });
  const idTokens = createIdTokenVerifier({ ...config, fetchImpl });
  const appProfiles = config.profileUrl ? createAppProfiles({ profileUrl: config.profileUrl, fetchImpl }) : null;
  const profiles = createRtdbProfiles({ db });
  return request => signInWithCentralLogin({
    request,
    login,
    idTokens,
    ...signInPort,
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

function createTokenSignIn(config, { db = getDatabase, fetchImpl, signInPort } = {}) {
  const tokens = createSignInTokenVerifier({ ...config, ...(fetchImpl ? { fetchImpl } : {}) });
  const usedTokens = createUsedSignInTokens({ db });
  return async request => {
    const { token, sub } = await signInWithAppToken({
      request,
      tokens,
      usedTokens,
      ...signInPort,
      onCleanupFailure: error => logger.warn('Used sign-in tokens not cleaned up', { reason: error.message }),
    });
    // The account, never the token or the address.
    logger.info('Signed in with a sign-in token of the pilot app', { sub });
    return token;
  };
}

function createProfileTakeOver(config, loginConfig, { db = getDatabase, fetchImpl, aircraftCategories = [] } = {}) {
  const profileTokens = createProfileTokenVerifier({
    issuer: loginConfig.issuer,
    jwksUri: loginConfig.jwksUri,
    profileUrl: config.profileUrl,
    ...(fetchImpl ? { fetchImpl } : {}),
  });
  const login = createLoginClient({ ...config, fetchImpl });
  const idTokens = createIdTokenVerifier({ ...config, fetchImpl });
  const appProfiles = createAppProfiles({ profileUrl: config.profileUrl, ...(fetchImpl ? { fetchImpl } : {}) });
  const profiles = createRtdbProfiles({ db });
  return (request, session) => takeOverAppProfile({
    request,
    session,
    profileTokens,
    login,
    idTokens,
    appProfiles,
    profiles,
    aircraftCategories,
  });
}

// Why nothing was taken over (takeOverAppProfile), for the log
const NOT_TAKEN_OVER = Object.freeze({
  'no-profile': 'Pilot app has no profile to take over',
  'not-empty': 'Profile not taken over from the pilot app: not empty here meanwhile',
});

function profileHandler(takeOver) {
  return asyncRoute(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const { actor } = req;
    if (!actor || actor.isGuest || actor.isKiosk) {
      throw new ApiError('permission-denied', 'Personal sessions only', { reason: 'personal-session-required' });
    }
    const request = signInTokenRequestOf(req.body) || signInRequestOf(req.body);
    if (!request) {
      throw new ApiError('invalid-argument', 'Invalid profile request', { reason: 'invalid-body' });
    }
    let result;
    try {
      result = await takeOver(request, { uid: actor.uid, email: actor.email, emailVerified: actor.emailVerified });
    } catch (error) {
      if (error instanceof CentralSignInRejected) {
        // The reason names the check, never the token, the code or an address.
        logger.warn('Profile token rejected', { requestId: req.requestId, reason: error.message });
        throw new ApiError('permission-denied', 'Profile not taken over', { reason: 'profile-token-rejected' });
      }
      throw error;
    }
    logger.info(result.applied ? 'Profile taken over from the pilot app' : NOT_TAKEN_OVER[result.reason], {
      requestId: req.requestId,
      uid: loggableUid(actor.uid),
    });
    res.status(200).json(result);
  });
}

// `answerOf(credential)`: the answer body (answerOfMode)
function signInHandler(signIn, requestOf, answerOf) {
  return asyncRoute(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const request = requestOf(req.body);
    if (!request) {
      throw new ApiError('invalid-argument', 'Invalid sign-in request', { reason: 'invalid-body' });
    }
    let credential;
    try {
      credential = await signIn(request);
    } catch (error) {
      if (error instanceof CentralSignInRejected) {
        // The reason names the check, never the code or a token.
        logger.warn('Central sign-in rejected', { requestId: req.requestId, reason: error.message });
        throw new ApiError('unauthenticated', 'Sign-in failed', { reason: 'sign-in-rejected' });
      }
      throw error;
    }
    res.status(200).json(answerOf(credential));
  });
}

/**
 * POST /auth/central (also under /api): the web app's silent sign-in
 * through the central login, where the config has centralSignIn. Takes
 * {code, codeVerifier, nonce} (the login's answer and what the web app
 * kept), answers {token}, a Firebase custom token for the pilot with the
 * login's verified address. Under firebaseAuth: false (session mode) it
 * issues a personal instance session (functions/sessions) instead and
 * answers {sessionToken, expiresAt, absoluteExpiresAt, kind}
 * (sessions/http/sessionAnswer.js), without Firebase Authentication. Never
 * cached. With centralSignIn.profileUrl the pilot app's profile (name,
 * phone, aircraft) becomes this user's profile on the way (under
 * /profiles/<e-mail key> in session mode), after the sign-in itself.
 * 400 for a malformed body, 401 when the login
 * refuses or its answer does not hold, 500 when it cannot be reached.
 * Errors in the envelope of functions/api/http/errors.js.
 *
 * POST /auth/central/token (also under /api), where centralLogin is valid
 * too: the pilot app's "Flightbox … öffnen" ({token}, a sign-in token the
 * pilot app got from the login for this instance, see
 * adapters/signInTokens.js), answers {token}, a Firebase custom token for
 * the pilot with the token's verified address, or in session mode the
 * session answer as above. Each token signs in once.
 * 400 for a malformed body, 401 for a token that is not such a token, has
 * expired or was used, 500 when the login's keys or the database cannot be
 * reached.
 *
 * POST /auth/central/profile (also under /api), where centralLogin is valid
 * and centralSignIn has a profileUrl (centralSignInConfig.js
 * takesAppProfile): the pilot app's profile becomes the profile of the
 * pilot signed in here, as with the silent sign-in
 * (application/takeOverAppProfile.js). With the session's Firebase ID token
 * or, in session mode, its session token (`Authorization: Bearer`), the web
 * app sends either {token}, the profile token of the pilot app's link
 * (adapters/profileTokens.js), or {code, codeVerifier, nonce}, the login's
 * answer to its request in the background, as POST /auth/central takes it,
 * where the profile here is empty (GET /users/me/session
 * centralProfileWanted, functions/account). Signs no one in. Answers
 * {applied: true} or {applied: false, reason}: 'no-profile' (no usable
 * profile in the pilot app), or with a code 'not-empty' (something saved
 * here meanwhile, which stays). 401 without a valid session, 403 for guest and
 * kiosk sessions and where token or code do not hold, have expired or are
 * for another address than the session's, 400 for a malformed body, 500
 * when the login, the pilot app or the database fail.
 *
 * `options`: {authMode, sessions, auth, db, fetchImpl, now} of the
 * composition (functions/api/index.js decides the mode once); without
 * authMode the project config's (authModeOf). The sign-in port of the
 * mode is chosen here, once (signInPortOf); signIn, tokenSignIn and
 * profileTakeOver may be injected (specs).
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
  const authMode = options.authMode || authModeOf(projectConfig);
  const db = options.db || getDatabase;
  const sessions = options.sessions || createRtdbSessionStore({ db });
  const signInPort = signInPortOf({ authMode, auth: options.auth, sessions });
  const answerOf = answerOfMode(authMode);
  const signIn = options.signIn || createSignIn(config, { aircraftCategories, ...options, signInPort });
  app.post(PATHS, requestId, jsonBody({ limit: BODY_LIMIT_BYTES }), signInHandler(signIn, signInRequestOf, answerOf));
  const loginConfig = centralLoginConfigOf(projectConfig.centralLogin);
  if (loginConfig) {
    const tokenSignIn = options.tokenSignIn || createTokenSignIn(loginConfig, { ...options, signInPort });
    app.post(TOKEN_PATHS, requestId, jsonBody({ limit: TOKEN_BODY_LIMIT_BYTES }),
      signInHandler(tokenSignIn, signInTokenRequestOf, answerOf));
    if (takesAppProfile(projectConfig)) {
      const takeOver = options.profileTakeOver || createProfileTakeOver(config, loginConfig, { aircraftCategories, ...options });
      const authenticate = appAuth({
        ...(options.auth ? { auth: options.auth } : {}),
        ...(options.db ? { db: options.db } : {}),
        sessions,
        ...(options.now ? { now: options.now } : {}),
        authMode,
      });
      app.post(PROFILE_PATHS, requestId, authenticate, jsonBody({ limit: TOKEN_BODY_LIMIT_BYTES }), profileHandler(takeOver));
    }
  }
  return true;
}

module.exports = { registerCentralSignInRoutes, centralSignInConfigOf, PATHS, TOKEN_PATHS, PROFILE_PATHS };
