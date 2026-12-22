'use strict';

const { getAuth } = require('firebase-admin/auth');
const { getDatabase } = require('firebase-admin/database');
const { requestId } = require('../../api/http/requestId');
const { appAuth } = require('../../api/http/appAuth');
const { asyncRoute } = require('../../api/http/asyncRoute');
const { ApiError, validationError } = require('../../api/http/errors');
const { sendCompressedJson } = require('../../api/http/compressedJson');
const { icaoOf } = require('../domain/aerodromes');
const referenceData = require('../application/loadReferenceData');
const { createRtdbReferenceStore } = require('../adapters/rtdbReferenceStore');
const { createCachedReferenceStore } = require('../adapters/cachedReferenceStore');

const withApi = path => [path, `/api${path}`];

const AIRCRAFT_REGISTER_PATHS = withApi('/aircraft-register');
const AERODROMES_PATHS = withApi('/aerodromes');
const AERODROME_PATHS = withApi('/aerodromes/:icao');

// The registers are the same for everybody and change once a week: a
// browser may keep an answer for an hour (private: not shared caches, as
// the answers need a sign-in).
const CACHE_CONTROL = 'private, max-age=3600';

const MESSAGES = Object.freeze({
  [referenceData.REASONS.AERODROME_NOT_FOUND]: 'No aerodrome with that code',
});

function icaoParam(req) {
  const { icao, validationErrors } = icaoOf(req.params.icao);
  if (validationErrors) {
    throw validationError(validationErrors);
  }
  return icao;
}

// Runs the use case and answers `field` of its result
function registerRoute(field, useCase, paramsOf = () => ({})) {
  return store => asyncRoute(async (req, res) => {
    const result = await useCase({ store, ...paramsOf(req) });
    if (!result.ok) {
      throw new ApiError(result.code, MESSAGES[result.reason], { reason: result.reason });
    }
    res.set('Cache-Control', CACHE_CONTROL);
    await sendCompressedJson(req, res, { [field]: result[field] });
  });
}

const ROUTES = [
  [AIRCRAFT_REGISTER_PATHS, registerRoute('aircraft', referenceData.loadAircraftRegister)],
  [AERODROMES_PATHS, registerRoute('aerodromes', referenceData.loadAerodromes)],
  [AERODROME_PATHS, registerRoute('aerodrome', referenceData.findAerodrome, req => ({ icao: icaoParam(req) }))],
];

/**
 * The registers for every signed-in user of the web app (Firebase ID
 * tokens, guest and kiosk sessions included), compressed with gzip:
 * GET /aircraft-register (also under /api):
 *   {aircraft: [{registration, type, category, mtow}]}
 * GET /aerodromes: {aerodromes: [{icao, name, country, timezone}]}
 * GET /aerodromes/<icao>: {aerodrome}, or 404 aerodrome-not-found
 * Fields the register does not hold are left out. Errors in the envelope
 * of functions/api/http/errors.js.
 */
function registerReferenceDataRoutes(app, {
  auth = getAuth,
  db = getDatabase,
  authMode,
  sessions,
  now,
  store = createCachedReferenceStore(createRtdbReferenceStore({ db })),
} = {}) {
  const authenticate = appAuth({ auth, db, authMode, sessions, now });
  for (const [paths, route] of ROUTES) {
    app.get(paths, requestId, authenticate, route(store));
  }
}

module.exports = { registerReferenceDataRoutes };
