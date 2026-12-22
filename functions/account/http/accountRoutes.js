'use strict';

const { getAuth } = require('firebase-admin/auth');
const { getDatabase } = require('firebase-admin/database');
const logger = require('firebase-functions/logger');
const { requestId } = require('../../api/http/requestId');
const { AUTH_MODES, authModeOf } = require('../../api/http/authMode');
const { appAuth } = require('../../api/http/appAuth');
const { asyncRoute } = require('../../api/http/asyncRoute');
const { ApiError, validationError } = require('../../api/http/errors');
const { jsonBody, isJsonObject, invalidBody } = require('../../api/http/jsonBody');
const { takesAppProfile } = require('../../centralSignIn/http/centralSignInConfig');
const { personalLoginsOf } = require('../domain/sessionFlags');
const {
  REASONS,
  profileChangesOf,
  aircraftOf,
  aircraftReplacementOf,
  immatriculationOf,
  signInEmailOf,
} = require('../domain/profile');
const { getSession } = require('../application/getSession');
const profiles = require('../application/profile');
const { listPasskeys } = require('../application/listPasskeys');
const { createRtdbLoginStore } = require('../adapters/rtdbLoginStore');
const { createRtdbReadAccessList } = require('../adapters/rtdbReadAccessList');
const { createRtdbOwnProfileStore } = require('../adapters/rtdbOwnProfileStore');
const { createRtdbPasskeyStore } = require('../adapters/rtdbPasskeyStore');
const { loggableUid } = require('../../api/sessionIdentity');

const withApi = path => [path, `/api${path}`];

const SESSION_PATHS = withApi('/users/me/session');
const PROFILE_PATHS = withApi('/users/me/profile');
const PRIVACY_PATHS = withApi('/users/me/profile/privacy-policy-acceptance');
const AIRCRAFTS_PATHS = withApi('/users/me/profile/aircrafts');
const AIRCRAFT_PATHS = withApi('/users/me/profile/aircrafts/:immatriculation');
const PASSKEYS_PATHS = withApi('/users/me/passkeys');

// Six texts of at most 254 characters: well below this, even with every
// character escaped in JSON
const PROFILE_BODY_LIMIT_BYTES = 8 * 1024;
// Four fields of at most a few dozen characters
const AIRCRAFT_BODY_LIMIT_BYTES = 4 * 1024;

const MESSAGES = Object.freeze({
  [REASONS.sharedSession]: 'Not available to shared sessions',
  [REASONS.aircraftNotFound]: 'No aircraft with this registration',
  [REASONS.tooManyAircraft]: 'Too many aircraft',
  [REASONS.unsupportedUid]: 'Profile not available for this login',
});

// A refusal of a use case; one with validationErrors (a replacement's type
// above 20 characters) in the envelope of the body checks
const rejection = result => (result.validationErrors
  ? validationError(result.validationErrors)
  : new ApiError(result.code, MESSAGES[result.reason], { reason: result.reason }));

function objectBody(req) {
  if (!isJsonObject(req.body)) {
    throw invalidBody('The body must be a JSON object');
  }
  return req.body;
}

function immatriculationParam(req) {
  const { immatriculation, validationErrors } = immatriculationOf(req.params.immatriculation);
  if (validationErrors) {
    throw validationError(validationErrors);
  }
  return immatriculation;
}

// `parse`: aircraftOf, or aircraftReplacementOf for PUT
function aircraftBody(req, parse = aircraftOf) {
  const { aircraft, validationErrors } = parse(objectBody(req));
  if (validationErrors) {
    throw validationError(validationErrors);
  }
  return aircraft;
}

function answerProfile(res, result) {
  if (!result.ok) {
    throw rejection(result);
  }
  res.set('Cache-Control', 'no-store');
  res.status(200).json({ profile: result.profile });
}

// Session mode: who the bearer's session is, for the web app, which has
// only the opaque token (src/util/sessionAuthClient.ts). From the actor
// and the session appAuth verified, never from query or body.
const identityOf = (actor, session) => ({
  uid: actor.uid,
  email: actor.email,
  emailVerified: actor.emailVerified,
  kind: session.kind,
  expiresAt: session.expiresAt,
  absoluteExpiresAt: session.absoluteExpiresAt,
});

// The uid and the address are the actor's: query and body are not read
function getSessionFlags({ loginStore, readAccessList, profileStore, policy, authMode }) {
  return asyncRoute(async (req, res) => {
    const result = await getSession({ actor: req.actor, policy, loginStore, readAccessList, profileStore });
    res.set('Cache-Control', 'no-store');
    const withIdentity = authMode === AUTH_MODES.SESSION && req.instanceSession;
    res.status(200).json(withIdentity
      ? { session: result.session, identity: identityOf(req.actor, req.instanceSession) }
      : { session: result.session });
  });
}

// `own` of the routes below: {profileStore, policy}
function getProfile(own) {
  return asyncRoute(async (req, res) => {
    answerProfile(res, await profiles.loadProfile({ actor: req.actor, ...own }));
  });
}

function patchProfile(own) {
  return asyncRoute(async (req, res) => {
    const { changes, validationErrors } = profileChangesOf(objectBody(req), signInEmailOf(req.actor, own.policy));
    if (validationErrors) {
      throw validationError(validationErrors);
    }
    const result = await profiles.changeProfile({ actor: req.actor, ...own, changes });
    if (result.ok) {
      // The names of the fields, without their values: they are personal
      logger.info('Profile changed', { requestId: req.requestId, uid: loggableUid(req.actor.uid), fields: Object.keys(changes) });
    }
    answerProfile(res, result);
  });
}

// No body is read: the time is the server's
function postPrivacyPolicyAcceptance(own, now) {
  return asyncRoute(async (req, res) => {
    const result = await profiles.recordPrivacyPolicyAcceptance({ actor: req.actor, ...own, now });
    if (result.ok) {
      logger.info('Privacy policy acceptance recorded', {
        requestId: req.requestId,
        uid: loggableUid(req.actor.uid),
        recorded: result.recorded,
      });
    }
    answerProfile(res, result);
  });
}

// The aircraft routes log without the registration: with the uid it ties
// a person to an aircraft. PUT and DELETE carry it in their path, which
// the platform's request logs show.
function postAircraft(own) {
  return asyncRoute(async (req, res) => {
    const aircraft = aircraftBody(req);
    const result = await profiles.addAircraft({ actor: req.actor, ...own, aircraft });
    if (result.ok) {
      logger.info('Profile aircraft added', { requestId: req.requestId, uid: loggableUid(req.actor.uid), changed: result.changed });
    }
    answerProfile(res, result);
  });
}

function putAircraft(own) {
  return asyncRoute(async (req, res) => {
    objectBody(req);
    const immatriculation = immatriculationParam(req);
    const aircraft = aircraftBody(req, aircraftReplacementOf);
    const result = await profiles.updateAircraft({ actor: req.actor, ...own, immatriculation, aircraft });
    if (result.ok) {
      logger.info('Profile aircraft changed', { requestId: req.requestId, uid: loggableUid(req.actor.uid), changed: result.changed });
    }
    answerProfile(res, result);
  });
}

function deleteAircraft(own) {
  return asyncRoute(async (req, res) => {
    const immatriculation = immatriculationParam(req);
    const result = await profiles.removeAircraft({ actor: req.actor, ...own, immatriculation });
    if (result.ok) {
      logger.info('Profile aircraft removed', { requestId: req.requestId, uid: loggableUid(req.actor.uid), changed: result.changed });
    }
    answerProfile(res, result);
  });
}

function getPasskeys(passkeyStore) {
  return asyncRoute(async (req, res) => {
    const result = await listPasskeys({ actor: req.actor, passkeyStore });
    if (!result.ok) {
      throw rejection(result);
    }
    res.set('Cache-Control', 'no-store');
    res.status(200).json({ passkeys: result.passkeys });
  });
}

/**
 * The session flags, the own profile and the own passkeys of the web app,
 * whose database nodes (/logins, /settings/readAccess, /profiles,
 * /webauthnCredentials) the rules lock for clients. Firebase ID tokens only
 * (never a token of the central login); every route also under /api; no
 * route takes a uid or an address, they are always the caller's.
 *
 * GET /users/me/session: every session, guest and kiosk included,
 *   {session: {admin, readAccess, links, hintsDismissable,
 *   movementDetectionVisible}}. admin is the UI flag of /logins/<uid>
 *   (rights come from /admins/<uid>); readAccess only for a verified
 *   personal login (loginForm 'email' in `config`) on the read-access list.
 *   Where the instance takes the pilot app's profile over (centralLogin
 *   and centralSignIn.profileUrl in `config`), also centralProfileWanted:
 *   a verified personal login whose profile here is empty (no name, phone
 *   or aircraft, and not the pilot app's); the web app then asks for that
 *   one (POST /auth/central/profile, functions/centralSignIn).
 *   In session mode (firebaseAuth: false) also the session's identity,
 *   {identity: {uid, email|null, emailVerified, kind, expiresAt,
 *   absoluteExpiresAt}}: the web app has only the opaque token and
 *   learns who it is here (times in ms, after this use).
 * GET /users/me/profile: the own profile, {profile} ({} if none). Where
 *   the instance takes the pilot app's profile over, the email of every
 *   profile answered is the session's address, whatever is stored.
 * PATCH /users/me/profile with any of {memberNr, email, firstname,
 *   lastname, phone, language}, null or blank removing one: {profile}. In
 *   that case the session's address is stored in place of a given email.
 * POST /users/me/profile/privacy-policy-acceptance (no body): records the
 *   acceptance at the server's time, once: {profile}.
 * POST /users/me/profile/aircrafts with {immatriculation, aircraftType?,
 *   mtow?, aircraftCategory?}: adds a favourite aircraft, unless its
 *   registration is listed already: {profile}; 409 too-many-aircraft
 *   beyond 50.
 * PUT /users/me/profile/aircrafts/<registration> with an aircraft: replaces
 *   the first with that registration: {profile}; 404 aircraft-not-found.
 *   A type above 20 characters only as the replaced aircraft has it (stored
 *   before the limit), else 400 too-long.
 * DELETE /users/me/profile/aircrafts/<registration>: removes the first with
 *   that registration (none: unchanged): {profile}.
 * GET /users/me/passkeys: {passkeys: [{credentialId, deviceName, createdAt,
 *   lastUsedAt}]}, never a key or counter.
 *
 * The guest and kiosk sessions get 403 shared-session on every route but
 * the session. Errors in the envelope of functions/api/http/errors.js:
 * 400 validation-failed (and body errors), 401 unauthenticated, 403
 * shared-session, 404 aircraft-not-found, 409 too-many-aircraft and
 * unsupported-uid, 500 internal.
 */
function registerAccountRoutes(app, config, {
  auth = getAuth,
  db = getDatabase,
  authMode = authModeOf(config),
  sessions,
  loginStore = createRtdbLoginStore({ db }),
  readAccessList = createRtdbReadAccessList({ db }),
  profileStore = createRtdbOwnProfileStore({ db }),
  passkeyStore = createRtdbPasskeyStore({ db }),
  now = Date.now,
} = {}) {
  const authenticate = appAuth({ auth, db, authMode, sessions, now });
  const policy = { personalLogins: personalLoginsOf(config), takesAppProfile: takesAppProfile(config) };
  const own = { profileStore, policy };
  const profileBody = jsonBody({ limit: PROFILE_BODY_LIMIT_BYTES });
  const aircraftJson = jsonBody({ limit: AIRCRAFT_BODY_LIMIT_BYTES });

  app.get(SESSION_PATHS, requestId, authenticate,
    getSessionFlags({ loginStore, readAccessList, profileStore, policy, authMode }));
  app.get(PROFILE_PATHS, requestId, authenticate, getProfile(own));
  app.patch(PROFILE_PATHS, requestId, authenticate, profileBody, patchProfile(own));
  app.post(PRIVACY_PATHS, requestId, authenticate, postPrivacyPolicyAcceptance(own, now));
  app.post(AIRCRAFTS_PATHS, requestId, authenticate, aircraftJson, postAircraft(own));
  app.put(AIRCRAFT_PATHS, requestId, authenticate, aircraftJson, putAircraft(own));
  app.delete(AIRCRAFT_PATHS, requestId, authenticate, deleteAircraft(own));
  app.get(PASSKEYS_PATHS, requestId, authenticate, getPasskeys(passkeyStore));
}

module.exports = { registerAccountRoutes };
