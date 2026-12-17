const { onRequest } = require('firebase-functions/v2/https')
const { getDatabase } = require('firebase-admin/database')
const express = require('express')
const cors = require('cors')({origin: true, credentials: true})
const fetchAerodromeStatus = require('./fetchAerodromeStatus')
const fetchUserInvoiceRecipients = require('./fetchUserInvoiceRecipients')
const {fetchInvoices, fetchCheckouts, postPrepopulatedForm, isCustomsDeclarationAppAvailable} = require('./customs/fetchFromCustoms')
const {buildCustomsPayload} = require('./customs/buildCustomsPayload')
const {fbAuth, fbAdminAuth, fbAuthExcludingShared} = require('./fbAuth')
const {loadProjectConfig} = require('../projectConfig')
const {SCOPES, availableScopes} = require('../apiKeys/scopes')
const {isPprEnabled} = require('../ppr/enabled')
const {registerSettingsRoutes} = require('../settings')
const {registerReferenceDataRoutes} = require('../referenceData')
const {registerMessageRoutes} = require('../messages')
const {registerAerodromeStatusRoutes} = require('../aerodromeStatus')
const {registerAccountRoutes} = require('../account')
const {createLoginTokenVerifier} = require('./http/loginTokens')

const api = express()

// PPR is enabled per aerodrome (`ppr` in projects/<name>.json, see
// functions/ppr/enabled.js); elsewhere its routes do not exist.
const pprEnabled = isPprEnabled()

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

api.get(['/customs/invoices', '/api/customs/invoices'], fbAdminAuth, async (req, res) => {
  try {
    const db = getDatabase()
    const {year, month} = req.query
    const invoices = await fetchInvoices(db, year, month)
    res.status(200).send(invoices)
  } catch (e) {
    console.error('Failed to fetch invoices from customs', e)
    res.status(500).send({ error: 'Failed to fetch invoices from customs' })
  }
})

api.get(['/customs/checkouts', '/api/customs/checkouts'], fbAdminAuth, async (req, res) => {
  try {
    const db = getDatabase()
    const {year, month} = req.query
    const invoices = await fetchCheckouts(db, year, month)
    res.status(200).send(invoices)
  } catch (e) {
    console.error('Failed to fetch checkouts from customs', e)
    res.status(500).send({ error: 'Failed to fetch checkouts from customs' })
  }
})

api.post(['/customs/prepopulated-forms', '/api/customs/prepopulated-forms'], fbAuthExcludingShared, async (req, res) => {
  try {
    const { movementType, movementKey } = req.body || {}

    // The only accepted input is a reference to an existing movement. The
    // outbound payload is built server-side from stored data (see
    // buildCustomsPayload), so the caller cannot inject arbitrary content into
    // the trusted customs integration.
    if ((movementType !== 'departure' && movementType !== 'arrival') || typeof movementKey !== 'string' || !movementKey) {
      return res.status(400).send({ error: 'movementType (departure|arrival) and movementKey are required' })
    }

    const db = getDatabase()

    const payload = await buildCustomsPayload(db, movementType, movementKey)
    if (!payload) {
      return res.status(404).send({ error: 'Movement not found' })
    }

    console.info(`Customs prepopulated form requested by ${req.fbUserId} for ${movementType}/${movementKey}`)

    const result = await postPrepopulatedForm(db, payload)
    if (!result) {
      return res.status(503).send({ error: 'Customs declaration app not configured' })
    }

    res.status(200).send(result)
  } catch (e) {
    console.error('Failed to post prepopulated form to customs', e)
    res.status(500).send({ error: 'Failed to post prepopulated form to customs' })
  }
})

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

// API features are enabled per tenant (e.g. reportApiEnabled in
// projects/<name>.json, see functions/projectConfig.js). External programs
// call them with API keys that admins manage; admins can call them too.
const projectConfig = loadProjectConfig()
// The session flags, the own profile and the own passkeys of the web app,
// so that their database nodes can be locked for clients
// (functions/account). Always on; they need loginForm of the config for
// the read-access flag.
registerAccountRoutes(api, projectConfig)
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
// The movement API: the web app's movement writes (movementWritesViaApi),
// and API clients with tokens of the central login (centralLogin, e.g. the
// Open Digital MCP hub). centralLogin alone leaves the app writing to the
// database as before.
if (projectConfig.movementWritesViaApi === true || projectConfig.centralLogin) {
  require('../movements').registerMovementRoutes(api, projectConfig, {loginTokens})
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
