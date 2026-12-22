/** @jest-environment node */
'use strict';

// FA4: the central sign-ins (POST /auth/central and /auth/central/token)
// by the auth mode the composition decides (functions/api/http/
// authMode.js). With firebaseAuth: false ('session') they issue a
// PERSONAL instance session (functions/sessions issueSession) into the
// session store instead of a Firebase custom token, and never call
// Firebase Authentication (no user is created or looked up). The answer is
// {sessionToken, expiresAt, absoluteExpiresAt, kind} (ms), without a
// `token` key, so an old client cannot take it for a custom token; never
// cached. In 'firebase' mode the answer stays {token}.
//
// End to end through registerCentralSignInRoutes with the real adapters:
// a fake login (centralSignIn/testing/fakeLogin.js) behind fetchImpl, the
// real Realtime Database session store over an in-memory database.

jest.mock('firebase-functions/logger', () => ({
  error: jest.fn(), info: jest.fn(), warn: jest.fn(), log: jest.fn(), debug: jest.fn(),
}));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const express = require('express');
const logger = require('firebase-functions/logger');
const { registerCentralSignInRoutes } = require('./http/centralSignInRoutes');
const { createFakeLogin, REQUEST, SUB, ACCESS_TOKEN, PROFILE_SCOPE } = require('./testing/fakeLogin');
const { listen } = require('../api/http/testing/listen');
const { createMemoryRtdb } = require('../testing/memoryRtdb');
const { racingDatabase } = require('../testing/racingDatabase');
const { createRtdbSessionStore, PATH: SESSIONS } = require('../sessions/adapters/rtdbSessionStore');
const { verifySession } = require('../sessions/application/verifySession');
const { sessionKeyOf } = require('../sessions/domain/sessionToken');
const { ABSOLUTE_LIFETIME_MS, IDLE_LIFETIME_MS } = require('../sessions/domain/session');
const {
  poisonedAuth, leaksOf, loggedTexts, issueTestSession, personalRequest, GUEST_REQUEST, KIOSK_REQUEST, SHARED_TOKEN_SETTINGS,
} = require('../api/http/testing/sessionAuth');

const SIGN_IN = Object.freeze({
  issuer: 'https://app.example.ch',
  jwksUri: 'https://app.example.ch/oidc/jwks',
  clientId: 'flightbox-web-lsxy-test',
  redirectUri: 'https://lsxy-test.web.app/central-sign-in',
  profileUrl: 'https://app.example.ch/flightbox/profile',
});
const LOGIN = Object.freeze({ issuer: SIGN_IN.issuer, jwksUri: SIGN_IN.jwksUri, audience: 'flightbox-lsxy-test' });
const PROJECT_CONFIG = Object.freeze({ centralSignIn: SIGN_IN, centralLogin: LOGIN, aircraftCategories: ['Flugzeug'] });

const EMAIL = 'pilot@example.com';
const EMAIL_KEY = 'pilot@example%2Ecom';
const SESSION_ANSWER_KEYS = ['absoluteExpiresAt', 'expiresAt', 'kind', 'sessionToken'];

// Firebase mode: a Firebase that knows the pilot as u1
const firebaseAuth = () => ({
  getUserByEmail: jest.fn(async email => ({ uid: 'u1', email, emailVerified: true })),
  createUser: jest.fn(),
  createCustomToken: jest.fn(async () => 'custom-token'),
});

describe('functions', () => {
  describe('centralSignIn by auth mode (FA4)', () => {
    let server;
    let consoleSpies;

    beforeEach(() => {
      jest.clearAllMocks();
      consoleSpies = ['log', 'info', 'warn', 'error'].map(level => jest.spyOn(console, level).mockImplementation(() => undefined));
    });

    afterEach(async () => {
      consoleSpies.forEach(spy => spy.mockRestore());
      if (server) {
        await server.close();
        server = null;
      }
    });

    const allLogged = () => [
      ...loggedTexts(logger.error, logger.warn, logger.info, logger.log, logger.debug),
      ...loggedTexts(...consoleSpies),
    ];

    // mode 'session' | 'firebase'
    // `databaseOf(db)`: the database as the routes see it
    async function start(mode, { scope = '', databaseOf = db => db } = {}) {
      const db = createMemoryRtdb({ profiles: { [EMAIL_KEY]: { memberNr: '42' } } });
      const sessions = createRtdbSessionStore({ db: () => db });
      const login = createFakeLogin({ signInConfig: SIGN_IN, loginConfig: LOGIN });
      login.scope = scope;
      const poisoned = poisonedAuth();
      const firebase = firebaseAuth();
      const auth = mode === 'session' ? poisoned.auth : () => firebase;
      const fetchImpl = async (url, init) => {
        const answer = await login.fetchImpl(url, init);
        if (answer === null) {
          throw new Error(`no network in this spec: ${url}`);
        }
        return answer;
      };
      const app = express();
      expect(registerCentralSignInRoutes(app, PROJECT_CONFIG, {
        authMode: mode, sessions, auth, db: () => databaseOf(db), fetchImpl,
      })).toBe(true);
      server = await listen(app);
      const post = async (path, body, sessionToken) => {
        const response = await server.request(path, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
          },
          body: JSON.stringify(body),
        });
        const text = await response.text();
        return { status: response.status, cacheControl: response.headers.get('cache-control'), text, body: text ? JSON.parse(text) : null };
      };
      const stored = () => db.read(SESSIONS) || {};
      return { db, sessions, login, poisoned, firebase, post, stored };
    }

    // [label, path, body of the request (made from the login)]
    const SIGN_INS = [
      ['the silent sign-in', ['/auth/central', '/api/auth/central'], () => REQUEST],
      ['the sign-in token of the pilot app', ['/auth/central/token', '/api/auth/central/token'], login => ({ token: login.signInToken() })],
    ];

    describe.each(SIGN_INS)('%s under firebaseAuth: false', (label, paths, bodyOf) => {
      it.each(paths)('issues a personal session with the verified, normalized address and the login\'s sub (%s)', async (path) => {
        const { sessions, login, poisoned, post, stored } = await start('session');
        const before = Date.now();

        const answer = await post(path, bodyOf(login));

        expect(answer.status).toBe(200);
        expect(answer.cacheControl).toMatch(/no-store/);
        expect(Object.keys(answer.body).sort()).toEqual(SESSION_ANSWER_KEYS);
        expect(answer.body).not.toHaveProperty('token');
        expect(answer.body.kind).toBe('personal');
        expect(answer.body.sessionToken).toMatch(/^[A-Za-z0-9_-]{43}$/);

        const view = await verifySession({ store: sessions, now: Date.now, token: answer.body.sessionToken });
        expect(view).toEqual(expect.objectContaining({ kind: 'personal', email: EMAIL, sub: SUB }));
        expect(answer.body.expiresAt).toBe(view.createdAt + IDLE_LIFETIME_MS);
        expect(answer.body.absoluteExpiresAt).toBe(view.createdAt + ABSOLUTE_LIFETIME_MS);
        expect(view.createdAt).toBeGreaterThanOrEqual(before);

        // One session, stored under the key of the token, never the token
        expect(Object.keys(stored())).toEqual([sessionKeyOf(answer.body.sessionToken)]);
        expect(JSON.stringify(stored())).not.toContain(answer.body.sessionToken);
        // No Firebase user created or looked up, no custom token
        expect(poisoned.touched).toEqual([]);
      });

      it('logs neither the session token nor its key nor the address', async () => {
        const { login, post } = await start('session');
        const answer = await post(paths[0], bodyOf(login));
        expect(answer.status).toBe(200);

        expect(leaksOf(answer.body.sessionToken, allLogged())).toEqual([]);
        expect(allLogged().filter(text => text.includes(EMAIL) || text.includes(EMAIL_KEY))).toEqual([]);
      });

      it('issues a new session on every sign-in', async () => {
        const { login, post, stored } = await start('session');
        const first = await post(paths[0], bodyOf(login));
        const second = await post(paths[0], bodyOf(login));

        expect([first.status, second.status]).toEqual([200, 200]);
        expect(first.body.sessionToken).not.toBe(second.body.sessionToken);
        expect(Object.keys(stored())).toHaveLength(2);
      });

      it('answers 500 and issues nothing visible when the session store cannot be written', async () => {
        const { db, login, poisoned, post, stored } = await start('session');
        db.failOn(SESSIONS, 'set', new Error('database offline'));

        const answer = await post(paths[0], bodyOf(login));

        expect(answer.status).toBe(500);
        expect(answer.text).not.toMatch(/sessionToken|"token"/);
        expect(stored()).toEqual({});
        expect(poisoned.touched).toEqual([]);
      });
    });

    it('logs no session key of a store error of the issue', async () => {
      const { db, post } = await start('session');
      const key = 'ab'.repeat(32);
      db.failOn(SESSIONS, 'set', new Error(`PERMISSION_DENIED at /sessions/${key}`));

      const answer = await post('/auth/central', REQUEST);

      expect(answer.status).toBe(500);
      expect(allLogged().length).toBeGreaterThan(0);
      expect(allLogged().filter(text => text.includes(key))).toEqual([]);
    });

    describe('rejected sign-ins under firebaseAuth: false issue nothing', () => {
      it('the login refuses the code (401)', async () => {
        const { login, poisoned, post, stored } = await start('session');
        login.refuse = true;

        const answer = await post('/auth/central', REQUEST);

        expect(answer.status).toBe(401);
        expect(answer.text).not.toContain('sessionToken');
        expect(stored()).toEqual({});
        expect(poisoned.touched).toEqual([]);
      });

      it.each([
        ['an unverified address', { emailVerified: false }],
        ['no usable address', { email: 'not an address' }],
      ])('the login gives %s (401)', async (label, pilot) => {
        const { login, post, stored } = await start('session');
        login.pilot = { ...login.pilot, ...pilot };

        expect((await post('/auth/central', REQUEST)).status).toBe(401);
        expect((await post('/auth/central/token', { token: login.signInToken() })).status).toBe(401);
        expect(stored()).toEqual({});
      });

      it('a sign-in token used before signs no one in again (401)', async () => {
        const { login, post, stored } = await start('session');
        const token = login.signInToken();

        expect((await post('/auth/central/token', { token })).status).toBe(200);
        const again = await post('/auth/central/token', { token });

        expect(again.status).toBe(401);
        expect(again.text).not.toContain('sessionToken');
        expect(Object.keys(stored())).toHaveLength(1);
      });

      it('a sign-in token of another instance (401)', async () => {
        const { login, post, stored } = await start('session');
        expect((await post('/auth/central/token', { token: login.signInToken({ aud: 'flightbox-other' }) })).status).toBe(401);
        expect(stored()).toEqual({});
      });

      it('a malformed body (400)', async () => {
        const { post, stored } = await start('session');
        expect((await post('/auth/central', { code: 'x' })).status).toBe(400);
        expect((await post('/auth/central/token', { token: 'x' })).status).toBe(400);
        expect(stored()).toEqual({});
      });
    });

    describe('the pilot app\'s profile with the silent sign-in under firebaseAuth: false', () => {
      it('is taken over into /profiles/<e-mail key>, without Firebase', async () => {
        const { db, login, poisoned, post } = await start('session', { scope: `openid ${PROFILE_SCOPE}` });

        const answer = await post('/auth/central', REQUEST);

        expect(answer.status).toBe(200);
        expect(answer.body.kind).toBe('personal');
        expect(login.calls).toContain('profile');
        expect(db.read(`profiles/${EMAIL_KEY}`)).toEqual(expect.objectContaining({
          firstname: 'Roland',
          lastname: 'Muster',
          phone: '+41 79 123 45 67',
          email: EMAIL,
          memberNr: '42',
          centralProfileSyncedAt: expect.any(String),
        }));
        expect(Object.keys(db.read('profiles'))).toEqual([EMAIL_KEY]);
        expect(poisoned.touched).toEqual([]);
        expect(allLogged().filter(text => text.includes(ACCESS_TOKEN))).toEqual([]);
      });

      it('is not taken over when the session cannot be issued', async () => {
        const { db, post } = await start('session', { scope: PROFILE_SCOPE });
        db.failOn(SESSIONS, 'set', new Error('database offline'));

        expect((await post('/auth/central', REQUEST)).status).toBe(500);
        expect(db.read(`profiles/${EMAIL_KEY}`)).toEqual({ memberNr: '42' });
      });
    });

    // POST /auth/central/profile with the login's code: the pilot's own
    // session stays the one it is, the profile is the one of its address.
    describe('the pilot app\'s profile for a pilot signed in already, under firebaseAuth: false', () => {
      const PATHS = ['/auth/central/profile', '/api/auth/central/profile'];

      async function startWithSession(request = personalRequest(EMAIL), options = {}) {
        const context = await start('session', { scope: `openid email ${PROFILE_SCOPE}`, ...options });
        await context.db.ref('settings').set(SHARED_TOKEN_SETTINGS);
        const { token } = await issueTestSession({ store: context.sessions, now: Date.now, request });
        return { ...context, token, before: context.stored() };
      }

      it.each(PATHS)('is taken over into /profiles/<e-mail key>, the session staying as it is (%s)', async path => {
        const { db, login, poisoned, post, stored, token, before } = await startWithSession();

        const answer = await post(path, REQUEST, token);

        expect(answer.status).toBe(200);
        expect(answer.cacheControl).toMatch(/no-store/);
        expect(answer.body).toEqual({ applied: true });
        expect(db.read('profiles')).toEqual({
          [EMAIL_KEY]: {
            memberNr: '42',
            firstname: 'Roland',
            lastname: 'Muster',
            phone: '+41 79 123 45 67',
            email: EMAIL,
            centralProfileSyncedAt: expect.any(String),
          },
        });
        expect(login.calls.filter(call => call === 'token')).toHaveLength(1);
        expect(stored()).toEqual(before);
        expect(poisoned.touched).toEqual([]);
        expect(leaksOf(token, allLogged())).toEqual([]);
        [REQUEST.code, REQUEST.codeVerifier, REQUEST.nonce, ACCESS_TOKEN, EMAIL, EMAIL_KEY, 'Muster'].forEach(secret => {
          expect(allLogged().filter(text => text.includes(secret))).toEqual([]);
        });
      });

      // What the pilot saves here meanwhile stays: only an empty profile is
      // filled.
      describe('leaves what the pilot saves', () => {
        const PHONE = '+41 79 000 00 00';
        const savePhone = db => db.ref(`profiles/${EMAIL_KEY}/phone`).set(PHONE);

        const expectLeft = (answer, db) => {
          expect(answer.status).toBe(200);
          expect(answer.body).toEqual({ applied: false, reason: 'not-empty' });
          expect(db.read('profiles')).toEqual({ [EMAIL_KEY]: { memberNr: '42', phone: PHONE } });
          expect(allLogged().filter(text => text.includes(PHONE) || text.includes(EMAIL_KEY))).toEqual([]);
        };

        it('while the pilot app is asked', async () => {
          const { db, login, post, token } = await startWithSession();
          const { fetchImpl } = login;
          login.fetchImpl = async (url, init) => {
            if (url === SIGN_IN.profileUrl) {
              await savePhone(db);
            }
            return fetchImpl(url, init);
          };

          expectLeft(await post(PATHS[0], REQUEST, token), db);
        });

        it('while the profile is written', async () => {
          const { db, post, token } = await startWithSession(personalRequest(EMAIL), {
            databaseOf: memory => racingDatabase(memory, (current, database, path) => {
              if (path === `profiles/${EMAIL_KEY}` && current !== null && current.phone === undefined) {
                savePhone(database);
              }
            }).db(),
          });

          expectLeft(await post(PATHS[0], REQUEST, token), db);
        });
      });

      it('stays as it is when another account is signed in at the login (403), none of it coming into being', async () => {
        const { db, login, poisoned, post, stored, token, before } = await startWithSession();
        login.pilot = { sub: 'other-sub', email: 'other@example.com', emailVerified: true };

        const answer = await post(PATHS[0], REQUEST, token);

        expect(answer.status).toBe(403);
        expect(answer.body.error.details).toEqual({ reason: 'profile-token-rejected' });
        expect(login.calls).not.toContain('profile');
        expect(db.read('profiles')).toEqual({ [EMAIL_KEY]: { memberNr: '42' } });
        expect(stored()).toEqual(before);
        expect(poisoned.touched).toEqual([]);
        expect(allLogged().filter(text => text.includes('other@example.com') || text.includes(EMAIL))).toEqual([]);
      });

      it.each([
        ['guest', GUEST_REQUEST],
        ['kiosk', KIOSK_REQUEST],
      ])('is no matter of the %s session (403): the code is not redeemed', async (kind, request) => {
        const { db, login, post, token } = await startWithSession(request);

        const answer = await post(PATHS[0], REQUEST, token);

        expect(answer.status).toBe(403);
        expect(answer.body.error.details).toEqual({ reason: 'personal-session-required' });
        expect(login.calls).toEqual([]);
        expect(db.read('profiles')).toEqual({ [EMAIL_KEY]: { memberNr: '42' } });
      });

      it('needs a session (401): the code signs no one in', async () => {
        const { db, login, poisoned, post, stored, before } = await startWithSession();

        for (const token of [undefined, 'A'.repeat(43)]) {
          const answer = await post(PATHS[0], REQUEST, token);
          expect(answer.status).toBe(401);
          expect(answer.text).not.toContain('sessionToken');
        }
        expect(login.calls).toEqual([]);
        expect(db.read('profiles')).toEqual({ [EMAIL_KEY]: { memberNr: '42' } });
        expect(stored()).toEqual(before);
        expect(poisoned.touched).toEqual([]);
      });
    });

    describe.each(SIGN_INS)('%s with Firebase Authentication (unchanged)', (label, paths, bodyOf) => {
      it('answers {token}, a custom token of the Firebase user, and issues no session', async () => {
        const { login, firebase, post, stored } = await start('firebase');

        const answer = await post(paths[0], bodyOf(login));

        expect(answer.status).toBe(200);
        expect(answer.cacheControl).toBe('no-store');
        expect(answer.body).toEqual({ token: 'custom-token' });
        expect(firebase.createCustomToken).toHaveBeenCalledWith('u1', { email: EMAIL });
        expect(stored()).toEqual({});
      });
    });

    it('takes the profile over into /profiles/<Firebase uid> with Firebase Authentication (unchanged)', async () => {
      const { db, post } = await start('firebase', { scope: PROFILE_SCOPE });

      expect((await post('/auth/central', REQUEST)).status).toBe(200);
      expect(db.read('profiles/u1')).toEqual(expect.objectContaining({ firstname: 'Roland', email: EMAIL }));
      expect(db.read(`profiles/${EMAIL_KEY}`)).toEqual({ memberNr: '42' });
    });
  });
});
