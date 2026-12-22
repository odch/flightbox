'use strict';

const { getAuth } = require('firebase-admin/auth');
const { getDatabase } = require('firebase-admin/database');
const logger = require('firebase-functions/logger');
const { requestId } = require('../../api/http/requestId');
const { authModeOf } = require('../../api/http/authMode');
const { createAppUsers } = require('../../api/appUser');
const { appAuth } = require('../../api/http/appAuth');
const { asyncRoute } = require('../../api/http/asyncRoute');
const { ApiError, validationError } = require('../../api/http/errors');
const { sendCompressedJson } = require('../../api/http/compressedJson');
const { buildMovementPolicy } = require('../domain/policy');
const { buildListViewPolicy } = require('../domain/listViewPolicy');
const { LIST_LIMITS, parseListQuery, parseNoQuery } = require('../domain/listQuery');
const { listMovementWindow } = require('../application/listMovementWindow');
const { readMovementChanges } = require('../application/readMovementChanges');
const { listFrequentAerodromes } = require('../application/listFrequentAerodromes');
const { createRtdbMovementRepository } = require('../adapters/rtdbMovementRepository');
const { createRtdbMovementList } = require('../adapters/rtdbMovementList');
const { createRtdbMovementChangeMarker } = require('../adapters/rtdbMovementChangeMarker');
const { loggableUid } = require('../../api/sessionIdentity');

// The web app's movement list on every project, for Firebase ID tokens only
// (tokens of the central login get 401; their list is GET /app/movements):
//
//   GET /app/movements/list?limit=<n>[&before=<ms>]  a page
//   GET /app/movements/list?from=<ms>[&to=<ms>]      a span
//     -> 200 {version, movements, next, truncated}
//   GET /app/movements/version                       -> 200 {version}
//   GET /app/movements/frequent-aerodromes           -> 200 {aerodromes}
//
// Each also under /api. 400 invalid-argument (validation-failed) for a bad
// query, 403 permission-denied (shared-session) for guest and kiosk, 500
// internal for anything else (also a config without the list's flags).
// Every answer carries Cache-Control: no-store. Logs ids and counts only,
// never addresses or movement values; nothing on a successful poll of the
// version or of the frequent aerodromes.

const PATHS = Object.freeze({
  list: ['/app/movements/list', '/api/app/movements/list'],
  version: ['/app/movements/version', '/api/app/movements/version'],
  frequent: ['/app/movements/frequent-aerodromes', '/api/app/movements/frequent-aerodromes'],
});

// Built on first use, so a config that lacks a value fails the request
// (500, logged) instead of the deploy of every other route.
function lazy(build) {
  let value;
  return () => {
    if (value === undefined) {
      value = build();
    }
    return value;
  };
}

const refusal = reason => new ApiError('permission-denied', 'Not available to shared sessions', { reason });

function parsedOrThrow(parsed) {
  if (parsed.validationErrors) {
    throw validationError(parsed.validationErrors);
  }
  return parsed.value;
}

function refuse(message, req, result) {
  logger.info(message, { requestId: req.requestId, uid: loggableUid(req.actor.uid), reason: result.reason });
  throw refusal(result.reason);
}

function logListRead(req, mode, result) {
  const context = { requestId: req.requestId };
  if (result.skipped.count > 0) {
    logger.warn('Movement list skipped stored movements', {
      ...context, count: result.skipped.count, keys: result.skipped.keys,
    });
  }
  result.tieCuts.forEach(({ type, ms }) => logger.warn('Movement list tie truncated', { ...context, type, ms }));
  logger.info('Movement list read', {
    ...context,
    uid: loggableUid(req.actor.uid),
    mode,
    count: result.movements.length,
    next: result.next,
    truncated: result.truncated,
  });
}

function listHandler({ repository, listStore, changeMarker, policy, viewPolicy, limits }) {
  return asyncRoute(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const query = parsedOrThrow(parseListQuery(req.query));
    const result = await listMovementWindow({
      repository, listStore, changeMarker, policy: policy(), viewPolicy: viewPolicy(), limits,
    }, { actor: req.actor, query });
    if (!result.ok) {
      refuse('Movement list refused', req, result);
    }
    logListRead(req, query.mode, result);
    await sendCompressedJson(req, res, {
      version: result.version,
      movements: result.movements,
      next: result.next,
      truncated: result.truncated,
    });
  });
}

function versionHandler({ changeMarker }) {
  return asyncRoute(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    parsedOrThrow(parseNoQuery(req.query));
    const result = await readMovementChanges({ changeMarker }, { actor: req.actor });
    if (!result.ok) {
      refuse('Movement version refused', req, result);
    }
    res.status(200).json({ version: result.version });
  });
}

function frequentHandler({ listStore, policy, limits }) {
  return asyncRoute(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    parsedOrThrow(parseNoQuery(req.query));
    const result = await listFrequentAerodromes({ listStore, policy: policy(), limits }, { actor: req.actor });
    if (!result.ok) {
      refuse('Frequent aerodromes refused', req, result);
    }
    res.status(200).json({ aerodromes: result.aerodromes });
  });
}

/**
 * Registers the list, its version and the frequent aerodromes (see above).
 * Every dependency is injectable (tests); the defaults read the database
 * with the Admin SDK.
 */
function registerMovementListRoutes(app, config, {
  auth = getAuth,
  db = getDatabase,
  authMode = authModeOf(config),
  sessions,
  now,
  repository = createRtdbMovementRepository({ db, appUsers: createAppUsers({ authMode, auth }) }),
  listStore = createRtdbMovementList({ db }),
  changeMarker = createRtdbMovementChangeMarker({ db }),
  policy = lazy(() => buildMovementPolicy(config)),
  viewPolicy = lazy(() => buildListViewPolicy(config)),
  limits = LIST_LIMITS,
} = {}) {
  const authenticate = () => appAuth({ auth, db, authMode, sessions, now });
  app.get(PATHS.list, requestId, authenticate(),
    listHandler({ repository, listStore, changeMarker, policy, viewPolicy, limits }));
  app.get(PATHS.version, requestId, authenticate(), versionHandler({ changeMarker }));
  app.get(PATHS.frequent, requestId, authenticate(), frequentHandler({ listStore, policy, limits }));
}

module.exports = { registerMovementListRoutes };
