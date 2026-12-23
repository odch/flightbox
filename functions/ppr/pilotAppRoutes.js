'use strict'

const { requestId } = require('../api/http/requestId')
const { noStore } = require('../api/http/noStore')
const { appAuth, requireScope, requireCentralLogin } = require('../api/http/appAuth')
const { PPR_READ_SCOPE, PPR_WRITE_SCOPE } = require('../api/http/loginTokens')
const { asyncRoute } = require('../api/http/asyncRoute')
const { ApiError } = require('../api/http/errors')
const { jsonBody, isJsonObject, invalidBody } = require('../api/http/jsonBody')
const { emailUidOf } = require('../api/sessionIdentity')
const submitRequest = require('./usecases/submitRequest')
const listRequests = require('./usecases/listRequests')
const deleteRequest = require('./usecases/deleteRequest')
const getClosures = require('./usecases/getClosures')
const { REQUEST_KEY_PATTERN, pilotInput } = require('./domain/pprRequest')
const { toPilotView } = require('./domain/pprPilotView')

const REQUESTS_PATHS = ['/app/ppr/requests', '/api/app/ppr/requests']
const REQUEST_PATHS = ['/app/ppr/requests/:key', '/api/app/ppr/requests/:key']
const CLOSURES_PATHS = ['/app/ppr/closures', '/api/app/ppr/closures']

// A request: names, an aircraft, a flight and at most 500 characters of
// remarks
const BODY_LIMIT_BYTES = 16 * 1024

const notFound = () => new ApiError('not-found', 'PPR request not found', { reason: 'not-found' })

// The use cases' errors in the envelope of the app API; others are thrown
// on (logged and answered 500). A request of another pilot is answered like
// one that doesn't exist.
const ERRORS = {
  INVALID_INPUT: e => new ApiError('invalid-argument', e.message, { reason: 'invalid-request' }),
  NOT_FOUND: notFound,
  FORBIDDEN: notFound,
  NOT_PENDING: e => new ApiError('failed-precondition', e.message, { reason: 'not-pending' })
}

const toApiError = e => (ERRORS[e.code] ? ERRORS[e.code](e) : e)

// The limit's key: that of the address, as for the web app's sessions
// (firebaseAuth: false), so a pilot has one limit in both apps there.
const limitKey = actor => emailUidOf(actor.email) || actor.uid

/**
 * The PPR routes of the pilot app (odch/flightbox-app), also under /api,
 * only where the aerodrome has PPR and the central login (`loginTokens`):
 *  - GET /app/ppr/requests, scope ppr:read: the pilot's own requests,
 *    {requests} (domain/pprPilotView.js), those of the web app included;
 *  - GET /app/ppr/closures, scope ppr:read: the closures that haven't
 *    ended, {closures: [{from, to, reason}]};
 *  - POST /app/ppr/requests, scope ppr:write: submits a request as the web
 *    app does (same rules, answers, emails and limit); 201 {key, status,
 *    reviewRemarks?, receiptInfo?, emailSent};
 *  - DELETE /app/ppr/requests/:key, scope ppr:write: withdraws the pilot's
 *    own request while it is pending; {deleted: true}, else 404 not-found
 *    or 409 not-pending.
 * Only access tokens of the central login: the pilot is the token's
 * verified e-mail. Answering requests stays with the admins (routes.js).
 * Errors in the envelope of functions/api/http/errors.js.
 */
function registerPilotAppPprRoutes(app, {
  auth,
  db,
  authMode,
  sessions,
  now,
  loginTokens,
  deps = require('./deps'),
  rateLimiter = require('./adapters/firebaseRateLimiter')
}) {
  if (!loginTokens) {
    return
  }
  const authenticate = appAuth({ auth, db, authMode, sessions, now, loginTokens })
  const guard = scope => [requestId, noStore, authenticate, requireCentralLogin, requireScope(scope)]

  app.get(REQUESTS_PATHS, ...guard(PPR_READ_SCOPE), asyncRoute(async (req, res) => {
    const requests = await listRequests(deps, { email: req.actor.email, isAdmin: false })
    res.status(200).json({ requests: requests.map(toPilotView) })
  }))

  app.get(CLOSURES_PATHS, ...guard(PPR_READ_SCOPE), asyncRoute(async (req, res) => {
    res.status(200).json({ closures: await getClosures(deps) })
  }))

  app.post(REQUESTS_PATHS, ...guard(PPR_WRITE_SCOPE), jsonBody({ limit: BODY_LIMIT_BYTES }), asyncRoute(async (req, res) => {
    if (!isJsonObject(req.body)) {
      throw invalidBody('The body must be a JSON object')
    }
    const { email } = req.actor
    const key = limitKey(req.actor)
    if (!(await rateLimiter.acquire(key))) {
      throw new ApiError('resource-exhausted', 'Too many requests', { reason: 'rate-limited' })
    }
    let result
    try {
      result = await submitRequest(deps, { ...pilotInput(req.body), email, createdBy: email })
    } catch (e) {
      // Only accepted submissions count
      await rateLimiter.release(key).catch(() => undefined)
      throw toApiError(e)
    }
    // Without the token of the status link: the pilot has the list, and the
    // email carries the link
    const { statusToken, ...answer } = result
    res.status(201).json(answer)
  }))

  app.delete(REQUEST_PATHS, ...guard(PPR_WRITE_SCOPE), asyncRoute(async (req, res) => {
    if (!REQUEST_KEY_PATTERN.test(req.params.key)) {
      throw notFound()
    }
    try {
      await deleteRequest(deps, req.params.key, req.actor.email)
    } catch (e) {
      throw toApiError(e)
    }
    res.status(200).json({ deleted: true })
  }))
}

module.exports = { registerPilotAppPprRoutes }
