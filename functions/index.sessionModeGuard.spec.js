/** @jest-environment node */
'use strict';

// FA4 export guard, with the real modules: under firebaseAuth: false
// (readDeployedFeatures().firebaseAuth when functions/index.js loads,
// loadProjectConfig() for the handlers) nothing functions/index.js
// exports may reach Firebase Authentication. An Auth whose every use
// throws and is recorded (poisonedAuth) stays untouched while every export
// runs: the sign-ins of guests, kiosks and the central login issue
// instance sessions, the sign-out, the rotation triggers and the scheduled
// cleanup work on the Realtime Database store. The Firebase SDKs are
// replaced: firebase-functions' builders keep the handlers (.run), the
// database is in memory (testing/memoryRtdb.js) with the real session
// store on it, the central login is fake (centralSignIn/testing/
// fakeLogin.js). The export lists themselves: index.sessionMode.spec.js.

const SESSION_EXPORTS = Object.freeze([
  'auth',
  'revokeKioskSessionsOnTokenRotation',
  'revokeGuestSessionsOnTokenRotation',
  'api',
  'webhook',
  'setAssociatedMovementOnCreatedDeparture',
  'setAssociatedMovementOnCreatedArrival',
  'setAssociatedMovementOnUpdatedDeparture',
  'setAssociatedMovementOnUpdatedArrival',
  'movementChangesOnDepartureWrite',
  'movementChangesOnArrivalWrite',
  'movementChangesOnAssociationWrite',
  'scheduledAerodromesUpdate',
  'scheduledAircraftListUpdate',
  'setAssociatedMovementOnDeletedDeparture',
  'setAssociatedMovementOnDeletedArrival',
  'updateCustomsInvoiceRecipientsOnUpdate',
  'updateCustomsSelfDeclarationEmailsOnUpdate',
  'updateCustomsHomebasedAircraftOnUpdate',
  'enrichDepartureOnCreate',
  'enrichDepartureOnUpdate',
  'enrichArrivalOnCreate',
  'enrichArrivalOnUpdate',
  'updateArrivalPaymentStatusOnCardPaymentUpdate',
  'computeArrivalFeesOnWrite',
  'deriveLockDateIsoOnWrite',
  'cleanupExpiredSessions',
]);

const sorted = names => [...names].sort();

describe('functions', () => {
  describe('index under firebaseAuth: false, the real modules (FA4)', () => {
    const projects = require('../projects');
    const { buildServerConfig } = require('../tasks/generateServerConfig');
    const { createMemoryRtdb } = require('./testing/memoryRtdb');
    const { createRtdbSessionStore, PATH: SESSIONS } = require('./sessions/adapters/rtdbSessionStore');
    const { verifySession } = require('./sessions/application/verifySession');
    const { sessionKeyOf } = require('./sessions/domain/sessionToken');
    const { PATH: COUNTERPART_LIMITS, WINDOW_MS } = require('./movements/adapters/rtdbCounterpartLimiter');
    const { createFakeLogin, REQUEST } = require('./centralSignIn/testing/fakeLogin');
    const { listen } = require('./api/http/testing/listen');
    const {
      SHARED_ACCESS_TOKENS, GUEST_REQUEST, KIOSK_REQUEST, poisonedAuth, issueTestSession, personalRequest, leaksOf, loggedTexts,
    } = require('./api/http/testing/sessionAuth');

    const DAY = 24 * 60 * 60 * 1000;
    // The access tokens the shared test sessions are bound to
    const GUEST_TOKEN = SHARED_ACCESS_TOKENS.guest;
    const KIOSK_TOKEN = SHARED_ACCESS_TOKENS.kiosk;
    const CONFIG = Object.freeze({ ...buildServerConfig('lspl', projects.load('lspl'), 'test'), firebaseAuth: false });

    let exported;
    let poisoned;
    let touchedWhileLoading;
    let db;
    let store;
    let login;
    let loggers;
    let consoleSpies;
    let apiServer;
    let authServer;
    let testTokenServer;
    const realFetch = global.fetch;

    const builder = kind => (options, handler) => {
      const fn = (...args) => handler(...args);
      fn.kind = kind;
      fn.options = options;
      fn.run = handler;
      return fn;
    };

    const serve = handler => {
      const express = require('express');
      const app = express();
      app.use(express.json());
      app.use((req, res) => handler(req, res));
      return listen(app);
    };

    beforeAll(async () => {
      process.env.TESTING_ENABLED = 'true';
      consoleSpies = ['log', 'info', 'warn', 'error', 'debug'].map(level => jest.spyOn(console, level).mockImplementation(() => undefined));
      poisoned = poisonedAuth();
      db = createMemoryRtdb({ settings: { guestAccessToken: GUEST_TOKEN, kioskAccessToken: KIOSK_TOKEN } });
      store = createRtdbSessionStore({ db: () => db });
      login = createFakeLogin({ signInConfig: CONFIG.centralSignIn, loginConfig: CONFIG.centralLogin });
      // No network: the fake login, and the test servers on this machine
      global.fetch = async (resource, init) => {
        const url = String(resource instanceof Request ? resource.url : resource);
        if (url.startsWith('http://127.0.0.1:')) {
          return realFetch(resource, init);
        }
        const answer = await login.fetchImpl(url, init);
        if (answer === null) {
          throw new Error(`no network in this spec: ${new URL(url).host}`);
        }
        return answer;
      };
      jest.isolateModules(() => {
        const logger = {
          info: jest.fn(), warn: jest.fn(), error: jest.fn(), log: jest.fn(), debug: jest.fn(), write: jest.fn(),
        };
        jest.doMock('firebase-functions/v2/https', () => ({ onRequest: builder('https') }));
        jest.doMock('firebase-functions/v2/database', () => ({
          onValueWritten: builder('written'),
          onValueCreated: builder('created'),
          onValueUpdated: builder('updated'),
          onValueDeleted: builder('deleted'),
        }));
        jest.doMock('firebase-functions/v2/scheduler', () => ({ onSchedule: builder('schedule') }));
        jest.doMock('firebase-functions/v2', () => ({ logger }));
        jest.doMock('firebase-functions/logger', () => logger);
        jest.doMock('firebase-functions/params', () => ({
          defineString: (name, options) => ({ name, value: () => (options && options.default) || '' }),
        }));
        jest.doMock('firebase-admin/app', () => ({ initializeApp: jest.fn(), getApp: jest.fn() }));
        jest.doMock('firebase-admin/auth', () => ({ getAuth: (...args) => poisoned.auth(...args) }));
        jest.doMock('firebase-admin/database', () => ({ getDatabase: () => db }));
        jest.doMock('./projectConfig', () => ({
          ...jest.requireActual('./projectConfig'),
          loadProjectConfig: () => CONFIG,
          readDeployedFeatures: () => ({ movementDetectionEnabled: false, firebaseAuth: false }),
          runtimeProjectId: () => CONFIG.firebaseProjectId,
        }));
        jest.doMock('./test-config.generated.js', () => true, { virtual: true });
        exported = require('./index');
        loggers = [logger];
      });
      touchedWhileLoading = [...poisoned.touched];
      apiServer = await serve(exported.api);
      authServer = await serve(exported.auth);
      testTokenServer = exported.createTestEmailToken ? await serve(exported.createTestEmailToken) : null;
    });

    afterAll(async () => {
      global.fetch = realFetch;
      delete process.env.TESTING_ENABLED;
      consoleSpies.forEach(spy => spy.mockRestore());
      await Promise.all([apiServer, authServer, testTokenServer].filter(Boolean).map(server => server.close()));
    });

    const allLogged = () => [...loggedTexts(...loggers.flatMap(logger => Object.values(logger))), ...loggedTexts(...consoleSpies)];

    const request = async (server, method, url, { token, body } = {}) => {
      const response = await server.request(url, {
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(3000),
      });
      const text = await response.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch (e) {
        json = null;
      }
      return { status: response.status, text, body: json };
    };
    const signedIn = async token => (await request(apiServer, 'GET', '/api/users/me/session', { token })).status === 200;
    const verified = token => verifySession({ store, now: Date.now, token });

    it('exports exactly the session mode\'s functions (and the test sign-in of the test config)', () => {
      expect(sorted(Object.keys(exported))).toEqual(sorted([...SESSION_EXPORTS, 'createTestEmailToken']));
    });

    it('touched no Auth while loading', () => {
      expect(touchedWhileLoading).toEqual([]);
    });

    it('schedules cleanupExpiredSessions in europe-west1', () => {
      expect(exported.cleanupExpiredSessions.kind).toBe('schedule');
      expect(exported.cleanupExpiredSessions.options).toEqual(expect.objectContaining({ region: 'europe-west1' }));
      expect(typeof exported.cleanupExpiredSessions.options.schedule).toBe('string');
    });

    it('auth: signs guests and kiosks in with sessions, refuses static, without Firebase', async () => {
      const guest = await request(authServer, 'POST', '/', { body: { mode: 'guest_token', token: GUEST_TOKEN } });
      const kiosk = await request(authServer, 'POST', '/', { body: { mode: 'kiosk_token', token: KIOSK_TOKEN } });
      const wrong = await request(authServer, 'POST', '/', { body: { mode: 'guest_token', token: 'wrong' } });
      const staticMode = await request(authServer, 'POST', '/', { body: { mode: 'static', username: 'a', password: 'b' } });

      expect([guest.status, kiosk.status]).toEqual([200, 200]);
      expect((await verified(guest.body.sessionToken)).kind).toBe('guest');
      expect((await verified(kiosk.body.sessionToken)).kind).toBe('kiosk');
      expect(wrong.body && wrong.body.sessionToken).toBeFalsy();
      expect(staticMode.status).toBe(400);
      expect(await signedIn(guest.body.sessionToken)).toBe(true);
      expect(await signedIn(kiosk.body.sessionToken)).toBe(true);
      expect(poisoned.touched).toEqual([]);
    });

    it('api: the central sign-ins issue personal sessions that sign out, without Firebase', async () => {
      const silent = await request(apiServer, 'POST', '/api/auth/central', { body: REQUEST });
      const withToken = await request(apiServer, 'POST', '/api/auth/central/token', { body: { token: login.signInToken() } });

      expect([silent.status, withToken.status]).toEqual([200, 200]);
      for (const answer of [silent, withToken]) {
        expect(answer.body).toEqual(expect.objectContaining({ kind: 'personal', sessionToken: expect.any(String) }));
        expect(answer.body).not.toHaveProperty('token');
        expect(await verified(answer.body.sessionToken)).toEqual(expect.objectContaining({ email: 'pilot@example.com' }));
        expect(await signedIn(answer.body.sessionToken)).toBe(true);
      }

      const signOut = await request(apiServer, 'POST', '/api/auth/session/sign-out', { token: silent.body.sessionToken });

      expect(signOut.status).toBe(204);
      expect(await signedIn(silent.body.sessionToken)).toBe(false);
      expect(await signedIn(withToken.body.sessionToken)).toBe(true);
      expect(poisoned.touched).toEqual([]);
      expect(leaksOf(silent.body.sessionToken, allLogged())).toEqual([]);
    });

    it.each([
      ['revokeGuestSessionsOnTokenRotation', 'guest'],
      ['revokeKioskSessionsOnTokenRotation', 'kiosk'],
    ])('%s revokes the %s sessions alone, without Firebase', async (name, kind) => {
      const issue = async issued => (await issueTestSession({ store, now: Date.now, request: issued })).token;
      const tokens = { guest: await issue(GUEST_REQUEST), kiosk: await issue(KIOSK_REQUEST), personal: await issue(personalRequest()) };

      await exported[name].run({ data: { before: { val: () => 'old' }, after: { val: () => 'new' } } });

      expect(await verified(tokens[kind])).toBeNull();
      for (const other of Object.keys(tokens).filter(other => other !== kind)) {
        expect(await verified(tokens[other])).not.toBeNull();
      }
      expect(poisoned.touched).toEqual([]);
    });

    it('cleanupExpiredSessions removes the expired sessions on the Realtime Database, logs counts only', async () => {
      const expired = (await issueTestSession({ store, now: () => Date.now() - 31 * DAY, request: personalRequest() })).token;
      const live = (await issueTestSession({ store, now: Date.now, request: personalRequest() })).token;
      const loggedBefore = allLogged().length;

      await exported.cleanupExpiredSessions.run({ scheduleTime: new Date().toISOString() });

      expect(db.read(`${SESSIONS}/${sessionKeyOf(expired)}`)).toBeNull();
      expect(await verified(live)).not.toBeNull();
      const logged = allLogged().slice(loggedBefore);
      expect(logged.length).toBeGreaterThan(0);
      expect(logged.filter(text => /[0-9a-f]{64}/.test(text))).toEqual([]);
      expect([expired, live].flatMap(token => leaksOf(token, logged))).toEqual([]);
      expect(poisoned.touched).toEqual([]);
    });

    // Today cleanupExpiredSignInCodes, exported with Firebase alone, also
    // prunes the counterpart checks' limits of the pilot app
    // (movements/adapters/rtdbCounterpartLimiter.js); the pilot app's
    // counterpart check runs in session mode too.
    it('a scheduled function of the session mode prunes the counterpart limits whose hour has passed', async () => {
      await db.ref(COUNTERPART_LIMITS).set({
        old: { windowStart: Date.now() - WINDOW_MS - 1000, count: 3 },
        running: { windowStart: Date.now(), count: 1 },
      });

      for (const name of Object.keys(exported).filter(name => exported[name].kind === 'schedule')) {
        try {
          await Promise.race([exported[name].run({}), new Promise(resolve => setTimeout(resolve, 2000))]);
        } catch (e) {
          // The updates of the aerodromes and the aircraft list need the network
        }
      }

      expect(Object.keys(db.read(COUNTERPART_LIMITS) || {})).toEqual(['running']);
    });

    it('createTestEmailToken issues a personal session of the test address, without Firebase', async () => {
      expect(testTokenServer).not.toBeNull();
      const answer = await request(testTokenServer, 'POST', '/');

      expect(answer.status).toBe(200);
      expect(answer.body).not.toHaveProperty('token');
      expect(await verified(answer.body.sessionToken)).toEqual(expect.objectContaining({
        kind: 'personal', email: 'cypress-pilot@example.com',
      }));
      expect(poisoned.touched).toEqual([]);
    });

    // Every export once more, with what it may get: nothing reaches Auth
    it('no export touches Firebase Authentication, whatever it is called with', async () => {
      const params = {
        departureId: 'd1', arrivalId: 'a1', movementId: 'm1', statusId: 's1', paymentId: 'p1', collection: 'departures', movementKey: 'k1',
      };
      const snapshot = value => ({ val: () => value, exists: () => value !== null, key: 'k1', ref: db.ref('x') });
      const event = { params, data: { ...snapshot({ a: 1 }), before: snapshot(null), after: snapshot({ a: 1 }) } };
      const bodies = [{}, { mode: 'guest_token', token: GUEST_TOKEN }, { mode: 'static', username: 'a', password: 'b' }, { email: 'pilot@example.com' }];
      const tokens = [undefined, 'A'.repeat(43), 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1In0.c2ln'];

      for (const [name, fn] of Object.entries(exported)) {
        if (fn.kind === 'https') {
          const server = await serve(fn);
          try {
            for (const body of bodies) {
              for (const token of tokens) {
                await request(server, 'POST', '/', { body, token }).catch(() => undefined);
              }
            }
          } finally {
            await server.close();
          }
        } else {
          try {
            await Promise.race([fn.run(fn.kind === 'schedule' ? {} : event), new Promise(resolve => setTimeout(resolve, 2000))]);
          } catch (e) {
            // Only whether it touched Auth counts here
          }
        }
        expect([name, poisoned.touched]).toEqual([name, []]);
      }
    }, 60000);
  });
});
