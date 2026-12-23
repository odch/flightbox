'use strict';

const { getAuth } = require('firebase-admin/auth');
const { getDatabase } = require('firebase-admin/database');
const logger = require('firebase-functions/logger');
const { ApiError, sendError } = require('./errors');
const { LoginTokenRejected } = require('./loginTokens');
const { AUTH_MODES, requireAuthMode } = require('./authMode');
const { authenticateSession } = require('./sessionAuthentication');
const { bearerToken } = require('./bearerToken');
const { createRtdbSessionStore } = require('../../sessions/adapters/rtdbSessionStore');

// Shared sessions sign in with a fixed uid (functions/auth/modes).
const GUEST_UID = 'guest';
const KIOSK_UID = 'kiosk';

// Callers with a token of the central login get this uid prefix, so they
// can never collide with a Firebase uid (no ':' in those), e.g. the admin
// lookup or the guest and kiosk uids.
const LOGIN_UID_PREFIX = 'login:';

// Characters that are not allowed in a Realtime Database key.
const INVALID_KEY_CHARS = /[.#$[\]/]/;

// Codes with which verifyIdToken rejects the token itself (malformed or
// forged, expired, revoked, disabled or deleted user). Every other error,
// e.g. auth/quota-exceeded or auth/insufficient-permission of the
// revocation lookup, is our problem and not the caller's.
const TOKEN_REJECTION_CODES = new Set([
  'auth/argument-error',
  'auth/id-token-expired',
  'auth/id-token-revoked',
  'auth/user-disabled',
  'auth/user-not-found',
]);

// firebase-admin also reports a failure to fetch Google's signing keys as
// auth/argument-error. Its message then starts with "Error fetching ..."
// (bad response) or "Error while making request: ..." (network failure).
const KEY_FETCH_FAILURE = /^Error (fetching|while making request)/;

function isKeyFetchFailure(error) {
  return (
    error.code === 'auth/argument-error' &&
    KEY_FETCH_FAILURE.test(String(error.message))
  );
}

function isTokenRejection(error) {
  return (
    Boolean(error) &&
    TOKEN_REJECTION_CODES.has(error.code) &&
    !isKeyFetchFailure(error)
  );
}

// An admin: /admins/<uid> === true.
async function isAdmin(db, uid) {
  if (!uid || INVALID_KEY_CHARS.test(uid)) {
    return false;
  }
  const snapshot = await db.ref(`/admins/${uid}`).once('value');
  return snapshot.val() === true;
}

async function resolveActor(decodedToken, db) {
  const { uid } = decodedToken;
  return {
    uid,
    email: typeof decodedToken.email === 'string' ? decodedToken.email : null,
    // Whether Firebase knows the address as proven (a sign-in with an
    // e-mail code proves it). The read access list counts only proven
    // ones: an address set otherwise, e.g. on an account registered with
    // a password through the public API key, may be anybody's.
    emailVerified: decodedToken.email_verified === true,
    isAdmin: await isAdmin(db, uid),
    isGuest: uid === GUEST_UID,
    isKiosk: uid === KIOSK_UID,
  };
}

// A pilot with a token of the central login (loginTokens.js). Never an
// admin for writes: admin rights stay with the Firebase accounts of this
// instance (reading resolves the app user of the e-mail, see
// domain/readAccess.js). `scopes`: what the token allows
// (movements:write, movements:read, profile:read, profile:write, ppr:read,
// ppr:write); Firebase actors have none, the app may do everything its user may.
function loginActor({ sub, email, scopes = [] }) {
  return {
    uid: `${LOGIN_UID_PREFIX}${sub}`,
    email,
    // loginTokens.js accepts only tokens with a verified address
    emailVerified: true,
    isAdmin: false,
    isGuest: false,
    isKiosk: false,
    scopes: Object.freeze([...scopes]),
  };
}

/**
 * Middleware after appAuth: a caller whose token carries scopes (the central
 * login) needs `scope`, otherwise 403 (reason insufficient-scope).
 */
function requireScope(scope) {
  return (req, res, next) => {
    const { scopes } = req.actor || {};
    if (Array.isArray(scopes) && !scopes.includes(scope)) {
      return sendError(req, res, new ApiError('permission-denied', `The token does not allow ${scope}`, {
        reason: 'insufficient-scope',
      }));
    }
    return next();
  };
}

/**
 * Middleware after appAuth: only callers with an access token of the
 * central login (uid login:<account id>), for routes of the pilot app
 * alone; Firebase ID tokens of the web app (also guest and kiosk) get 403
 * (reason central-login-required).
 */
function requireCentralLogin(req, res, next) {
  const { uid } = req.actor || {};
  if (typeof uid !== 'string' || !uid.startsWith(LOGIN_UID_PREFIX)) {
    return sendError(req, res, new ApiError('permission-denied', 'Only for the pilot app', {
      reason: 'central-login-required',
    }));
  }
  return next();
}

/**
 * Middleware after appAuth: only admins (/admins/<uid> === true, never a
 * token of the central login), otherwise 403 (reason admin-required).
 */
function requireAdmin(req, res, next) {
  if (!req.actor || req.actor.isAdmin !== true) {
    return sendError(req, res, new ApiError('permission-denied', 'Admins only', {
      reason: 'admin-required',
    }));
  }
  return next();
}

function rejectUnauthenticated(req, res, message) {
  res.set('WWW-Authenticate', 'Bearer');
  sendError(req, res, new ApiError('unauthenticated', message));
}

async function verifyToken(auth, idToken) {
  try {
    return { decoded: await auth.verifyIdToken(idToken, true) };
  } catch (error) {
    if (isTokenRejection(error)) {
      return { rejection: error.code };
    }
    throw error;
  }
}

async function authenticateLoginToken(req, res, next, loginTokens, token) {
  let identity;
  try {
    identity = await loginTokens.verify(token);
  } catch (error) {
    if (error instanceof LoginTokenRejected) {
      logger.info('Login token rejected', {
        requestId: req.requestId,
        reason: error.message,
      });
      return rejectUnauthenticated(req, res, 'Invalid or expired token');
    }
    return sendError(req, res, error);
  }
  req.actor = loginActor(identity);
  return next();
}

// The actor of an instance session (session mode): a personal session
// is the pilot of its verified e-mail, uid = its e-mail key
// (../sessionIdentity.js), admin by /admins/<e-mail key>; guest and kiosk
// keep their fixed uids. No scopes: like a Firebase actor, the web app
// may do everything its user may.
async function sessionActor({ uid, email, emailVerified }, db) {
  return {
    uid,
    email,
    emailVerified,
    isAdmin: await isAdmin(db, uid),
    isGuest: uid === GUEST_UID,
    isKiosk: uid === KIOSK_UID,
  };
}

// Firebase mode: the caller's Firebase ID token, as always.
function firebaseAuthenticator(auth, db) {
  return async (req, res, next, idToken) => {
    let actor;
    try {
      const { decoded, rejection } = await verifyToken(auth(), idToken);
      if (rejection) {
        logger.info('ID token rejected', {
          requestId: req.requestId,
          reason: rejection,
        });
        return rejectUnauthenticated(req, res, 'Invalid or expired ID token');
      }
      actor = await resolveActor(decoded, db());
    } catch (error) {
      return sendError(req, res, error);
    }

    req.actor = actor;
    return next();
  };
}

// Session mode: a session token of this instance (functions/sessions),
// anything else is refused; Firebase Authentication is never asked. Logs
// name neither the token nor its session key.
function sessionAuthenticator(sessions, now, db) {
  return async (req, res, next, token) => {
    const onWarning = (error) => {
      logger.warn('Session not updated', { requestId: req.requestId, error });
    };
    let actor;
    let session;
    try {
      const result = await authenticateSession({ sessions, now, token, onWarning });
      const { identity, rejected } = result;
      if (rejected) {
        logger.info('Session token rejected', { requestId: req.requestId, reason: rejected });
        return rejectUnauthenticated(req, res, 'Invalid or expired token');
      }
      actor = await sessionActor(identity, db());
      session = result.session;
    } catch (error) {
      // An outage of the store (a loggableStoreError, without keys) or of
      // the admin lookup is no sign-out
      return sendError(req, res, error);
    }

    req.actor = actor;
    req.instanceSession = Object.freeze({ ...session });
    return next();
  };
}

/**
 * Middleware for routes the web app calls with its token
 * (`Authorization: Bearer <token>`). How it authenticates follows
 * `authMode` (authMode.js; required: the composition decides it once from
 * the project config, see functions/api/index.js; never per request):
 *
 * - 'firebase': the user's Firebase ID token. Revoked tokens and disabled
 *   users are rejected (checkRevoked).
 * - 'session' (firebaseAuth: false): a session token of this instance,
 *   verified with functions/sessions verifySession against `sessions`
 *   (default: the Realtime Database store on `db`) at `now()`. Anything
 *   else, a valid Firebase ID token included, is refused, and `auth` is
 *   never used. A personal session's actor has the uid of its e-mail key
 *   (../sessionIdentity.js); guest and kiosk keep 'guest' and 'kiosk'.
 *
 * On success req.actor is
 * {uid, email|null, emailVerified, isAdmin, isGuest, isKiosk}; in session
 * mode req.instanceSession is {kind, expiresAt, absoluteExpiresAt} of the
 * verified session (the times in ms, after this use), which GET
 * /users/me/session tells the web app (functions/account). A missing or
 * rejected token is answered 401 in the error envelope; infrastructure faults
 * (signing keys, revocation lookup or session store unavailable, failed
 * admin lookup) are logged and answered 500, so an outage does not look
 * like a sign-out.
 *
 * With `loginTokens` (createLoginTokenVerifier of loginTokens.js, only where
 * the project config sets centralLogin), access tokens of the central login
 * are accepted as well, in both modes: the actor is then the pilot with the
 * token's verified e-mail, uid "login:<account id>", never an admin.
 */
function appAuth({
  auth = getAuth,
  db = getDatabase,
  loginTokens = null,
  authMode,
  sessions = createRtdbSessionStore({ db }),
  now = Date.now,
} = {}) {
  requireAuthMode(authMode, 'appAuth');
  const authenticate = authMode === AUTH_MODES.SESSION
    ? sessionAuthenticator(sessions, now, db)
    : firebaseAuthenticator(auth, db);
  return async (req, res, next) => {
    const token = bearerToken(req.get('Authorization'));
    if (!token) {
      return rejectUnauthenticated(req, res, 'Authentication required');
    }
    if (loginTokens && loginTokens.isLoginToken(token)) {
      return authenticateLoginToken(req, res, next, loginTokens, token);
    }
    return authenticate(req, res, next, token);
  };
}

module.exports = {
  isAdmin,
  appAuth,
  requireScope,
  requireCentralLogin,
  requireAdmin,
  resolveActor,
  loginActor,
  bearerToken,
  GUEST_UID,
  KIOSK_UID,
  LOGIN_UID_PREFIX,
};
