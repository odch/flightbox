/** @jest-environment node */
'use strict'

// FA3: the PPR submission without login under firebaseAuth: false, with
// the real fbAuth of createFbAuth in session mode (api/fbAuth.js). Today
// only the app's own sessions (sign-in provider 'custom') of the guest
// and of logins without an address may submit; with the instance
// sessions, whose sign-in provider is 'session', the same holds: the
// guest session may, the kiosk and personal sessions (with an address)
// may not, and a Firebase ID token is no session at all.
// publicRoutes.spec.js keeps the checks of Firebase mode.

jest.mock('firebase-functions/logger', () => ({
  error: jest.fn(), warn: jest.fn(), info: jest.fn(), log: jest.fn(), debug: jest.fn()
}))
jest.mock('firebase-admin/auth', () => ({
  getAuth: jest.fn(() => {
    throw new Error('getAuth used under firebaseAuth: false')
  })
}))
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }))
jest.mock('../projectConfig', () => ({
  loadProjectConfig: jest.fn(() => ({ firebaseProjectId: 'lspl-test', firebaseAuth: false })),
  runtimeProjectId: jest.fn(() => 'lspl-test'),
  readDeployedFeatures: jest.fn(() => ({ movementDetectionEnabled: false }))
}))

const mockSubmitRequest = jest.fn()
jest.mock('./usecases/submitRequest', () => mockSubmitRequest)
jest.mock('./usecases/getRequestStatus', () => jest.fn())
jest.mock('./usecases/withdrawRequest', () => jest.fn())
jest.mock('./usecases/getClosures', () => jest.fn())
jest.mock('./deps', () => ({ repository: {}, notifier: {}, settings: {}, aerodromeStatus: {}, statusTokens: {} }))
const mockLimiter = () => ({ acquire: jest.fn(async () => true), release: jest.fn(async () => undefined), retryAfterMs: jest.fn() })
jest.mock('./adapters/firebaseRateLimiter', () => ({
  guestClientLimiter: mockLimiter(),
  guestMailboxLimiter: mockLimiter(),
  guestMailboxDayLimiter: mockLimiter()
}))
jest.mock('./deployConfig', () => ({ pprAppOrigins: () => ['https://lspl-test.web.app'] }))

const express = require('express')
const { getAuth } = require('firebase-admin/auth')
const { getDatabase } = require('firebase-admin/database')
const { listen } = require('../api/http/testing/listen')
const {
  PERSONAL_EMAIL, FIREBASE_ID_TOKEN, SHARED_TOKEN_SETTINGS, GUEST_REQUEST, KIOSK_REQUEST, issueTestSession, personalRequest
} = require('../api/http/testing/sessionAuth')
const { createMemoryDb } = require('../apiKeys/testing/memoryDb')
const { createRtdbSessionStore } = require('../sessions/adapters/rtdbSessionStore')

describe('PPR routes without login under firebaseAuth: false', () => {
  let db
  let server
  let consoleSpies

  beforeAll(async () => {
    db = createMemoryDb({ settings: SHARED_TOKEN_SETTINGS })
    getDatabase.mockReturnValue(db)
    const app = express()
    app.use(express.json())
    app.use('/ppr', require('./publicRoutes').createPublicPprRouter(require('../api/fbAuth').createFbAuth({ authMode: 'session' })))
    server = await listen(app)
  })

  afterAll(() => server.close())

  beforeEach(() => {
    jest.clearAllMocks()
    getDatabase.mockReturnValue(db)
    mockSubmitRequest.mockResolvedValue({ key: '-Nx1', status: 'pending', statusToken: 't', emailSent: true })
    consoleSpies = ['error', 'info', 'log'].map(level => jest.spyOn(console, level).mockImplementation(() => undefined))
  })

  afterEach(() => {
    consoleSpies.forEach(spy => spy.mockRestore())
    expect(getAuth).not.toHaveBeenCalled()
  })

  const issue = request => issueTestSession({ store: createRtdbSessionStore({ db: () => db }), now: Date.now, request })

  const submit = token => server.request('/ppr/guest-requests', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ email: 'pilot.ohne.login@example.com' })
  })

  it('lets the guest session submit', async () => {
    const { token } = await issue(GUEST_REQUEST)

    const response = await submit(token)

    expect(response.status).toBe(201)
    expect(mockSubmitRequest).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      email: 'pilot.ohne.login@example.com', withoutLogin: true
    }))
  })

  it.each([
    ['the kiosk session', KIOSK_REQUEST],
    ['a personal session (it has an address: it requests with login)', personalRequest(PERSONAL_EMAIL)]
  ])('refuses %s', async (_, request) => {
    const { token } = await issue(request)

    const response = await submit(token)

    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'Not available to this session' })
    expect(mockSubmitRequest).not.toHaveBeenCalled()
  })

  it('refuses a Firebase ID token as no session (401)', async () => {
    const response = await submit(FIREBASE_ID_TOKEN)

    expect(response.status).toBe(401)
    expect(mockSubmitRequest).not.toHaveBeenCalled()
  })

  it('takes only the instance sessions for the app\'s own in session mode', async () => {
    const custom = express()
    custom.use(express.json())
    custom.use('/ppr', require('./publicRoutes').createPublicPprRouter({
      authMode: 'session',
      fbAuth: (req, res, next) => {
        req.fbUserId = 'guest'
        req.fbSignInProvider = 'custom'
        next()
      }
    }))
    const local = await listen(custom)
    try {
      const response = await local.request('/ppr/guest-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer x' },
        body: JSON.stringify({ email: 'pilot.ohne.login@example.com' })
      })

      expect(response.status).toBe(403)
      expect(mockSubmitRequest).not.toHaveBeenCalled()
    } finally {
      await local.close()
    }
  })

  it('needs the composition\'s legacyAuth', () => {
    const { createPublicPprRouter } = require('./publicRoutes')
    expect(() => createPublicPprRouter()).toThrow('createPublicPprRouter needs legacyAuth')
    expect(() => createPublicPprRouter({ fbAuth: () => undefined })).toThrow('createPublicPprRouter needs authMode')
  })

  it('refuses a revoked guest session (401)', async () => {
    const { token } = await issue(GUEST_REQUEST)
    await createRtdbSessionStore({ db: () => db }).remove(require('../sessions/domain/sessionToken').sessionKeyOf(token))

    const response = await submit(token)

    expect(response.status).toBe(401)
    expect(mockSubmitRequest).not.toHaveBeenCalled()
  })
})
