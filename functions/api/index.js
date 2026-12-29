const { onRequest } = require('firebase-functions/v2/https')
const { getDatabase } = require('firebase-admin/database')
const express = require('express')
const cors = require('cors')({origin: true, credentials: true})
const fetchAerodromeStatus = require('./fetchAerodromeStatus')
const {fetchInvoices, fetchCheckouts, isCustomsDeclarationAppAvailable} = require('./customs/fetchFromCustoms')
const {registerPrepopulatedFormRoute} = require('./customs/prepopulatedFormRoute')
const {reportQueryOf} = require('../reports/domain/reportQuery')
const {createFbAuth} = require('./fbAuth')
const {loadProjectConfig} = require('../projectConfig')
const {SCOPES, availableScopes} = require('../apiKeys/scopes')
const {isPprEnabled} = require('../ppr/enabled')
const {registerSettingsRoutes} = require('../settings')
const {registerReferenceDataRoutes} = require('../referenceData')
const {registerMessageRoutes} = require('../messages')
const {registerAerodromeStatusRoutes} = require('../aerodromeStatus')
const {registerAccountRoutes} = require('../account')
const {registerReportDataRoutes} = require('../reports')
const {createLoginTokenVerifier} = require('./http/loginTokens')
const {noStore} = require('./http/noStore')
const {GUEST_UID, KIOSK_UID} = require('./http/appAuth')
const {configuredAuthMode} = require('./http/authMode')
const {createRtdbSessionStore} = require('../sessions/adapters/rtdbSessionStore')

const api = express()

// PPR is enabled per aerodrome (`ppr` in projects/<name>.json, see
// functions/ppr/enabled.js); elsewhere its routes do not exist.
const pprEnabled = isPprEnabled()

// API features are enabled per tenant (e.g. reportApiEnabled in
// projects/<name>.json, see functions/projectConfig.js).
const projectConfig = loadProjectConfig()

// How every route authenticates, decided here once from the config's
// firebaseAuth (http/authMode.js): Firebase ID tokens, or where it is false
// the instance's own sessions (functions/sessions, one store for all), as
// Firebase Authentication must not be used there. Every module gets the
// mode and the store from here; the legacy routes get the middlewares of
// fbAuth.js made for it.
const authMode = configuredAuthMode({config: projectConfig})
const sessions = createRtdbSessionStore()
const legacyAuth = createFbAuth({authMode, sessions})
const {fbAuth, fbAdminAuth} = legacyAuth
const sessionOptions = {authMode, sessions}

// The PPR routes without login allow only the app's origins, so they come
// before the permissive CORS below, which would answer their preflights. They
// are served on the function's own URL only, not through Firebase Hosting
// (/api/ppr), whose CDN would hide the client's address from their limits.
if (pprEnabled) {
  api.use('/ppr', require('../ppr/publicRoutes').createPublicPprRouter(legacyAuth))
}

api.use(cors)

if (pprEnabled) {
  api.use(['/ppr', '/api/ppr'], require('../ppr/routes').createPprRouter(legacyAuth))
}

// Public. /v1 is the documented path; the unversioned one stays for
// existing callers.
const AERODROME_STATUS_PATHS = ['/v1/aerodrome/status', '/api/v1/aerodrome/status', '/aerodrome/status', '/api/aerodrome/status']

api.get(AERODROME_STATUS_PATHS, async (req, res) => {
  const status = await fetchAerodromeStatus(getDatabase())

  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate')
  res.setHeader('Pragma', 'no-cache')
  res.setHeader('Expires', '0')

  res.setHeader('Content-Type', 'application/json')

  res.send(status)
})

// The customs declarations of a month for the invoices report, with the
// declarants' e-mail addresses. Admins only, as the report's arrivals: not
// the shared guest and kiosk sessions, even with an admin entry, whose user
// may be anybody. Answers, also the refusals, are not cacheable. Year and
// month are checked like those of the report routes before they reach the
// request to the customs app.
const refuseSharedSessions = (req, res, next) => {
  if (req.fbUserId === GUEST_UID || req.fbUserId === KIOSK_UID) {
    console.info(`Shared session '${req.fbUserId}' refused on the customs report data. Returning 403 Forbidden.`)
    res.status(403).send('Forbidden: Admins only')
    return
  }
  next()
}

const CUSTOMS_REPORT_AUTH = [noStore, fbAdminAuth, refuseSharedSessions]

api.get(['/customs/invoices', '/api/customs/invoices'], ...CUSTOMS_REPORT_AUTH, async (req, res) => {
  const {query, validationErrors} = reportQueryOf(req.query)
  if (validationErrors) {
    res.status(400).send({ error: 'Invalid query' })
    return
  }
  try {
    const db = getDatabase()
    const invoices = await fetchInvoices(db, query.year, query.month)
    res.status(200).send(invoices)
  } catch (e) {
    console.error('Failed to fetch invoices from customs', e)
    res.status(500).send({ error: 'Failed to fetch invoices from customs' })
  }
})

api.get(['/customs/checkouts', '/api/customs/checkouts'], ...CUSTOMS_REPORT_AUTH, async (req, res) => {
  const {query, validationErrors} = reportQueryOf(req.query)
  if (validationErrors) {
    res.status(400).send({ error: 'Invalid query' })
    return
  }
  try {
    const db = getDatabase()
    const invoices = await fetchCheckouts(db, query.year, query.month)
    res.status(200).send(invoices)
  } catch (e) {
    console.error('Failed to fetch checkouts from customs', e)
    res.status(500).send({ error: 'Failed to fetch checkouts from customs' })
  }
})

// The customs form of a stored movement, for its owner or an admin
// (functions/api/customs/prepopulatedFormRoute.js).
registerPrepopulatedFormRoute(api, projectConfig, {legacyAuth})

api.get(['/customs/availability', '/api/customs/availability'], fbAuth, async (req, res) => {
  try {
    const db = getDatabase()
    const isAvailable = await isCustomsDeclarationAppAvailable(db)
    res.status(200).send({ available: isAvailable })
  } catch (e) {
    console.error('Failed to check customs availability', e)
    res.status(500).send({ error: 'Failed to check customs availability' })
  }
})

// Settings the web app reads and admins change through the API; their
// database nodes are locked for clients (functions/settings).
registerSettingsRoutes(api, {...sessionOptions, appUrl: projectConfig.appUrl, pprEnabled})

// The aircraft register and the aerodromes the web app reads through the
// API; their database nodes are locked for clients (functions/referenceData).
registerReferenceDataRoutes(api, sessionOptions)

// The messages of the contact form and the admins' changes of the aerodrome
// status; their database nodes are locked for clients (functions/messages,
// functions/aerodromeStatus).
registerMessageRoutes(api, sessionOptions)
registerAerodromeStatusRoutes(api, sessionOptions)

// The session flags, the own profile and the own passkeys of the web app;
// their database nodes are locked for clients (functions/account). Always
// on; they need loginForm of the config for the read-access flag.
registerAccountRoutes(api, projectConfig, sessionOptions)
// The data of the admin area's reports (airstat, landings, yearly summary,
// invoice recipients) for admins, on every project (functions/reports): the
// airstat CSV comes from the engine; for the others the app builds the files
// and each route answers only the fields its report prints.
registerReportDataRoutes(api, projectConfig, sessionOptions)

// External programs call the API features with API keys that admins
// manage; admins can call them too.
const apiKeyScopes = availableScopes(projectConfig)
if (apiKeyScopes.length > 0) {
  require('./apiKeys').registerApiKeyRoutes(api, {availableScopes: apiKeyScopes, auth: fbAdminAuth})
}
if (projectConfig.reportApiEnabled === true) {
  const {apiKeyOrAdminAuth} = require('./apiKeyAuth')
  require('./reports').registerReportRoutes(api, projectConfig, apiKeyOrAdminAuth(SCOPES.REPORTS_AIRSTAT, {adminAuth: fbAdminAuth}))
}
// Access tokens of the central login (centralLogin), for the movement and
// pilot app routes; null without it. One verifier, so they share the keys.
const loginTokens = createLoginTokenVerifier(projectConfig.centralLogin)
// The movement API, on every project (functions/movements,
// registerMovementRoutes): the web app's movement writes (creating and
// editing departures and arrivals), the movements of a period, reading one
// movement and deleting it, the movement list with its change marker and
// the frequent aerodromes, and paying the landing fee (with the status and
// the cancel of a card payment). Each path is registered once. Tokens of
// the central login (e.g. the Open Digital MCP hub, the pilot app) are
// accepted only where centralLogin is set, which alone also adds the
// pilot app's counterpart check.
const movements = require('../movements')
movements.registerMovementRoutes(api, projectConfig, {loginTokens, ...sessionOptions})
// The pilot app's routes (functions/pilotApp), on every instance with a
// generated config: the instance's configuration and the caller's profile.
if (typeof projectConfig.firebaseProjectId === 'string') {
  // PPR requests in the pilot app: where the aerodrome has PPR and the
  // central login, whose tokens alone these routes take. The configuration
  // tells the pilot app.
  const pilotAppPpr = pprEnabled && loginTokens !== null
  require('../pilotApp').registerPilotAppRoutes(api, projectConfig, {
    loginTokens,
    ppr: pilotAppPpr ? {runwayChoices: require('../ppr/deployConfig').pprRunwayChoice().choices} : null,
    ...sessionOptions,
  })
  if (pilotAppPpr) {
    require('../ppr/pilotAppRoutes').registerPilotAppPprRoutes(api, {loginTokens, ...sessionOptions})
  }
}
// The web app's silent sign-in through the central login, where the
// environment names its client there (centralLogin.webClientId).
if (projectConfig.centralSignIn) {
  require('../centralSignIn').registerCentralSignInRoutes(api, projectConfig, sessionOptions)
}
// The sign-out of an instance session (POST /auth/session/sign-out),
// only where the API authenticates with them (firebaseAuth: false); with
// Firebase Authentication the web app signs out with its SDK.
require('../sessions/http/signOutRoutes').registerSignOutRoutes(api, sessionOptions)
// The detection job uploads with its service token (functions/api/
// serviceTokenAuth.js), not with an API key of the admins. The operator
// check reads its day, rows, pilot hints and link candidates through
// functions/movementDetections (admins with movementDetectionVisible).
if (projectConfig.movementDetectionEnabled === true) {
  const {serviceTokenOrAdminAuth} = require('./serviceTokenAuth')
  const operatorCheck = require('../movementDetections')
  require('./movementDetections').registerMovementDetectionRoutes(api, projectConfig, {
    ingestAuth: serviceTokenOrAdminAuth('/serviceTokens/movementDetection', 'movement-detection', {legacyAuth}),
    adminAuth: fbAdminAuth,
    actionGate: operatorCheck.requireOperatorCheckForActions(),
  })
  operatorCheck.registerOperatorCheckRoutes(api, projectConfig, sessionOptions)
}

module.exports = onRequest({ region: 'europe-west1' }, api)
