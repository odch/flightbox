'use strict';

const { getAuth } = require('firebase-admin/auth');
const { getDatabase } = require('firebase-admin/database');
const logger = require('firebase-functions/logger');
const { requestId } = require('../../api/http/requestId');
const { appAuth, requireScope, requireCentralLogin, LOGIN_UID_PREFIX } = require('../../api/http/appAuth');
const { createLoginTokenVerifier } = require('../../api/http/loginTokens');
const { asyncRoute } = require('../../api/http/asyncRoute');
const { ApiError, validationError } = require('../../api/http/errors');
const { jsonBody, isJsonObject, invalidBody } = require('../../api/http/jsonBody');
const { buildMovementPolicy, REASONS, CODES } = require('../domain');
const { hasOwn } = require('../domain/normalize');
const { TYPES: COUNTERPART_TYPES, registrationOf, icaoCodeOf } = require('../domain/counterpart');
const { saveMovement, OUTCOMES } = require('../application/saveMovement');
const { listMovements } = require('../application/listMovements');
const { getMovement } = require('../application/getMovement');
const { getFullMovement } = require('../application/getFullMovement');
const { deleteMovement } = require('../application/deleteMovement');
const { getArrivalPayment, payArrival } = require('../application/payArrival');
const { checkCounterpart } = require('../application/checkCounterpart');
const { createRtdbMovementRepository } = require('../adapters/rtdbMovementRepository');
const { createRtdbCounterpartLimiter } = require('../adapters/rtdbCounterpartLimiter');
const { RulesRejectedError } = require('../adapters/databaseRest');
const { registerMovementListRoutes } = require('./movementListRoutes');

// App API for movement writes (flag movementWritesViaApi): the web app's
// replacement for writing departures and arrivals to the database directly.
// And, for API clients (the Open Digital MCP hub, the pilot app), the
// movements of a period and one movement by its key, and for the pilot app
// whether a counterpart of a pilot's movement elsewhere is recorded here.
// And, on every project, the web app's read of one movement and its delete
// (registerMovementItemRoutes), and its movement list with the list's
// change marker and the frequent aerodromes (movementListRoutes.js).

const CREATE_PATHS = ['/app/movements/:type', '/api/app/movements/:type'];
const UPDATE_PATHS = ['/app/movements/:type/:key', '/api/app/movements/:type/:key'];
const LIST_PATHS = ['/app/movements', '/api/app/movements'];
// GET and DELETE of one movement: the paths of its update.
const MOVEMENT_PATHS = UPDATE_PATHS;
const PAYMENT_PATHS = ['/app/movements/arrivals/:key/payment', '/api/app/movements/arrivals/:key/payment'];
const COUNTERPART_PATHS = ['/app/movements/counterpart', '/api/app/movements/counterpart'];

// A list covers at most this period (and MAX_PER_TYPE movements per type).
const MAX_LIST_RANGE_MS = 31 * 24 * 60 * 60 * 1000;
// ISO 8601 in UTC, as the movements store dateTime (seconds optional).
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/;
const LIST_TYPES = Object.freeze({ departure: ['departure'], arrival: ['arrival'] });

const TYPES_BY_PATH = Object.freeze({ departures: 'departure', arrivals: 'arrival' });

// The characters of push keys (-0-9A-Za-z_). Anything else is no key the app
// creates, so no movement this API knows.
const MOVEMENT_KEY = /^[-0-9A-Za-z_]{1,128}$/;

// A movement is a few KB. Cloud Functions parses bodies of up to 1 GB
// itself before these routes run, so the limits are checked here as well.
const BODY_LIMIT_BYTES = 64 * 1024;

// No movement field nests deeper than paymentMethod (level 2), and a
// movement has about 40 fields. Bounding both keeps the domain's recursive
// checks safe and the list of validation errors short.
const MAX_BODY_DEPTH = 8;
const MAX_BODY_FIELDS = 100;

const MESSAGES = Object.freeze({
  [OUTCOMES.NOT_FOUND]: 'Movement not found',
  'permission-denied': 'Not allowed to write this movement',
  'failed-precondition': 'Movement is locked',
});

function movementTypeOf(req) {
  const { type } = req.params;
  if (!Object.prototype.hasOwnProperty.call(TYPES_BY_PATH, type)) {
    throw new ApiError('not-found', 'Unknown movement type', { reason: 'unknown-movement-type' });
  }
  return TYPES_BY_PATH[type];
}

function movementKeyOf(req) {
  const { key } = req.params;
  if (!MOVEMENT_KEY.test(key)) {
    throw new ApiError('not-found', MESSAGES[OUTCOMES.NOT_FOUND], { reason: OUTCOMES.NOT_FOUND });
  }
  return key;
}

const isObject = value => value !== null && typeof value === 'object';

// Walks level by level, without recursion, so a deeply nested body cannot
// exhaust the stack here either.
function isNestedDeeperThan(value, maxDepth) {
  let level = [value];
  let depth = 0;
  while (level.length > 0) {
    depth += 1;
    if (depth > maxDepth) {
      return true;
    }
    level = level.flatMap(object => Object.values(object).filter(isObject));
  }
  return false;
}

function inputOf(req) {
  const { body } = req;
  if (!isJsonObject(body)) {
    throw invalidBody('The body must be a JSON object');
  }
  if (Object.keys(body).length > MAX_BODY_FIELDS) {
    throw invalidBody('The body has too many fields');
  }
  if (isNestedDeeperThan(body, MAX_BODY_DEPTH)) {
    throw invalidBody('The body is nested too deeply');
  }
  return body;
}

function toApiError(result) {
  if (result.code === OUTCOMES.INVALID) {
    return validationError(result.validationErrors);
  }
  return new ApiError(result.code, MESSAGES[result.code], { reason: result.reason });
}

// Built on first use: a config without the policy fields must not break
// loading the api function, only these routes (500, logged).
function lazyPolicy(config) {
  let policy;
  return () => {
    if (!policy) {
      policy = buildMovementPolicy(config);
    }
    return policy;
  };
}

// The domain accepted the write, the database rules did not: the two
// disagree, which needs fixing. The caller gets a plain internal error.
function logRulesDisagreement(req, { type, key }) {
  logger.error('Movement write rejected by database rules after the domain accepted it', {
    requestId: req.requestId,
    type,
    key,
    uid: req.actor.uid,
    fields: Object.keys(req.body),
  });
}

function saveHandler({ repository, policy, isCreate }) {
  return asyncRoute(async (req, res) => {
    const type = movementTypeOf(req);
    const key = isCreate ? null : movementKeyOf(req);
    const input = inputOf(req);
    let result;
    try {
      result = await saveMovement({ repository, policy: policy(), actor: req.actor, type, key, input });
    } catch (error) {
      if (error instanceof RulesRejectedError) {
        logRulesDisagreement(req, { type, key });
        throw new ApiError('internal', 'Internal error');
      }
      throw error;
    }
    if (!result.ok) {
      throw toApiError(result);
    }
    res.status(result.created ? 201 : 200).json({ key: result.key });
  });
}

function instantOf(query, field, errors) {
  const value = query[field];
  const ms = typeof value === 'string' && ISO_INSTANT.test(value) ? Date.parse(value) : NaN;
  if (Number.isNaN(ms)) {
    errors.push({ field, reason: value === undefined ? 'required' : 'invalid-format' });
  }
  return ms;
}

// GET ?from=<ISO>&to=<ISO>[&type=departure|arrival][&mine=true]
function listQueryOf(req) {
  const errors = [];
  const fromMs = instantOf(req.query, 'from', errors);
  const toMs = instantOf(req.query, 'to', errors);
  const { type, mine } = req.query;
  if (type !== undefined && !Object.prototype.hasOwnProperty.call(LIST_TYPES, type)) {
    errors.push({ field: 'type', reason: 'not-allowed' });
  }
  if (mine !== undefined && mine !== 'true') {
    errors.push({ field: 'mine', reason: 'not-allowed' });
  }
  if (errors.length === 0 && !(fromMs <= toMs)) {
    errors.push({ field: 'to', reason: 'before-from' });
  }
  if (errors.length === 0 && toMs - fromMs > MAX_LIST_RANGE_MS) {
    errors.push({ field: 'to', reason: 'range-too-long' });
  }
  if (errors.length > 0) {
    throw validationError(errors, 'Invalid query');
  }
  return { fromMs, toMs, types: type === undefined ? undefined : LIST_TYPES[type], mine: mine === 'true' };
}

function listHandler({ repository, policy }) {
  return asyncRoute(async (req, res) => {
    const query = listQueryOf(req);
    let result;
    try {
      result = await listMovements({ repository, policy: policy(), actor: req.actor, ...query });
    } catch (error) {
      if (error instanceof RulesRejectedError) {
        logger.error('Movement list rejected by database rules after the API allowed it', {
          requestId: req.requestId,
          uid: req.actor.uid,
        });
        throw new ApiError('internal', 'Internal error');
      }
      throw error;
    }
    res.set('Cache-Control', 'no-store');
    res.status(200).json({
      from: new Date(query.fromMs).toISOString(),
      to: new Date(query.toMs).toISOString(),
      ...result,
    });
  });
}

// The uids appAuth gives the callers of the central login (the MCP hub, the
// pilot app).
const isCentralLoginActor = actor => typeof actor.uid === 'string' && actor.uid.startsWith(LOGIN_UID_PREFIX);

const notFound = () => new ApiError('not-found', MESSAGES[OUTCOMES.NOT_FOUND], { reason: OUTCOMES.NOT_FOUND });

// GET /app/movements/<type>/<key>: {movement}, or 404 when the caller may
// read none by that key. Tokens of the central login get it as the list
// would give it (application/getMovement.js), Firebase ID tokens in full
// where the database rules let them read it (application/getFullMovement.js).
function getHandler({ repository, policy }) {
  return asyncRoute(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const type = movementTypeOf(req);
    const key = movementKeyOf(req);
    const useCase = isCentralLoginActor(req.actor) ? getMovement : getFullMovement;
    const result = await useCase({ repository, policy: policy(), actor: req.actor, type, key });
    if (result === null) {
      throw notFound();
    }
    res.status(200).json(result);
  });
}

const DELETE_MESSAGES = Object.freeze({
  [REASONS.NOT_OWNER]: 'Not allowed to delete this movement',
  [REASONS.SHARED_SESSION]: 'Not available to shared sessions',
  [REASONS.MOVEMENT_LOCKED]: 'Movement is locked',
});

// The answer to a refused delete (domain/decideDelete.js). Any decision the
// domain does not give is an internal error (500, logged).
function deleteRejection({ code, reason }) {
  if (code === CODES.NOT_FOUND) {
    return notFound();
  }
  if ((code === CODES.PERMISSION_DENIED || code === CODES.FAILED_PRECONDITION) && hasOwn(DELETE_MESSAGES, reason)) {
    return new ApiError(code, DELETE_MESSAGES[reason], { reason });
  }
  return new Error(`Unexpected delete decision ${code}/${reason}`);
}

// DELETE /app/movements/<type>/<key>: 204, or the refusal. Logs each
// outcome with ids only (never the e-mail or movement values).
function deleteHandler({ repository, policy }) {
  return asyncRoute(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const type = movementTypeOf(req);
    const key = movementKeyOf(req);
    const decision = await deleteMovement({ repository, policy: policy(), actor: req.actor, type, key });
    const context = { requestId: req.requestId, uid: req.actor.uid, type, key };
    if (decision.ok) {
      logger.info('Movement deleted', context);
      res.status(204).end();
      return;
    }
    logger.info('Movement delete refused', { ...context, reason: decision.reason });
    throw deleteRejection(decision);
  });
}

/**
 * Registers what the web app needs on every project: GET
 * /app/movements/:type/:key (one movement; Firebase ID tokens get it in
 * full where the database rules let them read it today, tokens of the
 * central login get the view of getMovement.js) and DELETE
 * /app/movements/:type/:key (Firebase ID tokens only), also under /api.
 * GET answers 200 {movement} or 404 not-found; DELETE answers 204, 403
 * not-owner or shared-session, 404 not-found, 409 movement-locked. Both
 * send Cache-Control: no-store; errors in the envelope of
 * functions/api/http/errors.js. Then the movement list, its version and
 * the frequent aerodromes (movementListRoutes.js), Firebase ID tokens only.
 */
function registerMovementItemRoutes(app, config, {
  auth = getAuth,
  db = getDatabase,
  repository = createRtdbMovementRepository({ db, auth }),
  loginTokens = createLoginTokenVerifier(config.centralLogin),
  policy = lazyPolicy(config),
} = {}) {
  app.get(MOVEMENT_PATHS, requestId, appAuth({ auth, db, loginTokens }), requireScope('movements:read'),
    getHandler({ repository, policy }));
  // Firebase ID tokens only: no API client of the central login deletes.
  app.delete(MOVEMENT_PATHS, requestId, appAuth({ auth, db }), deleteHandler({ repository, policy }));
  registerMovementListRoutes(app, config, { auth, db, repository, policy });
}

// GET ?type=departure|arrival&immatriculation=<registration>&location=<ICAO>
// &from=<ISO>&to=<ISO>, all required. The window rules are the use case's.
function counterpartQueryOf(req) {
  const errors = [];
  const { type, immatriculation, location } = req.query;
  if (type === undefined) {
    errors.push({ field: 'type', reason: 'required' });
  } else if (!COUNTERPART_TYPES.includes(type)) {
    errors.push({ field: 'type', reason: 'not-allowed' });
  }
  const registration = registrationOf(immatriculation);
  if (registration === null) {
    errors.push({ field: 'immatriculation', reason: immatriculation === undefined ? 'required' : 'invalid-format' });
  }
  const icaoCode = icaoCodeOf(location);
  if (icaoCode === null) {
    errors.push({ field: 'location', reason: location === undefined ? 'required' : 'invalid-format' });
  }
  const fromMs = instantOf(req.query, 'from', errors);
  const toMs = instantOf(req.query, 'to', errors);
  if (errors.length > 0) {
    throw validationError(errors, 'Invalid query');
  }
  return { type, immatriculation: registration, location: icaoCode, fromMs, toMs };
}

const secondsUntil = ms => Math.max(1, Math.ceil(ms / 1000));

function counterpartRejection(req, res, result) {
  if (result.code === 'resource-exhausted') {
    logger.warn('Movement counterpart check refused: rate limit', { requestId: req.requestId, uid: req.actor.uid });
    res.set('Retry-After', String(secondsUntil(result.retryAfterMs)));
    return new ApiError('resource-exhausted', 'Too many counterpart checks', { reason: result.reason });
  }
  return validationError(result.validationErrors, 'Invalid query');
}

// Answers only {found}; logs each check (never the token or the e-mail).
function counterpartHandler({ repository, limiter }) {
  return asyncRoute(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const criteria = counterpartQueryOf(req);
    const result = await checkCounterpart({ repository, limiter, actor: req.actor, criteria });
    if (!result.ok) {
      throw counterpartRejection(req, res, result);
    }
    const found = result.found === true;
    logger.info('Movement counterpart check', {
      requestId: req.requestId,
      uid: req.actor.uid,
      type: criteria.type,
      immatriculation: criteria.immatriculation,
      location: criteria.location,
      from: new Date(criteria.fromMs).toISOString(),
      to: new Date(criteria.toMs).toISOString(),
      found,
    });
    res.status(200).json({ found });
  });
}

const PAYMENT_MESSAGES = Object.freeze({
  'not-found': 'Movement not found',
  'not-owner': 'Not allowed to pay this movement',
  'already-paid': 'The landing fee is already paid or its payment arranged',
  'no-payment-due': 'No landing fee is due for this arrival',
  'method-not-offered': 'This payment method is not offered for this arrival',
  'checkout-failed': 'The online payment could not be started',
  'movement-locked': 'Movement is locked',
});

function paymentRejection(result) {
  return new ApiError(result.code, PAYMENT_MESSAGES[result.reason] || 'Payment not possible', { reason: result.reason });
}

// POST body: {method, invoiceRecipientName?}
function paymentChoiceOf(req) {
  const body = inputOf(req);
  const errors = [];
  if (typeof body.method !== 'string' || body.method === '') {
    errors.push({ field: 'method', reason: 'required' });
  }
  if (body.invoiceRecipientName !== undefined && typeof body.invoiceRecipientName !== 'string') {
    errors.push({ field: 'invoiceRecipientName', reason: 'not-a-string' });
  }
  const unknown = Object.keys(body).filter(field => !['method', 'invoiceRecipientName'].includes(field));
  unknown.forEach(field => errors.push({ field, reason: 'unknown-field' }));
  if (errors.length > 0) {
    throw validationError(errors);
  }
  return { method: body.method, invoiceRecipientName: body.invoiceRecipientName };
}

function paymentHandlers({ repository, policy }) {
  const run = (useCase, extra) => asyncRoute(async (req, res) => {
    const key = movementKeyOf(req);
    let result;
    try {
      result = await useCase({ repository, policy: policy(), actor: req.actor, key, ...extra(req) });
    } catch (error) {
      if (error instanceof RulesRejectedError) {
        logger.error('Payment write rejected by database rules after the API allowed it', {
          requestId: req.requestId, key, uid: req.actor.uid,
        });
        throw new ApiError('internal', 'Internal error');
      }
      throw error;
    }
    if (!result.ok) {
      throw paymentRejection(result);
    }
    const { ok, ...body } = result;
    res.set('Cache-Control', 'no-store');
    res.status(200).json(body);
  });
  return {
    get: run(getArrivalPayment, () => ({})),
    post: run(payArrival, req => ({ choice: paymentChoiceOf(req) })),
  };
}

/**
 * Registers POST /app/movements/:type (create) and PATCH
 * /app/movements/:type/:key (update, merged like RTDB update()), also under
 * /api, for the Firebase ID token of a signed-in user and, where the config
 * sets centralLogin, for access tokens of the central login (the MCP hub
 * writing for a pilot). Answers 201/200 {key}; errors in the envelope of
 * functions/api/http/errors.js. And GET /app/movements?from=&to=[&type=]
 * [&mine=true] (also under /api): the movements of a period the caller may
 * see (with mine=true only the caller's own),
 * {from, to, movements, truncated} (application/listMovements.js). And the
 * item routes of registerMovementItemRoutes: GET /app/movements/:type/:key
 * (also under /api), one movement by its key, {movement}, 404 when the
 * caller may read none by that key (application/getMovement.js for tokens
 * of the central login, application/getFullMovement.js for Firebase ID
 * tokens), and DELETE of it (Firebase ID tokens only,
 * application/deleteMovement.js). Tokens of the central login need the scope
 * movements:write to write and movements:read to read. And GET/POST /app/movements/arrivals/:key/payment:
 * how the caller may pay the landing fee of an arrival, and paying it
 * (application/payArrival.js), with movements:write. And, only where the
 * config sets centralLogin, for the pilot app GET
 * /app/movements/counterpart?type=&immatriculation=&location=&from=&to=
 * (also under /api): {found: true | false}, whether a movement of that
 * type, aircraft and other aerodrome is recorded here in the period,
 * whoever recorded it (application/checkCounterpart.js); only for tokens
 * of the central login with movements:read (Firebase ID tokens: 403
 * central-login-required), at most 120 checks per caller and hour (429
 * resource-exhausted), each one logged.
 */
function registerMovementRoutes(app, config, {
  auth = getAuth,
  db = getDatabase,
  repository = createRtdbMovementRepository({ db, auth }),
  loginTokens = createLoginTokenVerifier(config.centralLogin),
  counterpartLimiter = createRtdbCounterpartLimiter({ db }),
} = {}) {
  // One policy for all routes of the app, the item routes included.
  const policy = lazyPolicy(config);
  const authenticate = appAuth({ auth, db, loginTokens });
  const body = jsonBody({ limit: BODY_LIMIT_BYTES });
  const write = [requestId, authenticate, requireScope('movements:write'), body];
  app.post(CREATE_PATHS, ...write, saveHandler({ repository, policy, isCreate: true }));
  app.patch(UPDATE_PATHS, ...write, saveHandler({ repository, policy, isCreate: false }));
  app.get(LIST_PATHS, requestId, authenticate, requireScope('movements:read'), listHandler({ repository, policy }));
  registerMovementItemRoutes(app, config, { auth, db, repository, loginTokens, policy });
  if (loginTokens) {
    app.get(COUNTERPART_PATHS, requestId, authenticate, requireCentralLogin, requireScope('movements:read'),
      counterpartHandler({ repository, limiter: counterpartLimiter }));
  }
  const payment = paymentHandlers({ repository, policy });
  app.get(PAYMENT_PATHS, requestId, authenticate, requireScope('movements:write'), payment.get);
  app.post(PAYMENT_PATHS, requestId, authenticate, requireScope('movements:write'), body, payment.post);
}

module.exports = {
  registerMovementRoutes,
  registerMovementItemRoutes,
  CREATE_PATHS,
  UPDATE_PATHS,
  LIST_PATHS,
  MOVEMENT_PATHS,
  PAYMENT_PATHS,
  COUNTERPART_PATHS,
};
