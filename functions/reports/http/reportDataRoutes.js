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
const { AirstatDataError } = require('../airstat');
const { reportQueryOf } = require('../domain/reportQuery');
const { generateAirstatCsv, loadLandingArrivals, loadInvoiceArrivals } = require('../application/reportData');
const { createRtdbReportMovementStore } = require('../adapters/rtdbReportMovementStore');
const { createEngineAirstatReports } = require('../adapters/engineAirstatReports');
const { loggableUid } = require('../../api/sessionIdentity');

const withApi = path => [path, `/api${path}`];

const AIRSTAT_PATHS = withApi('/reports/airstat');
const LANDINGS_PATHS = withApi('/reports/landings/arrivals');
const INVOICES_PATHS = withApi('/reports/invoices/arrivals');

const INVALID_MOVEMENTS_MESSAGE = 'Some movements of this month cannot be reported. Correct them and try again.';

// The validated query of a request, or a 400 validation-failed.
function queryOf(req, options) {
  const { query, validationErrors } = reportQueryOf(req.query, options);
  if (validationErrors) {
    throw validationError(validationErrors, 'Invalid query');
  }
  return query;
}

// A refusal of a use case as a 403, logged without personal data.
function refusalOf(req, report, result) {
  logger.info('Report data refused', {
    requestId: req.requestId, uid: loggableUid(req.actor.uid), report, reason: result.reason,
  });
  return new ApiError(result.code, 'Admins only', { reason: result.reason });
}

// One handler per report: parse the query, run the use case, log counts
// (never rows), answer the lists. `flags`: the boolean query flags of the
// route; `lists`: the lists of the use case's result the route answers.
function reportRoute({ report, flags, load, lists }) {
  return asyncRoute(async (req, res) => {
    const query = queryOf(req, { flags });
    const result = await load({ actor: req.actor, ...query });
    if (!result.ok) {
      throw refusalOf(req, report, result);
    }
    const body = {};
    const counts = {};
    lists.forEach(list => {
      body[list] = result[list];
      counts[list] = result[list].length;
    });
    logger.info('Report data served', {
      requestId: req.requestId, uid: loggableUid(req.actor.uid), report, ...query, ...counts,
    });
    await sendCompressedJson(req, res, body);
  });
}

// Movements the CSV cannot render as a 422 that names them by their
// reference, as the airstat report of the API keys does; the stored keys
// and the problems themselves stay out of the log.
function invalidMovementsOf(req, query, error) {
  logger.warn('Report data not generated: invalid movement data', {
    requestId: req.requestId, uid: loggableUid(req.actor.uid), report: 'airstat', year: query.year, month: query.month,
    internal: query.internal, problemCount: error.problems.length,
  });
  return new ApiError('unprocessable-entity', INVALID_MOVEMENTS_MESSAGE, {
    reason: 'invalid-movement-data',
    problems: error.problems.map(({ code, list, reference, value }) => ({ code, list, reference, value })),
  });
}

// The airstat CSV of the engine as a download: parse the query, run the
// use case, log the row count (never a row), answer the file.
function airstatRoute(airstatReports) {
  return asyncRoute(async (req, res) => {
    const query = queryOf(req, { flags: ['internal'], withDelimiter: true });
    let result;
    try {
      result = await generateAirstatCsv({ airstatReports, actor: req.actor, ...query });
    } catch (error) {
      throw error instanceof AirstatDataError ? invalidMovementsOf(req, query, error) : error;
    }
    if (!result.ok) {
      throw refusalOf(req, 'airstat', result);
    }
    logger.info('Report data served', {
      requestId: req.requestId, uid: loggableUid(req.actor.uid), report: 'airstat', year: query.year, month: query.month,
      internal: query.internal, rowCount: result.rowCount,
    });
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${result.fileName}"`);
    res.status(200).send(result.csv);
  });
}

/**
 * The data of the admin area's reports, on every project, each on /x and
 * /api/x. Each route answers one Zurich calendar month (by dateTime):
 *
 *   GET /reports/airstat?year&month[&internal=true|false]
 *       [&delimiter=comma|semicolon]
 *     the airstat CSV of the engine (functions/reports/airstat) as a
 *     download, for the admins' airstat file and the yearly summary; the
 *     internal columns only with internal=true; 422 unprocessable-entity
 *     (invalid-movement-data) with the problems when movements of the month
 *     cannot be rendered
 *   GET /reports/landings/arrivals?year&month
 *     {arrivals} with key, immatriculation, mtow, landingCount
 *   GET /reports/invoices/arrivals?year&month
 *     {arrivals} paid in cash, by checkout or by invoice to a named
 *     recipient, not pending, with the fields the invoices print
 *
 * For the landings and the invoices the app builds the files; they answer
 * only the fields the report prints.
 *
 * Callers: admins with a Firebase ID token (/admins/<uid>), never the shared
 * guest and kiosk sessions, logins with read access or central-login tokens.
 * Answers carry Cache-Control: no-store. Errors: 400 invalid-argument
 * (validation-failed: year 2000-2099, month 1-12, internal, delimiter,
 * unknown or repeated keys),
 * 401 unauthenticated, 403 permission-denied (admin-required), 500 internal.
 *
 * `config`: the project config the airstat engine reads (aerodrome,
 * memberManagement). The deps are injectable for the tests.
 */
function registerReportDataRoutes(app, config, {
  auth = getAuth,
  db = getDatabase,
  authMode = authModeOf(config),
  sessions,
  now,
  store = createRtdbReportMovementStore({ db }),
  airstatReports = createEngineAirstatReports({ db, config }),
} = {}) {
  const authenticate = appAuth({ auth, db, authMode, sessions, now });
  app.get(AIRSTAT_PATHS, requestId, noStore, authenticate, requireAdmin, airstatRoute(airstatReports));
  app.get(LANDINGS_PATHS, requestId, noStore, authenticate, requireAdmin, reportRoute({
    report: 'landings',
    flags: [],
    lists: ['arrivals'],
    load: args => loadLandingArrivals({ store, ...args }),
  }));
  app.get(INVOICES_PATHS, requestId, noStore, authenticate, requireAdmin, reportRoute({
    report: 'invoices',
    flags: [],
    lists: ['arrivals'],
    load: args => loadInvoiceArrivals({ store, ...args }),
  }));
}

module.exports = { registerReportDataRoutes };
