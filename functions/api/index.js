const { onRequest } = require('firebase-functions/v2/https')
const { getDatabase } = require('firebase-admin/database')
const express = require('express')
const cors = require('cors')({origin: true, credentials: true})
const fetchAerodromeStatus = require('./fetchAerodromeStatus')
const fetchUserInvoiceRecipients = require('./fetchUserInvoiceRecipients')
const {fetchInvoices, fetchCheckouts, isCustomsDeclarationAppAvailable} = require('./customs/fetchFromCustoms')
const {registerPrepopulatedFormRoute} = require('./customs/prepopulatedFormRoute')
const {reportQueryOf} = require('../reports/domain/reportQuery')
const {fbAuth, fbAdminAuth} = require('./fbAuth')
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

const api = express()

// PPR is enabled per aerodrome (`ppr` in projects/<name>.json, see
// functions/ppr/enabled.js); elsewhere its routes do not exist.
const pprEnabled = isPprEnabled()

// API features are enabled per tenant (e.g. reportApiEnabled in
// projects/<name>.json, see functions/projectConfig.js).
const projectConfig = loadProjectConfig()

// The PPR routes without login allow only the app's origins, so they come
// before the permissive CORS below, which would answer their preflights. They
// are served on the function's own URL only, not through Firebase Hosting
// (/api/ppr), whose CDN would hide the client's address from their limits.
if (pprEnabled) {
  api.use('/ppr', require('../ppr/publicRoutes'))
}

api.use(cors)

if (pprEnabled) {
  api.use(['/ppr', '/api/ppr'], require('../ppr/routes'))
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
registerPrepopulatedFormRoute(api, projectConfig)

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

api.get(['/users/me/invoice-recipients', '/api/users/me/invoice-recipients'], fbAuth, async (req, res) => {
  try {
    const db = getDatabase()
    const invoiceRecipients = await fetchUserInvoiceRecipients(db, req.fbUserEmail)
    res.status(200).send(invoiceRecipients)
  } catch (e) {
    console.error('Failed to get user invoice recipients', e)
    res.status(500).send({ error: 'Failed to get user invoice recipients' })
  }
})

// Settings the web app reads and admins change through the API; their
// database nodes are locked for clients (functions/settings).
registerSettingsRoutes(api)

// The aircraft register and the aerodromes the web app reads through the
// API; their database nodes are locked for clients (functions/referenceData).
registerReferenceDataRoutes(api)

// The messages of the contact form and the admins' changes of the aerodrome
// status; their database nodes are locked for clients (functions/messages,
// functions/aerodromeStatus).
registerMessageRoutes(api)
registerAerodromeStatusRoutes(api)

// The session flags, the own profile and the own passkeys of the web app;
// their database nodes are locked for clients (functions/account). Always
// on; they need loginForm of the config for the read-access flag.
registerAccountRoutes(api, projectConfig)
// The data of the admin area's reports (airstat, landings, yearly summary,
// invoice recipients) for admins, on every project (functions/reports): the
// airstat CSV comes from the engine; for the others the app builds the files
// and each route answers only the fields its report prints.
registerReportDataRoutes(api, projectConfig)

// External programs call the API features with API keys that admins
// manage; admins can call them too.
const apiKeyScopes = availableScopes(projectConfig)
if (apiKeyScopes.length > 0) {
  require('./apiKeys').registerApiKeyRoutes(api, {availableScopes: apiKeyScopes, auth: fbAdminAuth})
}
if (projectConfig.reportApiEnabled === true) {
  const {apiKeyOrAdminAuth} = require('./apiKeyAuth')
  require('./reports').registerReportRoutes(api, projectConfig, apiKeyOrAdminAuth(SCOPES.REPORTS_AIRSTAT))
}
// Access tokens of the central login (centralLogin), for the movement and
// pilot app routes; null without it. One verifier, so they share the keys.
const loginTokens = createLoginTokenVerifier(projectConfig.centralLogin)
// For the web app on every project: reading one movement, deleting
// movements, and the movement list with its change marker and the frequent
// aerodromes (functions/movements: registerMovementItemRoutes, the list in
// movementListRoutes.js, Firebase ID tokens only), and paying the landing
// fee (functions/movements: registerArrivalPaymentRoutes, with the status
// and the cancel of a card payment for Firebase ID tokens only). The rest of
// the movement API: the web app's movement writes (movementWritesViaApi)
// and API clients with tokens of the central login (centralLogin, e.g. the
// Open Digital MCP hub). centralLogin alone leaves the app writing to the
// database as before.
const movements = require('../movements')
if (projectConfig.movementWritesViaApi === true || projectConfig.centralLogin) {
  movements.registerMovementRoutes(api, projectConfig, {loginTokens})
} else {
  movements.registerMovementItemRoutes(api, projectConfig, {loginTokens})
  movements.registerArrivalPaymentRoutes(api, projectConfig, {loginTokens})
}
// The pilot app's routes (functions/pilotApp), on every instance with a
// generated config: the instance's configuration and the caller's profile.
if (typeof projectConfig.firebaseProjectId === 'string') {
  require('../pilotApp').registerPilotAppRoutes(api, projectConfig, {loginTokens})
}
// The web app's silent sign-in through the central login, where the
// environment names its client there (centralLogin.webClientId).
if (projectConfig.centralSignIn) {
  require('../centralSignIn').registerCentralSignInRoutes(api, projectConfig)
}
// The detection job uploads with its service token (functions/api/
// serviceTokenAuth.js), not with an API key of the admins.
if (projectConfig.movementDetectionEnabled === true) {
  const {serviceTokenOrAdminAuth} = require('./serviceTokenAuth')
  require('./movementDetections').registerMovementDetectionRoutes(api, projectConfig, {
    ingestAuth: serviceTokenOrAdminAuth('/serviceTokens/movementDetection', 'movement-detection'),
    adminAuth: fbAdminAuth,
  })
}

module.exports = onRequest({ region: 'europe-west1' }, api)
