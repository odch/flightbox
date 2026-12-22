/** @jest-environment node */
'use strict';

// FA4: the sign-out of an instance session, POST /auth/session/sign-out
// (also under /api), registered by the composition (functions/api/
// index.js) only where firebaseAuth is false. It takes the session token
// as the bearer (`Authorization: Bearer <token>`) and revokes exactly that
// session (functions/sessions revokeSession) in the Realtime Database
// store:
//  - 204 without a body, also for a token of the right shape that names no
//    session (unknown, expired, signed out before): idempotent;
//  - 401 without a bearer; 400 or 401 for a bearer that is no session
//    token (malformed); nothing is revoked then;
//  - 500 when the store cannot be written (an outage is no sign-out);
//  - no other session ends; the token and its key appear in no answer and
//    no log line; Firebase Authentication is never called.
// A sign-out at the central login ends no instance session (agreed), so
// nothing here listens for one.

jest.mock('firebase-functions/v2/https', () => ({ onRequest: (options, app) => app }));
jest.mock('firebase-functions/logger', () => ({
  error: jest.fn(), warn: jest.fn(), info: jest.fn(), log: jest.fn(), debug: jest.fn(), write: jest.fn(),
}));
jest.mock('../projectConfig', () => ({
  loadProjectConfig: jest.fn(),
  runtimeProjectId: jest.fn(() => 'lspl-test'),
  readDeployedFeatures: jest.fn(() => ({ movementDetectionEnabled: false })),
}));
jest.mock('../ppr/enabled', () => ({ isPprEnabled: jest.fn(() => false) }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));
jest.mock('firebase-admin/app', () => ({ getApp: jest.fn() }));

const logger = require('firebase-functions/logger');
const projects = require('../../projects');
const { buildServerConfig } = require('../../tasks/generateServerConfig');
const { listen } = require('./http/testing/listen');
const { createMemoryRtdb } = require('../testing/memoryRtdb');
const { createRtdbSessionStore, PATH: SESSIONS } = require('../sessions/adapters/rtdbSessionStore');
const { sessionKeyOf } = require('../sessions/domain/sessionToken');
const {
  ADMIN_EMAIL, ADMIN_KEY, PERSONAL_EMAIL, FIREBASE_ID_TOKEN, SHARED_TOKEN_SETTINGS, GUEST_REQUEST, KIOSK_REQUEST,
  poisonedAuth, issueTestSession, personalRequest, leaksOf, loggedTexts,
} = require('./http/testing/sessionAuth');

const BASE = Object.freeze(buildServerConfig('lspl', projects.load('lspl'), 'test'));
const SESSION_CONFIG = Object.freeze({ ...BASE, firebaseAuth: false });
const FIREBASE_CONFIG = Object.freeze({ ...BASE, firebaseAuth: true });

const PATHS = ['/auth/session/sign-out', '/api/auth/session/sign-out'];
const DAY = 24 * 60 * 60 * 1000;

// Only the test servers on this machine
const realFetch = global.fetch;
beforeAll(() => {
  global.fetch = (resource, init) => {
    const url = String(resource instanceof Request ? resource.url : resource);
    if (!url.startsWith('http://127.0.0.1:')) {
      return Promise.reject(new Error(`no network in this spec: ${new URL(url).host}`));
    }
    return realFetch(resource, init);
  };
});
afterAll(() => {
  global.fetch = realFetch;
});

describe('functions', () => {
  describe('api: the sign-out of an instance session (FA4)', () => {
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
      ...loggedTexts(logger.error, logger.warn, logger.info, logger.log, logger.debug, logger.write),
      ...loggedTexts(...consoleSpies),
    ];

    // The api function of the composition, with `config`, on an in-memory
    // database (the real session store on it)
    async function start(config) {
      const db = createMemoryRtdb({ admins: { [ADMIN_KEY]: true }, settings: SHARED_TOKEN_SETTINGS });
      const poisoned = poisonedAuth();
      let api;
      jest.isolateModules(() => {
        require('../projectConfig').loadProjectConfig.mockReturnValue(config);
        require('firebase-admin/auth').getAuth.mockImplementation(poisoned.auth);
        require('firebase-admin/database').getDatabase.mockReturnValue(db);
        api = require('./index');
      });
      server = await listen(api);
      const store = createRtdbSessionStore({ db: () => db });
      const issue = async (request, now = Date.now) => (await issueTestSession({ store, now, request })).token;
      const send = async (method, path, authorization) => {
        const response = await server.request(path, {
          method,
          headers: authorization === undefined ? {} : { Authorization: authorization },
          signal: AbortSignal.timeout(2000),
        });
        return { status: response.status, text: await response.text() };
      };
      const signOut = (token, path = PATHS[0]) => send('POST', path, token === undefined ? undefined : `Bearer ${token}`);
      // Whether the API lets `token` in (GET /users/me/session)
      const signedIn = async token => (await send('GET', '/users/me/session', `Bearer ${token}`)).status === 200;
      return { db, poisoned, issue, signOut, signedIn, send, stored: () => db.read(SESSIONS) || {} };
    }

    it.each(PATHS)('is no route where Firebase Authentication is on (%s)', async (path) => {
      const { signOut, issue } = await start(FIREBASE_CONFIG);
      const token = await issue(personalRequest());
      expect((await signOut(token, path)).status).toBe(404);
    });

    describe('under firebaseAuth: false', () => {
      it.each(PATHS)('ends the session of the bearer and no other (%s)', async (path) => {
        const { issue, signOut, signedIn, poisoned, stored } = await start(SESSION_CONFIG);
        const mine = await issue(personalRequest(PERSONAL_EMAIL));
        const others = [
          await issue(personalRequest(PERSONAL_EMAIL)),
          await issue(personalRequest(ADMIN_EMAIL)),
          await issue(GUEST_REQUEST),
          await issue(KIOSK_REQUEST),
        ];
        expect(await signedIn(mine)).toBe(true);

        const answer = await signOut(mine, path);

        expect(answer.status).toBe(204);
        expect(answer.text).toBe('');
        expect(await signedIn(mine)).toBe(false);
        for (const other of others) {
          expect(await signedIn(other)).toBe(true);
        }
        expect(Object.keys(stored()).sort()).toEqual(others.map(sessionKeyOf).sort());
        expect(poisoned.touched).toEqual([]);
      });

      it.each([
        ['guest', GUEST_REQUEST],
        ['kiosk', KIOSK_REQUEST],
      ])('ends a %s session alone, not the other sessions of its kind', async (label, request) => {
        const { issue, signOut, signedIn } = await start(SESSION_CONFIG);
        const mine = await issue(request);
        const sameKind = await issue(request);

        expect((await signOut(mine)).status).toBe(204);

        expect(await signedIn(mine)).toBe(false);
        expect(await signedIn(sameKind)).toBe(true);
      });

      it('answers 204 again for a session signed out before (idempotent)', async () => {
        const { issue, signOut } = await start(SESSION_CONFIG);
        const token = await issue(personalRequest());

        expect((await signOut(token)).status).toBe(204);
        expect((await signOut(token)).status).toBe(204);
      });

      it('answers 204 to a token of the right shape that names no session, and changes nothing', async () => {
        const { issue, signOut, stored } = await start(SESSION_CONFIG);
        await issue(personalRequest());
        const before = stored();
        const unknown = 'A'.repeat(43);

        expect((await signOut(unknown)).status).toBe(204);
        expect(stored()).toEqual(before);
      });

      it('answers 204 to an expired session and removes it', async () => {
        const { issue, signOut, stored } = await start(SESSION_CONFIG);
        const expired = await issue(personalRequest(), () => Date.now() - 31 * DAY);
        expect(stored()).toHaveProperty(sessionKeyOf(expired));

        expect((await signOut(expired)).status).toBe(204);
        expect(stored()).not.toHaveProperty(sessionKeyOf(expired));
      });

      it('answers 401 without a bearer, and ends nothing', async () => {
        const { issue, send, signedIn, poisoned } = await start(SESSION_CONFIG);
        const token = await issue(personalRequest());

        expect((await send('POST', PATHS[0])).status).toBe(401);
        expect((await send('POST', PATHS[0], `Basic ${Buffer.from('a:b').toString('base64')}`)).status).toBe(401);
        expect((await send('POST', PATHS[0], token)).status).toBe(401);
        expect(await signedIn(token)).toBe(true);
        expect(poisoned.touched).toEqual([]);
      });

      it.each([
        ['too short', 'A'.repeat(42)],
        ['too long', 'A'.repeat(44)],
        ['with other characters', `${'A'.repeat(42)}=`],
        ['a Firebase ID token', FIREBASE_ID_TOKEN],
        ['a session key', 'a'.repeat(64)],
      ])('answers 400 or 401 to a bearer %s, and ends nothing', async (label, bearer) => {
        const { issue, signOut, stored, poisoned } = await start(SESSION_CONFIG);
        await issue(personalRequest());
        const before = stored();

        const answer = await signOut(bearer);

        expect([400, 401]).toContain(answer.status);
        expect(stored()).toEqual(before);
        expect(poisoned.touched).toEqual([]);
      });

      it('answers 500 when the session store cannot be written, and logs neither token nor key', async () => {
        const { db, issue, signOut, signedIn } = await start(SESSION_CONFIG);
        const token = await issue(personalRequest());
        // The failure names the path, with the session key in it
        db.failOn(SESSIONS, 'remove', new Error(`Permission denied at /${SESSIONS}/${sessionKeyOf(token)}`));
        db.failOn(SESSIONS, 'update', new Error(`Permission denied at /${SESSIONS}/${sessionKeyOf(token)}`));
        db.failOn(SESSIONS, 'set', new Error(`Permission denied at /${SESSIONS}/${sessionKeyOf(token)}`));

        const answer = await signOut(token);

        expect(answer.status).toBe(500);
        expect(leaksOf(token, [answer.text, ...allLogged()])).toEqual([]);
        db.heal();
        expect(await signedIn(token)).toBe(true);
      });

      it('puts the token and its key in no answer and no log line', async () => {
        const { issue, signOut } = await start(SESSION_CONFIG);
        const token = await issue(personalRequest(ADMIN_EMAIL));
        const answers = [(await signOut(token)).text, (await signOut(token)).text];

        expect(leaksOf(token, [...answers, ...allLogged()])).toEqual([]);
        expect(allLogged().filter(text => text.includes(ADMIN_EMAIL) || text.includes(ADMIN_KEY))).toEqual([]);
      });

      it('takes no other method', async () => {
        const { issue, send, signedIn } = await start(SESSION_CONFIG);
        const token = await issue(personalRequest());
        for (const method of ['GET', 'PUT', 'DELETE']) {
          expect([404, 405]).toContain((await send(method, PATHS[0], `Bearer ${token}`)).status);
        }
        expect(await signedIn(token)).toBe(true);
      });
    });
  });
});
