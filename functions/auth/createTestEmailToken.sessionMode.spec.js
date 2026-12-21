/** @jest-environment node */
'use strict';

// FA4: the test sign-in of the Cypress project (createTestEmailToken,
// exported only with test-config.generated.js, answers only with
// TESTING_ENABLED=true) by the auth mode of the project config
// (loadProjectConfig, authModeOf), decided when the module loads. With
// firebaseAuth: false it issues a PERSONAL instance session for its fixed
// test address into the Realtime Database store, answers
// {sessionToken, expiresAt, absoluteExpiresAt, kind}, never cached, and
// never calls Firebase Authentication. With Firebase it stays as it is
// (createTestEmailToken.spec.js).

jest.mock('firebase-functions/v2/https', () => ({ onRequest: jest.fn((options, handler) => handler) }));
jest.mock('firebase-functions/v2', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), log: jest.fn() } }));
jest.mock('firebase-functions/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), log: jest.fn(), debug: jest.fn() }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));
jest.mock('../projectConfig', () => ({
  loadProjectConfig: jest.fn(),
  readDeployedFeatures: jest.fn(),
  runtimeProjectId: jest.fn(() => 'cypress-testing'),
}));

const express = require('express');
const { listen } = require('../api/http/testing/listen');
const { createMemoryRtdb } = require('../testing/memoryRtdb');
const { createRtdbSessionStore, PATH: SESSIONS } = require('../sessions/adapters/rtdbSessionStore');
const { verifySession } = require('../sessions/application/verifySession');
const { ABSOLUTE_LIFETIME_MS, IDLE_LIFETIME_MS } = require('../sessions/domain/session');
const { poisonedAuth, leaksOf, loggedTexts } = require('../api/http/testing/sessionAuth');

const TEST_EMAIL = 'cypress-pilot@example.com';

describe('functions', () => {
  describe('auth/createTestEmailToken under firebaseAuth: false (FA4)', () => {
    let server;
    let consoleSpies;

    beforeEach(() => {
      consoleSpies = ['log', 'info', 'warn', 'error'].map(level => jest.spyOn(console, level).mockImplementation(() => undefined));
    });

    afterEach(async () => {
      consoleSpies.forEach(spy => spy.mockRestore());
      delete process.env.TESTING_ENABLED;
      if (server) {
        await server.close();
        server = null;
      }
    });

    async function start() {
      const db = createMemoryRtdb();
      const poisoned = poisonedAuth();
      let handler;
      jest.isolateModules(() => {
        const projectConfig = require('../projectConfig');
        projectConfig.loadProjectConfig.mockReturnValue({ firebaseProjectId: 'cypress-testing', firebaseAuth: false });
        projectConfig.readDeployedFeatures.mockReturnValue({ movementDetectionEnabled: false, firebaseAuth: false });
        require('firebase-admin/auth').getAuth.mockImplementation(poisoned.auth);
        require('firebase-admin/database').getDatabase.mockReturnValue(db);
        handler = require('./createTestEmailToken').createTestEmailToken;
      });
      const app = express();
      app.use(express.json());
      app.use((req, res) => handler(req, res));
      server = await listen(app);
      const request = async (method = 'POST') => {
        const response = await server.request('/', { method, signal: AbortSignal.timeout(2000) });
        const text = await response.text();
        return { status: response.status, cacheControl: response.headers.get('cache-control'), text, body: text ? JSON.parse(text) : null };
      };
      const sessions = createRtdbSessionStore({ db: () => db });
      return { db, sessions, poisoned, request, stored: () => db.read(SESSIONS) || {} };
    }

    it.each([[undefined], ['false'], ['1']])('answers 403 and issues nothing with TESTING_ENABLED=%s', async (value) => {
      if (value !== undefined) {
        process.env.TESTING_ENABLED = value;
      }
      const { poisoned, request, stored } = await start();

      const answer = await request();

      expect(answer.status).toBe(403);
      expect(answer.text).not.toContain('sessionToken');
      expect(stored()).toEqual({});
      expect(poisoned.touched).toEqual([]);
    });

    it('answers 405 to another method and issues nothing', async () => {
      process.env.TESTING_ENABLED = 'true';
      const { request, stored } = await start();
      expect((await request('GET')).status).toBe(405);
      expect(stored()).toEqual({});
    });

    it('issues a personal session of the fixed test address, never cached, without Firebase', async () => {
      process.env.TESTING_ENABLED = 'true';
      const { sessions, poisoned, request, stored } = await start();

      const answer = await request();

      expect(answer.status).toBe(200);
      expect(answer.cacheControl).toMatch(/no-store/);
      expect(Object.keys(answer.body).sort()).toEqual(['absoluteExpiresAt', 'expiresAt', 'kind', 'sessionToken']);
      expect(answer.body.kind).toBe('personal');
      const view = await verifySession({ store: sessions, now: Date.now, token: answer.body.sessionToken });
      expect(view).toEqual(expect.objectContaining({ kind: 'personal', email: TEST_EMAIL }));
      expect(answer.body.expiresAt).toBe(view.createdAt + IDLE_LIFETIME_MS);
      expect(answer.body.absoluteExpiresAt).toBe(view.createdAt + ABSOLUTE_LIFETIME_MS);
      expect(Object.keys(stored())).toHaveLength(1);
      expect(poisoned.touched).toEqual([]);
      expect(leaksOf(answer.body.sessionToken, loggedTexts(...consoleSpies))).toEqual([]);
    });

    it('answers 500 and issues nothing when the session store cannot be written', async () => {
      process.env.TESTING_ENABLED = 'true';
      const { db, poisoned, request, stored } = await start();
      db.failOn(SESSIONS, 'set', new Error('database offline'));

      const answer = await request();

      expect(answer.status).toBe(500);
      expect(answer.text).not.toMatch(/sessionToken|"token"/);
      expect(stored()).toEqual({});
      expect(poisoned.touched).toEqual([]);
    });
  });
});
