/** @jest-environment node */
'use strict';

// FA4: the `auth` function (guest_token, kiosk_token, static) by the auth
// mode of the project config (functions/projectConfig.js loadProjectConfig
// with api/http/authMode.js authModeOf), decided once when the module
// loads.
//  - firebaseAuth: false ('session'): guest_token and kiosk_token check
//    the token as today and issue a GUEST or KIOSK instance session
//    (functions/sessions) into the Realtime Database store; the answer is
//    {sessionToken, expiresAt, absoluteExpiresAt, kind}, never cached, no
//    `token` key. `static` (AUTH_STATIC_CREDENTIALS) is refused with a
//    client error (400) before any credential check. Firebase
//    Authentication is never called.
//  - Firebase (default): unchanged, {token} with a custom token.
// Through express with the real cors, modes and session store; the
// database is in memory (testing/memoryRtdb.js).

jest.mock('firebase-functions/v2/https', () => ({ onRequest: jest.fn((options, handler) => handler) }));
jest.mock('firebase-functions/v2', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), log: jest.fn() } }));
jest.mock('firebase-functions/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), log: jest.fn(), debug: jest.fn() }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));
jest.mock('../projectConfig', () => ({
  loadProjectConfig: jest.fn(),
  readDeployedFeatures: jest.fn(),
  runtimeProjectId: jest.fn(() => 'lspl-test'),
}));

const express = require('express');
const { listen } = require('../api/http/testing/listen');
const { createMemoryRtdb } = require('../testing/memoryRtdb');
const { createRtdbSessionStore, PATH: SESSIONS } = require('../sessions/adapters/rtdbSessionStore');
const { verifySession } = require('../sessions/application/verifySession');
const { sessionKeyOf } = require('../sessions/domain/sessionToken');
const { ABSOLUTE_LIFETIME_MS, IDLE_LIFETIME_MS } = require('../sessions/domain/session');
const { poisonedAuth, leaksOf, loggedTexts } = require('../api/http/testing/sessionAuth');

const GUEST_TOKEN = 'guest-access-token-1';
const KIOSK_TOKEN = 'kiosk-access-token-1';
const STATIC_CREDENTIALS = 'operator:s3cret-pass,other:other-pass';
const SESSION_ANSWER_KEYS = ['absoluteExpiresAt', 'expiresAt', 'kind', 'sessionToken'];

const configOf = mode => ({
  firebaseProjectId: 'lspl-test',
  ...(mode === 'session' ? { firebaseAuth: false } : {}),
});

describe('functions', () => {
  describe('auth (token dispatcher) by auth mode (FA4)', () => {
    let server;
    let consoleSpies;

    beforeEach(() => {
      consoleSpies = ['log', 'info', 'warn', 'error'].map(level => jest.spyOn(console, level).mockImplementation(() => undefined));
      process.env.AUTH_STATIC_CREDENTIALS = STATIC_CREDENTIALS;
    });

    afterEach(async () => {
      consoleSpies.forEach(spy => spy.mockRestore());
      delete process.env.AUTH_STATIC_CREDENTIALS;
      if (server) {
        await server.close();
        server = null;
      }
    });

    // Loads functions/auth/index.js with the project config of `mode`
    // ('session' | 'firebase') and serves it as Cloud Functions would
    // (the body parsed).
    // `config`: what loadProjectConfig gives, if not the config of `mode`
    // (readDeployedFeatures follows `mode` either way).
    async function start(mode, { config = configOf(mode) } = {}) {
      const db = createMemoryRtdb({ settings: { guestAccessToken: GUEST_TOKEN, kioskAccessToken: KIOSK_TOKEN } });
      const poisoned = poisonedAuth();
      const firebase = { createCustomToken: jest.fn(async uid => `custom-token-${uid}`) };
      let handler;
      let mocks;
      jest.isolateModules(() => {
        const projectConfig = require('../projectConfig');
        projectConfig.loadProjectConfig.mockReturnValue(config);
        projectConfig.readDeployedFeatures.mockReturnValue({ movementDetectionEnabled: false, firebaseAuth: mode !== 'session' });
        require('firebase-admin/auth').getAuth.mockImplementation(mode === 'session' ? poisoned.auth : () => firebase);
        require('firebase-admin/database').getDatabase.mockReturnValue(db);
        handler = require('./index');
        mocks = {
          projectConfig,
          logger: require('firebase-functions/v2').logger,
          functionsLogger: require('firebase-functions/logger'),
        };
      });
      const app = express();
      app.use(express.json());
      app.use((req, res) => handler(req, res));
      server = await listen(app);
      const post = async (body) => {
        // A request that never ends fails fast instead of at the timeout
        const response = await server.request('/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(2000),
        });
        const text = await response.text();
        let json = null;
        try {
          json = JSON.parse(text);
        } catch (e) {
          json = null;
        }
        return { status: response.status, cacheControl: response.headers.get('cache-control'), text, body: json };
      };
      const sessions = createRtdbSessionStore({ db: () => db });
      const logged = () => [
        ...loggedTexts(...consoleSpies),
        ...loggedTexts(...Object.values(mocks.logger), ...Object.values(mocks.functionsLogger)),
      ];
      return { db, sessions, poisoned, firebase, post, logged, mocks, stored: () => db.read(SESSIONS) || {} };
    }

    describe('under firebaseAuth: false', () => {
      it.each([
        ['guest_token', 'guest', GUEST_TOKEN],
        ['kiosk_token', 'kiosk', KIOSK_TOKEN],
      ])('%s with the right token issues a %s session, never cached, without Firebase', async (mode, kind, token) => {
        const { sessions, poisoned, post, stored } = await start('session');

        const answer = await post({ mode, token });

        expect(answer.status).toBe(200);
        expect(answer.cacheControl).toMatch(/no-store/);
        expect(Object.keys(answer.body).sort()).toEqual(SESSION_ANSWER_KEYS);
        expect(answer.body).not.toHaveProperty('token');
        expect(answer.body.kind).toBe(kind);
        const view = await verifySession({ store: sessions, now: Date.now, token: answer.body.sessionToken });
        expect(view).toEqual(expect.objectContaining({ kind }));
        expect(view).not.toHaveProperty('email');
        expect(view).not.toHaveProperty('sub');
        expect(answer.body.expiresAt).toBe(view.createdAt + IDLE_LIFETIME_MS);
        expect(answer.body.absoluteExpiresAt).toBe(view.createdAt + ABSOLUTE_LIFETIME_MS);
        expect(Object.keys(stored())).toEqual([sessionKeyOf(answer.body.sessionToken)]);
        expect(poisoned.touched).toEqual([]);
      });

      it.each([
        ['guest_token', KIOSK_TOKEN],
        ['guest_token', 'wrong'],
        ['kiosk_token', GUEST_TOKEN],
        ['kiosk_token', 'wrong'],
      ])('%s with another token (%s) issues no session', async (mode, token) => {
        const { poisoned, post, stored } = await start('session');

        const answer = await post({ mode, token });

        expect([200, 401]).toContain(answer.status);
        expect(answer.body.sessionToken === undefined || answer.body.sessionToken === null).toBe(true);
        expect(answer.body).not.toHaveProperty('token');
        expect(stored()).toEqual({});
        expect(poisoned.touched).toEqual([]);
      });

      it('issues no session where no guest token is set', async () => {
        const { db, post, stored } = await start('session');
        await db.ref('settings/guestAccessToken').remove();

        const answer = await post({ mode: 'guest_token', token: GUEST_TOKEN });

        expect([200, 401]).toContain(answer.status);
        expect(stored()).toEqual({});
      });

      it.each([
        ['guest_token', 'guest'],
        ['kiosk_token', 'kiosk'],
      ])('binds the %s session to the token: it ends when the token rotates, even if never revoked', async (mode, kind) => {
        const { db, sessions, post } = await start('session');
        const answer = await post({ mode, token: kind === 'guest' ? GUEST_TOKEN : KIOSK_TOKEN });
        expect(answer.status).toBe(200);
        const verify = () => verifySession({ store: sessions, now: Date.now, token: answer.body.sessionToken });
        expect(await verify()).not.toBeNull();

        await db.ref(`settings/${kind}AccessToken`).set('rotated-access-token');

        expect(await verify()).toBeNull();
      });

      it.each(['guest_token', 'kiosk_token'])('answers 400 to %s without a token, and issues nothing', async (mode) => {
        const { post, stored, poisoned } = await start('session');
        const answer = await post({ mode });
        expect(answer.status).toBe(400);
        expect(answer.cacheControl).toMatch(/no-store/);
        expect(stored()).toEqual({});
        expect(poisoned.touched).toEqual([]);
      });

      it('answers 500 and issues nothing when the access token cannot be read', async () => {
        const { db, post, stored, poisoned } = await start('session');
        db.failOn('settings', 'once', new Error('database offline'));

        const answer = await post({ mode: 'guest_token', token: GUEST_TOKEN });

        expect(answer.status).toBe(500);
        expect(stored()).toEqual({});
        expect(poisoned.touched).toEqual([]);
      });

      it('issues sessions without Firebase where the exports are those of session mode, though the config is not for this project', async () => {
        // readDeployedFeatures (functions/index.js exports) says false,
        // loadProjectConfig the disabled defaults (another project's file)
        const disabled = { reportApiEnabled: false, movementDetectionEnabled: false, firebaseAuth: true };
        const { post, poisoned } = await start('session', { config: disabled });

        const answer = await post({ mode: 'guest_token', token: GUEST_TOKEN });

        expect(answer.status).toBe(200);
        expect(answer.body.kind).toBe('guest');
        expect(answer.body).not.toHaveProperty('token');
        expect(poisoned.touched).toEqual([]);
      });

      it('answers 400 to an unknown mode, as today, and issues nothing', async () => {
        const { post, stored } = await start('session');
        expect((await post({ mode: 'unknown', token: GUEST_TOKEN })).status).toBe(400);
        expect(stored()).toEqual({});
      });

      it('refuses static with a client error before any credential check', async () => {
        const { db, poisoned, post, stored } = await start('session');
        const pathsBefore = db.paths().length;

        const right = await post({ mode: 'static', username: 'operator', password: 's3cret-pass' });
        const wrong = await post({ mode: 'static', username: 'operator', password: 'guess' });
        const none = await post({ mode: 'static' });

        expect([right.status, wrong.status, none.status]).toEqual([400, 400, 400]);
        // The same refusal whatever the credentials: none was checked
        expect(right.text).toBe(wrong.text);
        expect(right.text).toBe(none.text);
        expect(right.text).not.toContain('s3cret-pass');
        // Not even the per-IP throttle of the static login was read
        expect(db.paths().slice(pathsBefore).filter(path => path.startsWith('staticAuthRateLimits'))).toEqual([]);
        expect(stored()).toEqual({});
        expect(poisoned.touched).toEqual([]);
      });

      it('answers 500 and issues nothing when the session store cannot be written', async () => {
        const { db, post, stored, poisoned } = await start('session');
        db.failOn(SESSIONS, 'set', new Error('database offline'));

        const answer = await post({ mode: 'guest_token', token: GUEST_TOKEN });

        expect(answer.status).toBe(500);
        expect(answer.text).not.toMatch(/sessionToken|"token"/);
        expect(stored()).toEqual({});
        expect(poisoned.touched).toEqual([]);
      });

      it('logs neither the session token, nor its key, nor the access token', async () => {
        const { post, logged } = await start('session');
        const answer = await post({ mode: 'kiosk_token', token: KIOSK_TOKEN });
        expect(answer.status).toBe(200);

        expect(leaksOf(answer.body.sessionToken, logged())).toEqual([]);
        expect(logged().filter(text => text.includes(KIOSK_TOKEN))).toEqual([]);
      });

      it('decides the mode once, when the module loads', async () => {
        const { mocks, poisoned, post } = await start('session');
        mocks.projectConfig.loadProjectConfig.mockReturnValue(configOf('firebase'));
        mocks.projectConfig.readDeployedFeatures.mockReturnValue({ movementDetectionEnabled: false, firebaseAuth: true });

        const answer = await post({ mode: 'guest_token', token: GUEST_TOKEN });

        expect(answer.status).toBe(200);
        expect(answer.body.kind).toBe('guest');
        expect(poisoned.touched).toEqual([]);
      });
    });

    describe('with Firebase Authentication (unchanged)', () => {
      it.each([
        ['guest_token', 'guest', GUEST_TOKEN],
        ['kiosk_token', 'kiosk', KIOSK_TOKEN],
      ])('%s answers {token}, a custom token of the uid %s, and issues no session', async (mode, uid, token) => {
        const { firebase, post, stored } = await start('firebase');

        const answer = await post({ mode, token });

        expect(answer.status).toBe(200);
        expect(answer.body).toEqual({ token: `custom-token-${uid}` });
        expect(firebase.createCustomToken.mock.calls).toEqual([[uid]]);
        expect(stored()).toEqual({});
      });

      it('answers {token: null} to a wrong token', async () => {
        const { firebase, post } = await start('firebase');
        const answer = await post({ mode: 'guest_token', token: 'wrong' });
        expect(answer.status).toBe(200);
        expect(answer.body).toEqual({ token: null });
        expect(firebase.createCustomToken).not.toHaveBeenCalled();
      });

      it('answers 400 to guest_token without a token (it used to never answer)', async () => {
        const { firebase, post } = await start('firebase');
        const answer = await post({ mode: 'guest_token' });
        expect(answer.status).toBe(400);
        expect(firebase.createCustomToken).not.toHaveBeenCalled();
      });

      it('answers 500 when the access token cannot be read', async () => {
        const { db, firebase, post } = await start('firebase');
        db.failOn('settings', 'once', new Error('database offline'));
        const answer = await post({ mode: 'kiosk_token', token: KIOSK_TOKEN });
        expect(answer.status).toBe(500);
        expect(firebase.createCustomToken).not.toHaveBeenCalled();
      });

      it('signs the static operator in with a custom token of its username', async () => {
        const { firebase, post } = await start('firebase');
        const answer = await post({ mode: 'static', username: 'operator', password: 's3cret-pass' });
        expect(answer.status).toBe(200);
        expect(answer.body).toEqual({ token: 'custom-token-operator' });
        expect(firebase.createCustomToken.mock.calls).toEqual([['operator']]);
      });
    });
  });
});
