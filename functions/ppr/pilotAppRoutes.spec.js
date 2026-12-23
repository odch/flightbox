/** @jest-environment node */
'use strict'

jest.mock('firebase-functions/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }))
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }))
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }))

const express = require('express')
const { registerPilotAppPprRoutes } = require('./pilotAppRoutes')
const { listen } = require('../api/http/testing/listen')
const { emailUidOf } = require('../api/sessionIdentity')
const { zurichDate, addDays } = require('./domain/pprRequest')

const PILOT = 'pilot@example.com'
const ALL = ['ppr:read', 'ppr:write']
const STATUS_TOKEN = 'T'.repeat(43)
const TOMORROW = addDays(zurichDate(Date.now()), 1)

const INPUT = Object.freeze({
  firstname: 'Anna',
  lastname: 'Muster',
  phone: '+41 79 123 45 67',
  immatriculation: 'HB-KOF',
  aircraftType: 'C172',
  aircraftCategory: 'Flugzeug',
  mtow: 1043,
  plannedDate: TOMORROW,
  plannedTime: '14:00',
  flightType: 'private',
  runwayType: 'A',
  language: 'en'
})

const RUNWAYS = {
  choices: [{ type: 'A', runways: ['05', '23'] }, { type: 'G', runways: ['05R', '23L'] }],
  noRunwayIfHelicopter: true
}

// Tokens of the central login: "login|<e-mail>|<scopes joined by +>"
const loginTokens = {
  isLoginToken: token => token.startsWith('login|'),
  verify: async token => {
    const [, email, scopes] = token.split('|')
    return { sub: 'sub-1', email, scopes: scopes.split('+') }
  }
}
const bearer = (scopes = ALL, email = PILOT) => ({ Authorization: `Bearer login|${email}|${scopes.join('+')}` })

// The requests in memory, as firebasePprRepository keeps them
function memoryRepository() {
  const stored = new Map()
  const get = key => (stored.has(key) ? { key, ...stored.get(key) } : null)
  return {
    stored,
    save: async request => {
      const key = `-N${stored.size + 1}`
      stored.set(key, request)
      return { key }
    },
    findByEmail: async email => [...stored.keys()].map(get).filter(request => request.createdBy === email),
    removeIf: async (key, predicate) => {
      const request = get(key)
      if (!request || !predicate(request)) return { applied: false, request }
      stored.delete(key)
      return { applied: true, request }
    }
  }
}

describe('functions', () => {
  describe('ppr/pilotAppRoutes', () => {
    let deps
    let rateLimiter
    let answerSettings
    let server
    let verifyIdToken

    const start = tokens => {
      const app = express()
      registerPilotAppPprRoutes(app, {
        auth: () => ({ verifyIdToken }),
        db: () => ({ ref: () => ({ once: async () => ({ val: () => null }) }) }),
        authMode: 'firebase',
        sessions: {},
        loginTokens: tokens,
        deps,
        rateLimiter
      })
      return listen(app)
    }

    const call = (method, path, { headers = bearer(), body } = {}) => server.request(path, {
      method,
      headers: { ...headers, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
    const submit = (body = INPUT, options = {}) => call('POST', '/api/app/ppr/requests', { body, ...options })
    const errorOf = async response => (await response.json()).error

    beforeEach(async () => {
      answerSettings = { answerMode: null, pilotInfo: null, closures: null, manualAnswers: null, receiptInfo: null }
      verifyIdToken = jest.fn(async () => ({ uid: 'admin-uid', email: PILOT, email_verified: true }))
      rateLimiter = { acquire: jest.fn(async () => true), release: jest.fn(async () => undefined) }
      deps = {
        repository: memoryRepository(),
        notifier: {
          notifyRequestSubmitted: jest.fn(async () => undefined),
          notifyRequestReceived: jest.fn(async () => undefined),
          notifyRequestReviewed: jest.fn(async () => undefined)
        },
        settings: { getAdminEmail: async () => 'admin@aero.ch', getAnswerSettings: async () => answerSettings },
        aerodromeStatus: { getCurrent: async () => null },
        statusTokens: { create: () => ({ token: STATUS_TOKEN, hash: 'a'.repeat(64) }) },
        runways: { getRunwayChoice: () => RUNWAYS }
      }
      server = await start(loginTokens)
    })

    afterEach(() => server.close())

    it('has no routes without the central login', async () => {
      const without = await start(null)
      try {
        expect((await without.request('/api/app/ppr/requests', { headers: bearer() })).status).toBe(404)
      } finally {
        await without.close()
      }
    })

    describe.each([
      ['GET', '/api/app/ppr/requests', 'ppr:read'],
      ['GET', '/api/app/ppr/closures', 'ppr:read'],
      ['POST', '/api/app/ppr/requests', 'ppr:write'],
      ['DELETE', '/api/app/ppr/requests/-N1', 'ppr:write']
    ])('%s %s', (method, path, scope) => {
      const body = method === 'POST' ? INPUT : undefined

      it('refuses a caller without a token', async () => {
        const response = await call(method, path, { headers: {}, body })
        expect(response.status).toBe(401)
        expect(response.headers.get('cache-control')).toBe('no-store')
      })

      it(`refuses a token without ${scope}`, async () => {
        const others = ['movements:read', 'movements:write', 'profile:read', ...ALL.filter(other => other !== scope)]
        const response = await call(method, path, { headers: bearer(others), body })
        expect(response.status).toBe(403)
        expect((await errorOf(response)).details).toEqual({ reason: 'insufficient-scope' })
      })

      it('refuses a token of the web app', async () => {
        const response = await call(method, path, { headers: { Authorization: 'Bearer firebase-token' }, body })
        expect(response.status).toBe(403)
        expect((await errorOf(response)).details).toEqual({ reason: 'central-login-required' })
        expect(deps.repository.stored.size).toBe(0)
      })

      it('answers also without /api, never cacheable', async () => {
        const response = await call(method, path.replace('/api', ''), { body })
        expect(response.status).not.toBe(401)
        expect(response.headers.get('cache-control')).toBe('no-store')
      })
    })

    it('submits a request of the pilot of the token, whatever address the body names', async () => {
      answerSettings.receiptInfo = 'Bitte anrufen'
      const response = await submit({
        ...INPUT, email: 'other@example.com', createdBy: 'other@example.com', status: 'approved', withoutLogin: true
      })

      expect(response.status).toBe(201)
      expect(await response.json()).toEqual({
        key: '-N1', status: 'pending', receiptInfo: 'Bitte anrufen', emailSent: true
      })
      const stored = deps.repository.stored.get('-N1')
      expect(stored).toMatchObject({
        email: PILOT, createdBy: PILOT, status: 'pending', immatriculation: 'HB-KOF', language: 'en', runwayType: 'A'
      })
      expect(stored.withoutLogin).toBeUndefined()
      expect(deps.notifier.notifyRequestSubmitted).toHaveBeenCalledTimes(1)
      expect(rateLimiter.release).not.toHaveBeenCalled()
    })

    it('tells the answer of a request answered right away', async () => {
      answerSettings.answerMode = 'automatic'
      answerSettings.pilotInfo = 'Funk 119.150'
      expect(await (await submit()).json()).toEqual({
        key: '-N1', status: 'approved', reviewRemarks: 'Funk 119.150', emailSent: true
      })
    })

    it('counts submissions per address, as for the sessions of the web app', async () => {
      await submit()
      expect(rateLimiter.acquire).toHaveBeenCalledWith(emailUidOf(PILOT))
      rateLimiter.acquire.mockResolvedValue(false)
      const response = await submit()
      expect(response.status).toBe(429)
      expect((await errorOf(response)).details).toEqual({ reason: 'rate-limited' })
      expect(deps.repository.stored.size).toBe(1)
    })

    it.each([
      ['a missing field', { flightType: '' }],
      ['a date in the past', { plannedDate: '2020-01-01' }],
      ['an unknown runway', { runwayType: 'X' }]
    ])('refuses %s and gives the slot back', async (_, change) => {
      const response = await submit({ ...INPUT, ...change })
      expect(response.status).toBe(400)
      expect((await errorOf(response)).details).toEqual({ reason: 'invalid-request' })
      expect(rateLimiter.release).toHaveBeenCalledWith(emailUidOf(PILOT))
    })

    it('refuses a body that is no JSON object', async () => {
      expect((await submit([INPUT])).status).toBe(400)
      expect(rateLimiter.acquire).not.toHaveBeenCalled()
    })

    it('answers 500 without the reason when saving fails, and gives the slot back', async () => {
      deps.repository.save = async () => { throw new Error('database down') }
      const response = await submit()
      expect(response.status).toBe(500)
      expect(await errorOf(response)).toEqual({ code: 'internal', message: 'Internal error' })
      expect(rateLimiter.release).toHaveBeenCalledTimes(1)
    })

    it('lists only the pilot\'s own requests, without who answered and the status links', async () => {
      await submit()
      await submit(INPUT, { headers: bearer(ALL, 'other@example.com') })
      Object.assign(deps.repository.stored.get('-N1'), { status: 'approved', reviewedBy: 'admin@aero.ch' })

      const { requests } = await (await call('GET', '/api/app/ppr/requests')).json()
      expect(requests).toHaveLength(1)
      expect(requests[0]).toMatchObject({ key: '-N1', status: 'approved', automatic: false, canWithdraw: false })
      const text = JSON.stringify(requests)
      ;['admin@aero.ch', PILOT, 'statusTokens', 'Muster'].forEach(secret => expect(text).not.toContain(secret))
    })

    it('lists the closures that have not ended', async () => {
      answerSettings.closures = [
        { from: '2020-01-01', to: '2020-01-02', reason: 'Vorbei' },
        { from: TOMORROW, to: TOMORROW, reason: 'Pistenarbeiten' }
      ]
      expect(await (await call('GET', '/api/app/ppr/closures')).json()).toEqual({
        closures: [{ from: TOMORROW, to: TOMORROW, reason: 'Pistenarbeiten' }]
      })
    })

    it('withdraws the pilot\'s own pending request', async () => {
      await submit()
      const response = await call('DELETE', '/api/app/ppr/requests/-N1')
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ deleted: true })
      expect(deps.repository.stored.size).toBe(0)
    })

    it('answers another pilot\'s request like one that does not exist', async () => {
      await submit(INPUT, { headers: bearer(ALL, 'other@example.com') })
      const answers = await Promise.all(['-N1', '-N9', 'bad.key'].map(async key => {
        const response = await call('DELETE', `/api/app/ppr/requests/${key}`)
        return { status: response.status, error: await errorOf(response) }
      }))
      const expected = {
        status: 404,
        error: { code: 'not-found', message: 'PPR request not found', details: { reason: 'not-found' } }
      }
      expect(answers).toEqual([expected, expected, expected])
      expect(deps.repository.stored.size).toBe(1)
    })

    it('does not withdraw an answered request', async () => {
      await submit()
      deps.repository.stored.get('-N1').status = 'approved'
      const response = await call('DELETE', '/api/app/ppr/requests/-N1')
      expect(response.status).toBe(409)
      expect((await errorOf(response)).details).toEqual({ reason: 'not-pending' })
    })
  })
})
