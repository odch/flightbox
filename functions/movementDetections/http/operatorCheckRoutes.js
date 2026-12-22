'use strict';

const { getAuth } = require('firebase-admin/auth');
const { getDatabase } = require('firebase-admin/database');
const logger = require('firebase-functions/logger');
const { requestId } = require('../../api/http/requestId');
const { noStore } = require('../../api/http/noStore');
const { authModeOf } = require('../../api/http/authMode');
const { appAuth, requireAdmin } = require('../../api/http/appAuth');
const { asyncRoute } = require('../../api/http/asyncRoute');
const { ApiError, validationError } = require('../../api/http/errors');
const { sendCompressedJson } = require('../../api/http/compressedJson');
const { getDetectionConfig } = require('../config');
const { errorsOf, parseDate, parseRowId, parseRegistrationQuery, parseNoQuery } = require('../domain/params');
const {
  readDay, readDayVersion, readRow, listPilotHints, listLinkCandidates,
} = require('../application/operatorCheck');
const { createRtdbOperatorFlags } = require('../adapters/rtdbOperatorFlags');
const { createRtdbDetectionDayStore } = require('../adapters/rtdbDetectionDayStore');
const { createRtdbDetectionMovementStore } = require('../adapters/rtdbDetectionMovementStore');
const { lazy } = require('./lazy');
const { loggableUid } = require('../../api/sessionIdentity');

// The reads of the operator check ("Abgleich", admin page), registered by
// functions/api/index.js only where movementDetectionEnabled is set:
//
//   GET /app/movement-detections/days/<date>            -> 200 {date, version, day}
//   GET /app/movement-detections/days/<date>/version    -> 200 {date, version}
//   GET /app/movement-detections/days/<date>/rows/<id>  -> 200 {row: {detectionIds, prefill?}}
//   GET /app/movement-detections/days/<date>/link-candidates -> 200 {date, candidates}
//   GET /app/movement-detections/pilot-hints?registration=<reg> -> 200 {hints}
//
// Each also under /api. Firebase ID tokens only (central-login tokens and
// API keys get 401); admins (/admins/<uid>) of a personal login with
// /logins/<uid>/movementDetectionVisible, as the database rule of the day
// allowed before. 400 invalid-argument (validation-failed) for bad input,
// checked before anything but the admin entry is read; 403
// permission-denied (admin-required, shared-session,
// movement-detection-not-visible); 404 not-found without the
// `movementDetection` block and for an unknown row; 500 internal for
// anything else. Every answer carries Cache-Control: no-store. Logs ids and
// counts only (of a row its kind, not its id), never names, e-mail
// addresses, registrations or tokens, and nothing on a successful poll of
// the version. A failed row request is logged with the row id left out of
// its path, a failed row read with the error's name only. The platform's
// request log keeps the full URL, so the row id and the registration of
// the pilot hints are in that log.

const PATHS = Object.freeze({
  day: ['/app/movement-detections/days/:date', '/api/app/movement-detections/days/:date'],
  version: ['/app/movement-detections/days/:date/version', '/api/app/movement-detections/days/:date/version'],
  row: ['/app/movement-detections/days/:date/rows/:rowId', '/api/app/movement-detections/days/:date/rows/:rowId'],
  candidates: [
    '/app/movement-detections/days/:date/link-candidates',
    '/api/app/movement-detections/days/:date/link-candidates',
  ],
  hints: ['/app/movement-detections/pilot-hints', '/api/app/movement-detections/pilot-hints'],
});

// The parsed `fields` as values, or a 400 listing every failing field: the
// path parameters first, then the query (`query`: a parse whose value is
// not needed).
function inputOrThrow(fields, query = null) {
  const parsed = [...Object.values(fields), ...(query ? [query] : [])];
  const validationErrors = parsed.flatMap(errorsOf);
  if (validationErrors.length > 0) {
    throw validationError(validationErrors);
  }
  return Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, field.value]));
}

const dayInput = req => inputOrThrow({ date: parseDate(req.params.date) }, parseNoQuery(req.query));

const rowInput = req => inputOrThrow(
  { date: parseDate(req.params.date), rowId: parseRowId(req.params.rowId) },
  parseNoQuery(req.query),
);

const hintsInput = req => inputOrThrow({ registration: parseRegistrationQuery(req.query) });

// The kind of a row id (`d`, `x`, `s`, `t`, ...: the letter before the
// first `_`), or `other`. Row ids carry the aircraft address of a
// detection or the registration of a tow plane, so only the kind is logged.
const ROW_KIND_RE = /^([a-z])_/;

function rowKindOf(rowId) {
  const kind = ROW_KIND_RE.exec(rowId);
  return kind ? kind[1] : 'other';
}

// A failed request is logged with its path (api/http/errors.js). On a
// row route that path leaves the row id out, so a failure of the sign-in
// check before the handler logs no registration or aircraft address
// either. Only the logged `req.path` changes: the route has already
// matched, and its handler reads the row id from req.params.
const ROW_SEGMENT_RE = /(\/rows\/)[^/]+(\/?)$/;

function hideRowIdInPath(req, res, next) {
  Object.defineProperty(req, 'path', {
    value: req.path.replace(ROW_SEGMENT_RE, '$1:rowId$2'),
    configurable: true,
    enumerable: true,
  });
  next();
}

function refusalError(result) {
  return result.code === 'not-found'
    ? new ApiError('not-found', 'Not found', { reason: 'not-found' })
    : new ApiError('permission-denied', 'Not available', { reason: result.reason });
}

const INTERNAL_ANSWER = Object.freeze({ error: { code: 'internal', message: 'Internal error' } });

// Runs the use case. With `logFailure` an internal failure is logged here,
// with `logFailure(parsed)` and the name of the error only (its message or
// stack may name a database path), and answered 500; without it the
// failure is thrown to asyncRoute, which logs it with its stack.
async function runUseCase({ route, useCase, ports, logFailure }, req, res, parsed) {
  if (!logFailure) {
    return useCase({ actor: req.actor, ...parsed }, ports());
  }
  try {
    return await useCase({ actor: req.actor, ...parsed }, ports());
  } catch (error) {
    logger.error('Operator check failed', {
      requestId: req.requestId,
      uid: loggableUid(req.actor.uid),
      route,
      ...logFailure(parsed),
      error: error instanceof Error ? error.name : typeof error,
    });
    res.status(500).json(INTERNAL_ANSWER);
    return null;
  }
}

// One read route: parse the input, ask the use case, log, answer.
function readHandler(options) {
  const { route, input, logServed } = options;
  return asyncRoute(async (req, res) => {
    const parsed = input(req);
    const result = await runUseCase(options, req, res, parsed);
    if (result === null) {
      return;
    }
    const context = { requestId: req.requestId, uid: loggableUid(req.actor.uid) };
    if (!result.ok) {
      logger.info('Operator check refused', { ...context, route, reason: result.reason });
      throw refusalError(result);
    }
    if (logServed) {
      logServed(context, result, parsed);
    }
    await sendCompressedJson(req, res, result.value);
  });
}

/**
 * Registers the five reads (see above) with their gate. Every dependency is
 * injectable (tests); the ports default to adapters on the Admin SDK
 * database, built on the first request.
 */
function registerOperatorCheckRoutes(app, projectConfig, {
  auth = getAuth,
  db = getDatabase,
  authMode = authModeOf(projectConfig),
  sessions,
  now,
  operatorFlags,
  dayStore,
  movementStore,
} = {}) {
  const enabled = getDetectionConfig(projectConfig) !== null;
  const flagsPort = lazy(() => operatorFlags || createRtdbOperatorFlags(db()));
  const dayPort = lazy(() => dayStore || createRtdbDetectionDayStore(db()));
  const movementPort = lazy(() => movementStore || createRtdbDetectionMovementStore(db()));
  const ports = () => ({
    enabled, operatorFlags: flagsPort(), dayStore: dayPort(), movementStore: movementPort(),
  });
  const gate = [requestId, noStore, appAuth({ auth, db, authMode, sessions, now }), requireAdmin];

  app.get(PATHS.day, ...gate, readHandler({
    route: 'day',
    input: dayInput,
    useCase: readDay,
    ports,
    logServed: (context, result) => logger.info('Movement detection day served', {
      ...context, date: result.value.date, version: result.value.version, rows: result.rows,
    }),
  }));
  app.get(PATHS.version, ...gate, readHandler({
    route: 'version', input: dayInput, useCase: readDayVersion, ports,
  }));
  app.get(PATHS.row, hideRowIdInPath, ...gate, readHandler({
    route: 'row',
    input: rowInput,
    useCase: readRow,
    ports,
    logFailure: input => ({ date: input.date, rowKind: rowKindOf(input.rowId) }),
    logServed: (context, result, input) => logger.info('Movement detection row served', {
      ...context, date: input.date, rowKind: rowKindOf(input.rowId),
    }),
  }));
  app.get(PATHS.candidates, ...gate, readHandler({
    route: 'link-candidates',
    input: dayInput,
    useCase: listLinkCandidates,
    ports,
    logServed: (context, result) => logger.info('Link candidates served', {
      ...context, date: result.value.date, count: result.value.candidates.length,
    }),
  }));
  app.get(PATHS.hints, ...gate, readHandler({
    route: 'pilot-hints',
    input: hintsInput,
    useCase: listPilotHints,
    ports,
    logServed: (context, result) => logger.info('Pilot hints served', {
      ...context, count: result.value.hints.length,
    }),
  }));
}

module.exports = { PATHS, registerOperatorCheckRoutes };
