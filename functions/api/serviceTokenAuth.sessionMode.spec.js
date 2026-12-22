/** @jest-environment node */
'use strict';

// FA3: the routes of a Flightbox job (service token) that admins call
// too (serviceTokenOrAdminAuth). Today a bearer that is no JWT is taken
// for a service token, so an instance session (43 characters of
// base64url, no dot) would never reach the admin check. Under
// firebaseAuth: false (legacyAuth of createFbAuth in authMode 'session')
// a bearer that is not the service token but has the shape of a session
// token goes to its fbAdminAuth; any other is refused as today (401
// invalid_token); the service token works as today, also when it looks
// like a session token. Firebase mode is unchanged
// (serviceTokenAuth.spec.js).

jest.mock('firebase-admin/auth', () => ({
  getAuth: jest.fn(() => {
    throw new Error('getAuth used under firebaseAuth: false');
  }),
}));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));
jest.mock('../projectConfig', () => ({
  loadProjectConfig: jest.fn(() => ({ reportApiEnabled: false, movementDetectionEnabled: false, firebaseAuth: true })),
  runtimeProjectId: jest.fn(),
  readDeployedFeatures: jest.fn(() => ({ movementDetectionEnabled: false })),
}));

const crypto = require('crypto');
const express = require('express');
const { getAuth } = require('firebase-admin/auth');
const { loadProjectConfig } = require('../projectConfig');
const { serviceTokenOrAdminAuth } = require('./serviceTokenAuth');
const { createFbAuth } = require('./fbAuth');
const { listen } = require('./http/testing/listen');
const {
  PERSONAL_EMAIL, ADMIN_EMAIL, ADMIN_KEY, SHARED_ACCESS_TOKENS, GUEST_REQUEST, poisonedAuth, issueTestSession, personalRequest,
} = require('./http/testing/sessionAuth');
const { createMemoryDb } = require('../apiKeys/testing/memoryDb');
const { createMemorySessionStore } = require('../sessions/adapters/memorySessionStore');

const T0 = Date.parse('2027-01-10T08:00:00.000Z');
const PATH = '/serviceTokens/movementDetection';
// A service token of the same shape as a session token
const SERVICE_TOKEN = crypto.randomBytes(32).toString('base64url');
const sha256 = value => crypto.createHash('sha256').update(value, 'utf8').digest('hex');

describe('functions', () => {
  describe('api/serviceTokenAuth under firebaseAuth: false', () => {
    let poisoned;
    let sessions;
    let server;
    let db;
    let store;

    async function serve(options) {
      const app = express();
      app.put('/ingest', serviceTokenOrAdminAuth(PATH, 'movement-detection', options),
        (req, res) => res.json({ serviceCaller: req.serviceCaller || null, fbUserId: req.fbUserId || null }));
      return listen(app);
    }

    beforeEach(async () => {
      jest.clearAllMocks();
      poisoned = poisonedAuth();
      sessions = createMemorySessionStore({ accessTokens: SHARED_ACCESS_TOKENS });
      db = createMemoryDb({
        admins: { [ADMIN_KEY]: true },
        serviceTokens: { movementDetection: { sha256: sha256(SERVICE_TOKEN) } },
      });
      store = sessions;
      jest.spyOn(store, 'get');
      server = await serve({
        db: () => db,
        legacyAuth: createFbAuth({ auth: poisoned.auth, db: () => db, authMode: 'session', sessions, now: () => T0 }),
      });
    });

    afterEach(async () => {
      await server.close();
      expect(poisoned.touched).toEqual([]);
      expect(getAuth).not.toHaveBeenCalled();
    });

    const issue = request => issueTestSession({ store: sessions, now: () => T0, request });
    const put = token => server.request('/ingest', { method: 'PUT', headers: { Authorization: `Bearer ${token}` } });

    it('lets the service token through, as today', async () => {
      const response = await put(SERVICE_TOKEN);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ serviceCaller: 'movement-detection', fbUserId: null });
    });

    it('lets an admin\'s session through the admin check', async () => {
      const { token } = await issue(personalRequest(ADMIN_EMAIL));

      const response = await put(token);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ serviceCaller: null, fbUserId: ADMIN_KEY });
    });

    it.each([
      ['a pilot', () => personalRequest(PERSONAL_EMAIL)],
      ['the guest', () => GUEST_REQUEST],
    ])('refuses the session of %s (403)', async (_, request) => {
      const { token } = await issue(request());

      expect((await put(token)).status).toBe(403);
    });

    it('refuses a session-shaped bearer that is neither (401)', async () => {
      expect((await put(crypto.randomBytes(32).toString('base64url'))).status).toBe(401);
    });

    it.each([
      ['a wrong service token of 40 characters', 'x'.repeat(40)],
      ['a garbled service token', `${SERVICE_TOKEN}!`],
    ])('refuses %s as in Firebase mode, without a session lookup', async (_, token) => {
      const response = await put(token);

      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toBe('Bearer error="invalid_token"');
      expect(await response.json()).toEqual({ error: 'invalid_token' });
      expect(store.get).not.toHaveBeenCalled();
    });

    it('needs the composition\'s legacyAuth: it reads no project config of its own', () => {
      loadProjectConfig.mockClear();

      expect(() => serviceTokenOrAdminAuth(PATH, 'movement-detection', { db: () => db })).toThrow('needs legacyAuth');
      expect(() => serviceTokenOrAdminAuth(PATH, 'movement-detection', {
        db: () => db, legacyAuth: { fbAdminAuth: () => undefined },
      })).toThrow('serviceTokenOrAdminAuth needs authMode');
      expect(loadProjectConfig).not.toHaveBeenCalled();
    });
  });
});
