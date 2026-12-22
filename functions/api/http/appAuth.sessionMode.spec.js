/** @jest-environment node */
'use strict';

// FA3: appAuth by the switch firebaseAuth (api/http/authMode.js).
//
// appAuth({auth, db, loginTokens, authMode, sessions, now}):
//  - authMode 'firebase' (whenever the project config does not say
//    firebaseAuth: false): exactly as today
//    (appAuth.spec.js stays as it is); the session store is never read.
//  - authMode 'session': a bearer that is a session token of this instance
//    is verified with functions/sessions verifySession against `sessions`
//    (default: the Realtime Database store on `db`) at `now()` (default
//    Date.now); a token of the central login (loginTokens) works as today;
//    anything else, a valid Firebase ID token included, is 401. Firebase
//    Authentication (`auth`) is never used.
//  - Without authMode it fails loudly: functions/api/index.js decides the
//    mode once from the project config and hands it to every module.

jest.mock('firebase-functions/logger', () => ({
  error: jest.fn(), warn: jest.fn(), info: jest.fn(), log: jest.fn(), debug: jest.fn(),
}));
jest.mock('firebase-admin/auth', () => ({
  getAuth: jest.fn(() => {
    throw new Error('getAuth used under firebaseAuth: false');
  }),
}));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));
jest.mock('../../projectConfig', () => ({
  loadProjectConfig: jest.fn(() => ({ reportApiEnabled: false, movementDetectionEnabled: false, firebaseAuth: true })),
  runtimeProjectId: jest.fn(),
  readDeployedFeatures: jest.fn(() => ({ movementDetectionEnabled: false })),
}));

const crypto = require('crypto');
const express = require('express');
const logger = require('firebase-functions/logger');
const { getAuth } = require('firebase-admin/auth');
const { loadProjectConfig } = require('../../projectConfig');
const { appAuth } = require('./appAuth');
const { LoginTokenRejected } = require('./loginTokens');
const { requestId } = require('./requestId');
const { listen } = require('./testing/listen');
const {
  PERSONAL_EMAIL, PERSONAL_KEY, ADMIN_EMAIL, ADMIN_KEY, FIREBASE_ID_TOKEN, SHARED_ACCESS_TOKENS, GUEST_REQUEST, KIOSK_REQUEST,
  poisonedAuth, issueTestSession, personalRequest, leaksOf, loggedTexts,
} = require('./testing/sessionAuth');
const { emailKey } = require('../../settings/domain/emailKey');
const { createMemoryDb } = require('../../apiKeys/testing/memoryDb');
const { createMemorySessionStore } = require('../../sessions/adapters/memorySessionStore');
const { createRtdbSessionStore } = require('../../sessions/adapters/rtdbSessionStore');
const { revokeSession } = require('../../sessions/application/revokeSession');
const { sessionKeyOf } = require('../../sessions/domain/sessionToken');
const { IDLE_LIFETIME_MS, TOUCH_INTERVAL_MS } = require('../../sessions/domain/session');

const T0 = Date.parse('2027-01-10T08:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const STORE_METHODS = ['create', 'get', 'touch', 'remove', 'listKeysOfKind', 'listExpiredKeys', 'removeAll', 'currentGrant'];

// The memory store with every method spied on and failures to inject:
// failing[method] = error makes that method reject.
function spiedStore() {
  const inner = createMemorySessionStore({ accessTokens: SHARED_ACCESS_TOKENS });
  const failing = {};
  const store = { failing, contents: () => inner.contents() };
  STORE_METHODS.forEach((method) => {
    store[method] = jest.fn(async (...args) => {
      if (failing[method]) {
        throw failing[method];
      }
      return inner[method](...args);
    });
  });
  return store;
}

const UNAUTHENTICATED = { error: { code: 'unauthenticated', message: 'Invalid or expired token' } };
const INTERNAL = { error: { code: 'internal', message: 'Internal error' } };

const actorOf = (fields) => ({
  emailVerified: false, email: null, isAdmin: false, isGuest: false, isKiosk: false, ...fields,
});

describe('functions', () => {
  describe('api/http/appAuth by the switch firebaseAuth', () => {
    let clock;
    let store;
    let db;
    let poisoned;
    let loginTokens;
    let options;
    let server;

    beforeAll(async () => {
      const app = express();
      app.use(requestId);
      // A fresh middleware per request, so each test can set its options;
      // the middleware is still made where the options are complete.
      app.get('/me', (req, res, next) => appAuth(options)(req, res, next), (req, res) => res.json(req.actor));
      server = await listen(app);
    });

    afterAll(() => server.close());

    beforeEach(() => {
      jest.clearAllMocks();
      clock = { at: T0 };
      store = spiedStore();
      db = createMemoryDb({ admins: { [ADMIN_KEY]: true, 'login:sub-1': true } });
      poisoned = poisonedAuth();
      loginTokens = null;
      options = {
        auth: poisoned.auth,
        db: () => db,
        authMode: 'session',
        sessions: store,
        now: () => clock.at,
      };
    });

    const issue = request => issueTestSession({ store, now: () => clock.at, request });

    const get = async (token, headers = {}) => {
      const response = await server.request('/me', {
        headers: {
          'X-Request-Id': 'trace-0123456789',
          ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
          ...headers,
        },
      });
      const text = await response.text();
      return { response, status: response.status, text, body: text ? JSON.parse(text) : undefined };
    };

    // Neither the token nor its session key in an answer or a log line.
    const expectNoLeak = (token, ...answers) => {
      const texts = [
        ...answers.map(answer => answer.text),
        ...loggedTexts(logger.error, logger.warn, logger.info, logger.log, logger.debug),
      ];
      expect(leaksOf(token, texts)).toEqual([]);
    };

    const expectUnauthenticated = (answer, body = UNAUTHENTICATED) => {
      expect(answer.status).toBe(401);
      expect(answer.response.headers.get('www-authenticate')).toBe('Bearer');
      expect(answer.response.headers.get('x-request-id')).toBe('trace-0123456789');
      expect(answer.body).toEqual(body);
    };

    afterEach(() => {
      // Never, in any case of session mode or of the specs of Firebase
      // mode that give a poisoned auth
      expect(poisoned.touched).toEqual([]);
    });

    describe('session mode: the actor of a session', () => {
      it.each([
        [
          'a personal session',
          () => personalRequest(PERSONAL_EMAIL),
          { uid: PERSONAL_KEY, email: PERSONAL_EMAIL, emailVerified: true },
        ],
        [
          'a personal session of an admin (/admins/<emailKey>)',
          () => personalRequest(ADMIN_EMAIL),
          { uid: ADMIN_KEY, email: ADMIN_EMAIL, emailVerified: true, isAdmin: true },
        ],
        [
          'a personal session issued for a mixed-case address (normalized)',
          () => personalRequest('  Admin@Example.COM '),
          { uid: ADMIN_KEY, email: ADMIN_EMAIL, emailVerified: true, isAdmin: true },
        ],
        [
          'a personal session whose address has characters a key may not',
          () => personalRequest('first.last+fb@sub.example.ch'),
          { uid: 'first%2Elast+fb@sub%2Eexample%2Ech', email: 'first.last+fb@sub.example.ch', emailVerified: true },
        ],
        ['the guest session', () => GUEST_REQUEST, { uid: 'guest', isGuest: true }],
        ['the kiosk session', () => KIOSK_REQUEST, { uid: 'kiosk', isKiosk: true }],
      ])('describes %s', async (_, request, expected) => {
        const { token } = await issue(request());

        const answer = await get(token);

        expect(answer.status).toBe(200);
        expect(answer.body).toEqual(actorOf(expected));
        expect(store.get).toHaveBeenCalledWith(sessionKeyOf(token));
        expectNoLeak(token, answer);
      });

      it('keys the personal actor by the e-mail key of functions/settings', () => {
        expect(emailKey(PERSONAL_EMAIL)).toBe(PERSONAL_KEY);
        expect(emailKey(ADMIN_EMAIL)).toBe(ADMIN_KEY);
      });

      it('reads the admin entry of the e-mail key, which only true makes an admin', async () => {
        db = createMemoryDb({ admins: { [PERSONAL_KEY]: 'true', [ADMIN_KEY]: true } });
        const pilot = await issue(personalRequest(PERSONAL_EMAIL));
        const admin = await issue(personalRequest(ADMIN_EMAIL));

        expect((await get(pilot.token)).body.isAdmin).toBe(false);
        expect((await get(admin.token)).body.isAdmin).toBe(true);
      });

      it('looks the shared sessions up as admins like today (/admins/guest)', async () => {
        db = createMemoryDb({ admins: { guest: true } });
        const { token } = await issue(GUEST_REQUEST);

        expect((await get(token)).body).toEqual(actorOf({ uid: 'guest', isGuest: true, isAdmin: true }));
      });

      it('gives a central login sub no say: the uid is the e-mail key, not login:<sub>', async () => {
        const { token } = await issue(personalRequest(PERSONAL_EMAIL));

        const { body } = await get(token);

        expect(body.uid).toBe(PERSONAL_KEY);
        expect(body).not.toHaveProperty('scopes');
        expect(JSON.stringify(body)).not.toContain('b3c1d0e2');
      });

      it('accepts the scheme in any case', async () => {
        const { token } = await issue(personalRequest());

        const answer = await get(undefined, { Authorization: `bearer ${token}` });

        expect(answer.status).toBe(200);
        expect(answer.body.uid).toBe(PERSONAL_KEY);
      });

      it('writes the last use at most every hour, through the store', async () => {
        const { token } = await issue(personalRequest());
        clock.at = T0 + TOUCH_INTERVAL_MS;

        expect((await get(token)).status).toBe(200);
        expect(store.touch).toHaveBeenCalledTimes(1);
        expect(store.touch).toHaveBeenCalledWith(sessionKeyOf(token), expect.objectContaining({ lastUsedAt: T0 + HOUR }));
      });
    });

    describe('session mode: refusals', () => {
      it('answers 401 without an Authorization header, as today', async () => {
        expectUnauthenticated(await get(), { error: { code: 'unauthenticated', message: 'Authentication required' } });
        expect(store.get).not.toHaveBeenCalled();
      });

      it('answers 401 for another scheme, as today', async () => {
        const { token } = await issue(personalRequest());

        const answer = await get(undefined, { Authorization: `Basic ${token}` });

        expectUnauthenticated(answer, { error: { code: 'unauthenticated', message: 'Authentication required' } });
        expect(store.get).not.toHaveBeenCalled();
        expectNoLeak(token, answer);
      });

      it('answers 401 for an unknown session token', async () => {
        const token = crypto.randomBytes(32).toString('base64url');

        const answer = await get(token);

        expectUnauthenticated(answer);
        expect(store.get).toHaveBeenCalledWith(sessionKeyOf(token));
        expectNoLeak(token, answer);
      });

      it('answers 401 for a revoked session', async () => {
        const { token } = await issue(personalRequest());
        await revokeSession({ store, token });

        const answer = await get(token);

        expectUnauthenticated(answer);
        expectNoLeak(token, answer);
      });

      it('answers 401 for a session idle beyond its lifetime and removes it', async () => {
        const { token } = await issue(personalRequest());
        clock.at = T0 + IDLE_LIFETIME_MS + 1;

        const answer = await get(token);

        expectUnauthenticated(answer);
        expect(store.remove).toHaveBeenCalledWith(sessionKeyOf(token));
        expect(store.contents()).toEqual({});
        expectNoLeak(token, answer);
      });

      it.each([
        ['too short', 'A'.repeat(42)],
        ['too long', 'A'.repeat(44)],
        ['with a character outside base64url', `${'A'.repeat(42)}+`],
        ['a JWT', FIREBASE_ID_TOKEN],
        ['a login token where no central login is configured', 'login.eyJ.sig'],
      ])('answers 401 for a token %s, without reading the store', async (_, token) => {
        const answer = await get(token);

        expectUnauthenticated(answer);
        expect(store.get).not.toHaveBeenCalled();
        expectNoLeak(token, answer);
      });

      it('refuses a valid Firebase ID token without asking Firebase Authentication', async () => {
        // A verifier that would accept it, should it be asked
        const verifyIdToken = jest.fn(async () => ({ uid: 'u1', email: PERSONAL_EMAIL, email_verified: true }));
        const tracked = poisoned.auth;
        options.auth = () => {
          tracked();
          return { verifyIdToken };
        };

        expectUnauthenticated(await get(FIREBASE_ID_TOKEN));
        expect(verifyIdToken).not.toHaveBeenCalled();
        expect(getAuth).not.toHaveBeenCalled();
      });

      it('logs the refusal without the token or its key', async () => {
        const token = crypto.randomBytes(32).toString('base64url');

        await get(token);

        expect(logger.info.mock.calls.length + logger.warn.mock.calls.length).toBeGreaterThan(0);
        expect(logger.error).not.toHaveBeenCalled();
        expectNoLeak(token);
      });
    });

    describe('session mode: failures are no sign-out', () => {
      it('answers 500, not 401, when the session store cannot be read', async () => {
        const { token } = await issue(personalRequest());
        store.failing.get = new Error('database unreachable');

        const answer = await get(token);

        expect(answer.status).toBe(500);
        expect(answer.response.headers.get('www-authenticate')).toBeNull();
        expect(answer.body).toEqual(INTERNAL);
        expect(logger.error).toHaveBeenCalledWith('API request failed', expect.objectContaining({ requestId: 'trace-0123456789' }));
        expectNoLeak(token, answer);
      });

      it('answers 500 when the admin lookup fails', async () => {
        const { token } = await issue(personalRequest());
        db = { ref: () => ({ once: async () => { throw new Error('permission denied at /admins'); } }) };

        const answer = await get(token);

        expect(answer.status).toBe(500);
        expect(answer.body).toEqual(INTERNAL);
        expectNoLeak(token, answer);
      });

      it('still signs in when the last use cannot be written, and warns without the token or key', async () => {
        const { token } = await issue(personalRequest());
        clock.at = T0 + TOUCH_INTERVAL_MS;
        store.failing.touch = new Error('write failed');

        const answer = await get(token);

        expect(answer.status).toBe(200);
        expect(answer.body.uid).toBe(PERSONAL_KEY);
        expect(logger.warn).toHaveBeenCalled();
        expectNoLeak(token, answer);
      });

      it('still refuses an expired session when it cannot be removed, and warns without the token or key', async () => {
        const { token } = await issue(personalRequest());
        clock.at = T0 + IDLE_LIFETIME_MS + 1;
        store.failing.remove = new Error('write failed');

        const answer = await get(token);

        expectUnauthenticated(answer);
        expect(logger.warn).toHaveBeenCalled();
        expectNoLeak(token, answer);
      });
    });

    describe('session mode: tokens of the central login, as today', () => {
      beforeEach(() => {
        loginTokens = {
          isLoginToken: jest.fn(token => token.startsWith('login.')),
          verify: jest.fn(async () => ({ sub: 'sub-1', email: PERSONAL_EMAIL, scopes: ['movements:write'] })),
        };
        options.loginTokens = loginTokens;
      });

      it('describes the pilot of a login token, never as admin, without the store or Firebase', async () => {
        const answer = await get('login.token');

        expect(answer.status).toBe(200);
        expect(answer.body).toEqual({
          uid: 'login:sub-1',
          email: PERSONAL_EMAIL,
          emailVerified: true,
          isAdmin: false,
          isGuest: false,
          isKiosk: false,
          scopes: ['movements:write'],
        });
        expect(loginTokens.verify).toHaveBeenCalledWith('login.token');
        expect(store.get).not.toHaveBeenCalled();
      });

      it('answers 401 for a rejected login token', async () => {
        loginTokens.verify.mockRejectedValue(new LoginTokenRejected('expired'));

        expectUnauthenticated(await get('login.token'));
      });

      it('answers 500 when the login keys cannot be fetched', async () => {
        loginTokens.verify.mockRejectedValue(new Error('Fetching the login keys failed'));

        const answer = await get('login.token');

        expect(answer.status).toBe(500);
        expect(answer.body).toEqual(INTERNAL);
      });

      it('still takes session tokens as sessions', async () => {
        const { token } = await issue(personalRequest());

        const answer = await get(token);

        expect(answer.status).toBe(200);
        expect(answer.body.uid).toBe(PERSONAL_KEY);
        expect(loginTokens.verify).not.toHaveBeenCalled();
      });

      it('refuses a Firebase ID token where the central login is configured, too', async () => {
        loginTokens.isLoginToken.mockReturnValue(false);

        expectUnauthenticated(await get(FIREBASE_ID_TOKEN));
        expect(loginTokens.verify).not.toHaveBeenCalled();
      });
    });

    describe('session mode: defaults', () => {
      it('reads the sessions from the Realtime Database store on db', async () => {
        const rtdb = createMemoryDb({ admins: { [ADMIN_KEY]: true } });
        db = rtdb;
        const { token } = await issueTestSession({
          store: createRtdbSessionStore({ db: () => rtdb }), now: () => clock.at, request: personalRequest(ADMIN_EMAIL),
        });
        delete options.sessions;

        const answer = await get(token);

        expect(answer.status).toBe(200);
        expect(answer.body).toEqual(actorOf({ uid: ADMIN_KEY, email: ADMIN_EMAIL, emailVerified: true, isAdmin: true }));
      });

      it('takes the time from Date.now', async () => {
        const { token } = await issueTestSession({ store, now: Date.now, request: personalRequest() });
        delete options.now;

        expect((await get(token)).status).toBe(200);
      });
    });

    describe('firebase mode: as today, sessions are never read', () => {
      let verifyIdToken;

      beforeEach(() => {
        verifyIdToken = jest.fn(async (token) => {
          if (token !== 'token-u1') {
            throw Object.assign(new Error('Decoding Firebase ID token failed'), { code: 'auth/argument-error' });
          }
          return { uid: 'u1', email: PERSONAL_EMAIL, email_verified: true };
        });
        options = { auth: () => ({ verifyIdToken }), db: () => db, authMode: 'firebase', sessions: store, now: () => clock.at };
      });

      it('verifies Firebase ID tokens with Firebase', async () => {
        const answer = await get('token-u1');

        expect(answer.status).toBe(200);
        expect(answer.body).toEqual(actorOf({ uid: 'u1', email: PERSONAL_EMAIL, emailVerified: true }));
        expect(verifyIdToken).toHaveBeenCalledWith('token-u1', true);
        expect(store.get).not.toHaveBeenCalled();
      });

      it('takes a session token for an ID token, which Firebase rejects', async () => {
        const { token } = await issue(personalRequest(ADMIN_EMAIL));

        const answer = await get(token);

        expectUnauthenticated(answer, { error: { code: 'unauthenticated', message: 'Invalid or expired ID token' } });
        expect(verifyIdToken).toHaveBeenCalledWith(token, true);
        expect(store.get).not.toHaveBeenCalled();
      });
    });

    describe('the mode is the composition\'s', () => {
      it('fails loudly without authMode and reads no project config', () => {
        loadProjectConfig.mockClear();

        expect(() => appAuth({ auth: poisoned.auth, db: () => db, sessions: store })).toThrow('appAuth needs authMode');
        expect(loadProjectConfig).not.toHaveBeenCalled();
        expect(poisoned.touched).toEqual([]);
      });
    });
  });
});
