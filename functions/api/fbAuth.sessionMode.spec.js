/** @jest-environment node */
'use strict';

// FA3: the legacy middlewares of fbAuth.js by the switch firebaseAuth
// (api/http/authMode.js). They guard the customs routes, the API keys,
// the reports' admin fallback, the movement detections' admin and
// service-token fallback and the PPR routes.
//
// createFbAuth({auth, db, authMode, sessions, now}) gives
// {authMode, fbAuth, fbAdminAuth, fbAuthExcludingShared,
// fbAdminOrReadAccessAuth}; authMode is required (functions/api/index.js
// decides it once). The module's own exports are a shim of the project
// config's mode (loadProjectConfig, authModeOf), made on first use.
//  - 'firebase': exactly as today (fbAuth.spec.js stays as
//    it is); the session store is never read.
//  - 'session': a session token of this instance is verified with
//    functions/sessions verifySession; anything else, a valid Firebase ID
//    token included, is 401, and Firebase Authentication is never used.
//    The request then carries
//      personal: fbUserId = emailKey(e-mail), fbUserEmail = the e-mail,
//                fbUserEmailVerified = true
//      guest/kiosk: fbUserId = 'guest'/'kiosk', no fbUserEmail,
//                fbUserEmailVerified = false
//    and fbSignInProvider = 'session' (the instance's own sign-ins; the
//    PPR route without login takes it like 'custom' today). A refused
//    token is answered 401 with WWW-Authenticate: Bearer; a store that
//    cannot be read 500 (an outage is no sign-out).

jest.mock('firebase-functions/logger', () => ({
  error: jest.fn(), warn: jest.fn(), info: jest.fn(), log: jest.fn(), debug: jest.fn(),
}));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));
jest.mock('../projectConfig', () => ({
  loadProjectConfig: jest.fn(() => ({ reportApiEnabled: false, movementDetectionEnabled: false, firebaseAuth: true })),
  runtimeProjectId: jest.fn(),
  readDeployedFeatures: jest.fn(() => ({ movementDetectionEnabled: false })),
}));

const crypto = require('crypto');
const express = require('express');
const logger = require('firebase-functions/logger');
const { getAuth } = require('firebase-admin/auth');
const { getDatabase } = require('firebase-admin/database');
const { loadProjectConfig } = require('../projectConfig');
const { listen } = require('./http/testing/listen');
const {
  PERSONAL_EMAIL, PERSONAL_KEY, ADMIN_EMAIL, ADMIN_KEY, FIREBASE_ID_TOKEN, SHARED_ACCESS_TOKENS, GUEST_REQUEST, KIOSK_REQUEST,
  poisonedAuth, issueTestSession, personalRequest, leaksOf, loggedTexts,
} = require('./http/testing/sessionAuth');
const { createMemoryDb } = require('../apiKeys/testing/memoryDb');
const { createMemorySessionStore } = require('../sessions/adapters/memorySessionStore');
const { createRtdbSessionStore } = require('../sessions/adapters/rtdbSessionStore');
const { revokeSession } = require('../sessions/application/revokeSession');
const { IDLE_LIFETIME_MS } = require('../sessions/domain/session');

const T0 = Date.parse('2027-01-10T08:00:00.000Z');
const LISTED_EMAIL = 'flugleiter@example.com';
const LISTED_KEY = 'flugleiter@example%2Ecom';
const MIDDLEWARES = ['fbAuth', 'fbAdminAuth', 'fbAuthExcludingShared', 'fbAdminOrReadAccessAuth'];

// What the middleware left on the request, `undefined` kept apart from absent
function fieldsOf(req) {
  const fields = {};
  ['fbUserId', 'fbUserEmail', 'fbUserEmailVerified', 'fbSignInProvider'].forEach((name) => {
    fields[name] = req[name] === undefined ? '<undefined>' : req[name];
  });
  return fields;
}

describe('functions', () => {
  describe('api/fbAuth by the switch firebaseAuth', () => {
    let consoleSpies;

    beforeEach(() => {
      jest.clearAllMocks();
      consoleSpies = ['log', 'info', 'warn', 'error'].map(level => jest.spyOn(console, level).mockImplementation(() => undefined));
    });

    afterEach(() => consoleSpies.forEach(spy => spy.mockRestore()));

    const expectNoLeak = (token, ...texts) => {
      const logged = [
        ...loggedTexts(logger.error, logger.warn, logger.info, logger.log, logger.debug),
        ...loggedTexts(...consoleSpies),
      ];
      expect(leaksOf(token, [...texts, ...logged])).toEqual([]);
    };

    // An express app with one route per middleware: /<name> answers the
    // request fields the middleware set.
    async function serve(middlewares) {
      const app = express();
      MIDDLEWARES.forEach((name) => {
        app.get(`/${name}`, middlewares[name], (req, res) => res.json(fieldsOf(req)));
      });
      return listen(app);
    }

    async function call(server, name, token, headers = {}) {
      const response = await server.request(`/${name}`, {
        headers: { ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }), ...headers },
      });
      const text = await response.text();
      let body = text;
      try {
        body = JSON.parse(text);
      } catch (e) {
        // plain-text refusals, as today
      }
      return { response, status: response.status, text, body };
    }

    describe('session mode (createFbAuth)', () => {
      let clock;
      let store;
      let db;
      let poisoned;
      let server;

      beforeEach(async () => {
        clock = { at: T0 };
        store = createMemorySessionStore({ accessTokens: SHARED_ACCESS_TOKENS });
        jest.spyOn(store, 'get');
        db = createMemoryDb({
          admins: { [ADMIN_KEY]: true },
          settings: { readAccess: { [LISTED_KEY]: true } },
        });
        poisoned = poisonedAuth();
        const { createFbAuth } = require('./fbAuth');
        server = await serve(createFbAuth({
          auth: poisoned.auth, db: () => db, authMode: 'session', sessions: store, now: () => clock.at,
        }));
      });

      afterEach(async () => {
        await server.close();
        expect(poisoned.touched).toEqual([]);
        expect(getAuth).not.toHaveBeenCalled();
      });

      const issue = request => issueTestSession({ store, now: () => clock.at, request });

      it.each([
        [
          'a personal session', () => personalRequest(PERSONAL_EMAIL),
          { fbUserId: PERSONAL_KEY, fbUserEmail: PERSONAL_EMAIL, fbUserEmailVerified: true, fbSignInProvider: 'session' },
        ],
        [
          'a personal session issued for a mixed-case address', () => personalRequest(' Pilot@Example.COM'),
          { fbUserId: PERSONAL_KEY, fbUserEmail: PERSONAL_EMAIL, fbUserEmailVerified: true, fbSignInProvider: 'session' },
        ],
        [
          'the guest session', () => GUEST_REQUEST,
          { fbUserId: 'guest', fbUserEmail: '<undefined>', fbUserEmailVerified: false, fbSignInProvider: 'session' },
        ],
        [
          'the kiosk session', () => KIOSK_REQUEST,
          { fbUserId: 'kiosk', fbUserEmail: '<undefined>', fbUserEmailVerified: false, fbSignInProvider: 'session' },
        ],
      ])('fbAuth sets the request fields of %s', async (_, request, expected) => {
        const { token } = await issue(request());

        const answer = await call(server, 'fbAuth', token);

        expect(answer.status).toBe(200);
        expect(answer.body).toEqual(expected);
        expectNoLeak(token, answer.text);
      });

      // [middleware, session, status]: 200 means the middleware let it through
      it.each([
        ['fbAdminAuth', 'admin', 200],
        ['fbAdminAuth', 'pilot', 403],
        ['fbAdminAuth', 'listed', 403],
        ['fbAdminAuth', 'guest', 403],
        ['fbAdminAuth', 'kiosk', 403],
        ['fbAuthExcludingShared', 'admin', 200],
        ['fbAuthExcludingShared', 'pilot', 200],
        ['fbAuthExcludingShared', 'guest', 403],
        ['fbAuthExcludingShared', 'kiosk', 403],
        ['fbAdminOrReadAccessAuth', 'admin', 200],
        ['fbAdminOrReadAccessAuth', 'listed', 200],
        ['fbAdminOrReadAccessAuth', 'pilot', 403],
        ['fbAdminOrReadAccessAuth', 'guest', 403],
        ['fbAdminOrReadAccessAuth', 'kiosk', 403],
      ])('%s answers the %s session %i', async (name, who, status) => {
        const requests = {
          admin: personalRequest(ADMIN_EMAIL),
          pilot: personalRequest(PERSONAL_EMAIL),
          listed: personalRequest(LISTED_EMAIL),
          guest: GUEST_REQUEST,
          kiosk: KIOSK_REQUEST,
        };
        const { token } = await issue(requests[who]);

        const answer = await call(server, name, token);

        expect(answer.status).toBe(status);
        expectNoLeak(token, answer.text);
      });

      it('reads the admin entry of the e-mail key', async () => {
        const { token } = await issue(personalRequest(ADMIN_EMAIL));

        const answer = await call(server, 'fbAdminAuth', token);

        expect(answer.status).toBe(200);
        expect(answer.body.fbUserId).toBe(ADMIN_KEY);
      });

      it.each(MIDDLEWARES)('%s answers 401 without an Authorization header, as today', async (name) => {
        const answer = await call(server, name);

        expect(answer.status).toBe(401);
        expect(answer.text).toBe('Unauthorized');
        expect(store.get).not.toHaveBeenCalled();
      });

      it.each(MIDDLEWARES)('%s answers 401 for another scheme, as today', async (name) => {
        const { token } = await issue(personalRequest(ADMIN_EMAIL));

        const answer = await call(server, name, undefined, { Authorization: `Basic ${token}` });

        expect(answer.status).toBe(401);
        expect(answer.text).toBe('Unauthorized');
        expect(store.get).not.toHaveBeenCalled();
        expectNoLeak(token, answer.text);
      });

      const refused = {
        'an unknown session token': async () => crypto.randomBytes(32).toString('base64url'),
        'a revoked session': async () => {
          const { token } = await issue(personalRequest(ADMIN_EMAIL));
          await revokeSession({ store, token });
          return token;
        },
        'an expired session': async () => {
          const { token } = await issue(personalRequest(ADMIN_EMAIL));
          clock.at = T0 + IDLE_LIFETIME_MS + 1;
          return token;
        },
        'a malformed token': async () => 'A'.repeat(42),
        'a Firebase ID token': async () => FIREBASE_ID_TOKEN,
      };

      describe.each(MIDDLEWARES)('%s', (name) => {
        it.each(Object.keys(refused))('answers 401 with WWW-Authenticate for %s', async (what) => {
          const token = await refused[what]();

          const answer = await call(server, name, token);

          expect(answer.status).toBe(401);
          expect(answer.text).toBe('Unauthorized');
          expect(answer.response.headers.get('www-authenticate')).toBe('Bearer');
          expectNoLeak(token, answer.text);
        });

        it('answers 500, not 401, when the session store cannot be read', async () => {
          const { token } = await issue(personalRequest(ADMIN_EMAIL));
          store.get.mockRejectedValueOnce(new Error('database unreachable'));

          const answer = await call(server, name, token);

          expect(answer.status).toBe(500);
          expect(answer.text).toBe('Internal Server Error');
          expect(answer.response.headers.get('www-authenticate')).toBeNull();
          expectNoLeak(token, answer.text);
        });
      });

      it('does not read the store for a Firebase ID token', async () => {
        await call(server, 'fbAuth', FIREBASE_ID_TOKEN);

        expect(store.get).not.toHaveBeenCalled();
      });
    });

    describe('firebase mode (createFbAuth)', () => {
      let store;
      let verifyIdToken;
      let server;

      beforeEach(async () => {
        store = createMemorySessionStore({ accessTokens: SHARED_ACCESS_TOKENS });
        jest.spyOn(store, 'get');
        verifyIdToken = jest.fn(async (token) => {
          if (token !== 'token-u1') {
            throw Object.assign(new Error('Decoding Firebase ID token failed'), { code: 'auth/argument-error' });
          }
          return { uid: 'u1', email: PERSONAL_EMAIL, email_verified: true, firebase: { sign_in_provider: 'custom' } };
        });
        const db = createMemoryDb({ admins: { u1: true } });
        const { createFbAuth } = require('./fbAuth');
        server = await serve(createFbAuth({
          auth: () => ({ verifyIdToken }), db: () => db, authMode: 'firebase', sessions: store, now: () => T0,
        }));
      });

      afterEach(() => server.close());

      it('verifies Firebase ID tokens with Firebase, as today', async () => {
        const answer = await call(server, 'fbAdminAuth', 'token-u1');

        expect(answer.status).toBe(200);
        expect(answer.body).toEqual({
          fbUserId: 'u1', fbUserEmail: PERSONAL_EMAIL, fbUserEmailVerified: true, fbSignInProvider: 'custom',
        });
        expect(verifyIdToken).toHaveBeenCalledWith('token-u1', true);
        expect(store.get).not.toHaveBeenCalled();
      });

      it('takes a session token for an ID token, which Firebase rejects (401, no header, as today)', async () => {
        const { token } = await issueTestSession({ store, now: () => T0, request: personalRequest() });

        const answer = await call(server, 'fbAuth', token);

        expect(answer.status).toBe(401);
        expect(answer.text).toBe('Unauthorized');
        expect(verifyIdToken).toHaveBeenCalledWith(token, true);
        expect(store.get).not.toHaveBeenCalled();
      });
    });

    describe('the exports of the module follow the project config', () => {
      let db;

      // The module loaded afresh with `config` as the project config; the
      // Admin SDK's getDatabase gives the in-memory database.
      function loadWith(config) {
        loadProjectConfig.mockReturnValue(config);
        getDatabase.mockReturnValue(db);
        let loaded;
        jest.isolateModules(() => {
          loaded = require('./fbAuth');
        });
        return loaded;
      }

      beforeEach(() => {
        db = createMemoryDb({ admins: { [ADMIN_KEY]: true, u1: true } });
      });

      it('authenticates with the sessions in the Realtime Database where firebaseAuth is false', async () => {
        getAuth.mockImplementation(() => {
          throw new Error('getAuth used under firebaseAuth: false');
        });
        const middlewares = loadWith({ firebaseProjectId: 'lspl-test', firebaseAuth: false });
        const { token } = await issueTestSession({
          store: createRtdbSessionStore({ db: () => db }), now: Date.now, request: personalRequest(ADMIN_EMAIL),
        });
        const server = await serve(middlewares);
        try {
          const admin = await call(server, 'fbAdminAuth', token);
          const firebase = await call(server, 'fbAdminAuth', FIREBASE_ID_TOKEN);

          expect(admin.status).toBe(200);
          expect(admin.body.fbUserId).toBe(ADMIN_KEY);
          expect(firebase.status).toBe(401);
          expect(getAuth).not.toHaveBeenCalled();
        } finally {
          await server.close();
        }
      });

      it.each([
        ['firebaseAuth: true', { firebaseProjectId: 'lsze-test', firebaseAuth: true }],
        ['no firebaseAuth', { firebaseProjectId: 'lsze-test' }],
        ['no config at all', undefined],
      ])('stays with Firebase for %s', async (_, config) => {
        const verifyIdToken = jest.fn(async () => ({ uid: 'u1', email: PERSONAL_EMAIL, email_verified: true }));
        getAuth.mockReturnValue({ verifyIdToken });
        const server = await serve(loadWith(config));
        try {
          const answer = await call(server, 'fbAdminAuth', 'token-u1');

          expect(answer.status).toBe(200);
          expect(verifyIdToken).toHaveBeenCalledWith('token-u1', true);
        } finally {
          await server.close();
        }
      });

      it('reads no project config when the module loads, only on first use', () => {
        loadProjectConfig.mockClear();
        loadWith({ firebaseAuth: false });

        expect(loadProjectConfig).not.toHaveBeenCalled();
      });

      it('createFbAuth needs the mode and hands it on with the middlewares', () => {
        const { createFbAuth } = loadWith({ firebaseAuth: false });
        loadProjectConfig.mockClear();

        expect(() => createFbAuth({ db: () => db })).toThrow("createFbAuth needs authMode ('firebase' or 'session')");
        expect(createFbAuth({ db: () => db, authMode: 'session' }).authMode).toBe('session');
        expect(loadProjectConfig).not.toHaveBeenCalled();
      });

      it('keeps the names the routes require', () => {
        const middlewares = loadWith({ firebaseAuth: false });
        MIDDLEWARES.forEach(name => expect(typeof middlewares[name]).toBe('function'));
        expect(typeof middlewares.createFbAuth).toBe('function');
      });
    });
  });
});
