/** @jest-environment node */
'use strict';

jest.mock('firebase-functions/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const crypto = require('crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const logger = require('firebase-functions/logger');
const { registerPilotAppRoutes } = require('./pilotAppRoutes');
const { appConfigOf } = require('../domain/appConfig');
const { createRtdbProfileStore } = require('../adapters/rtdbProfileStore');
const { createAppUsers } = require('../../api/appUser');
const { createLoginTokenVerifier } = require('../../api/http/loginTokens');
const { listen } = require('../../api/http/testing/listen');

// A generated project config (tasks/generateServerConfig.js).
const CONFIG = Object.freeze({
  project: 'lsxy',
  env: 'test',
  firebaseProjectId: 'lsxy-test',
  reportApiEnabled: false,
  memberManagement: false,
  movementDetectionEnabled: false,
  lockOnDateTime: false,
  loginForm: 'email',
  enabledFlightTypes: ['private', 'instruction'],
  aircraftCategories: ['Flugzeug', 'Motorsegler'],
  aerodrome: {
    ICAO: 'LSXY',
    name: 'Testflugplatz',
    timeZone: 'Europe/Zurich',
    referencePoint: { lat: 47.1, lon: 9.2 },
    runways: [{ name: '12', type: 'A' }, { name: '30', type: 'A' }],
    departureRoutes: [{ name: 'N', label: 'Nord' }],
    arrivalRoutes: [{ name: 'N', label: 'Nord' }],
    noRunwayIfHelicopter: true,
  },
  paymentMethods: [{ name: 'checkout', authCondition: 'notKiosk' }, { name: 'invoice' }],
  homebasePayment: true,
  themeColor: '#063155',
  appUrl: 'https://lsxy-test.web.app',
  departureCommitRequirements: [{ de: 'Meine Ausweise sind gültig.', en: 'My documents are valid.' }],
  centralLogin: {
    issuer: 'https://app.example.ch',
    jwksUri: 'https://app.example.ch/oidc/jwks',
    audience: 'flightbox-lsxy-test',
  },
});

// The app's Firebase users: ID tokens are "token-<uid>"; by e-mail for the
// callers of the central login. Shared sessions sign in as guest and kiosk.
const USERS = {
  'pilot-uid': { email: 'pilot@example.com' },
  'other-uid': { email: 'other@example.com' },
  'admin-uid': { email: 'admin@example.com' },
  'unverified-uid': { email: 'unverified@example.com', emailVerified: false },
};

// Everything the app may store in a profile.
const ANNA = Object.freeze({
  memberNr: '4711',
  email: 'anna.muster@example.com',
  firstname: 'Anna',
  lastname: 'Muster',
  phone: '+41 79 123 45 67',
  language: 'de',
  privacyPolicyAcceptedAt: '2026-03-01T10:00:00.000Z',
  aircrafts: [{ immatriculation: 'HBKOF', aircraftType: 'C172', aircraftCategory: 'Flugzeug', mtow: 1043 }],
});
const ANNA_VIEW = Object.freeze({
  firstname: 'Anna',
  lastname: 'Muster',
  phone: '+41 79 123 45 67',
  aircrafts: [{ immatriculation: 'HBKOF', aircraftType: 'C172', aircraftCategory: 'Flugzeug', mtow: 1043 }],
});

function fakeAuth() {
  return {
    verifyIdToken: jest.fn(async token => {
      if (!token.startsWith('token-')) {
        throw Object.assign(new Error('bad token'), { code: 'auth/argument-error' });
      }
      const uid = token.slice('token-'.length);
      return USERS[uid] ? { uid, email: USERS[uid].email, email_verified: true } : { uid };
    }),
    getUserByEmail: jest.fn(async email => {
      const uid = Object.keys(USERS).find(key => USERS[key].email === email);
      if (!uid) {
        throw Object.assign(new Error('no user'), { code: 'auth/user-not-found' });
      }
      return { uid, email, emailVerified: true, disabled: false, ...USERS[uid] };
    }),
  };
}

// The database by path: /admins, /profiles and /settings; the paths read
// and the updates written.
let data = {};
let reads = [];
let updates = [];
const fakeDb = () => ({
  ref: path => {
    const key = path.replace(/^\//, '');
    reads.push(key);
    return {
      once: async () => ({ val: () => data[key] ?? null }),
      update: async value => {
        updates.push({ path: key, value });
      },
    };
  },
});

describe('functions', () => {
  describe('pilotApp/http/pilotAppRoutes', () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwks = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'ES256', use: 'sig' }] };
    const SUB = '7f3c1a52-0d7e-4c43-9a55-2a1f1a0e8b11';
    let server;
    let withoutLogin;
    let auth;

    // What the login issues to the pilot app by token exchange.
    const loginToken = (claims = {}, audience = CONFIG.centralLogin.audience) => jwt.sign(
      { sub: SUB, email: 'pilot@example.com', email_verified: true, scope: 'profile:read', ...claims },
      privateKey,
      { algorithm: 'ES256', issuer: CONFIG.centralLogin.issuer, audience, expiresIn: 300, header: { typ: 'at+jwt', kid: 'k1', alg: 'ES256' } }
    );

    beforeAll(async () => {
      const authProxy = () => auth;
      const register = (config, options) => {
        const app = express();
        registerPilotAppRoutes(app, config, {
          auth: authProxy,
          db: fakeDb,
          profileStore: createRtdbProfileStore({ db: fakeDb, appUsers: createAppUsers({ authMode: 'firebase', auth: authProxy }) }),
          ...options,
        });
        return listen(app);
      };
      const fetchImpl = async () => ({ ok: true, status: 200, json: async () => jwks });
      server = await register(CONFIG, { loginTokens: createLoginTokenVerifier(CONFIG.centralLogin, { fetchImpl }) });
      const { centralLogin, ...config } = CONFIG;
      withoutLogin = await register(config, {});
    });

    afterAll(() => Promise.all([server.close(), withoutLogin.close()]));

    beforeEach(() => {
      jest.clearAllMocks();
      auth = fakeAuth();
      data = {};
      reads = [];
      updates = [];
    });

    describe('GET /app/config', () => {
      it.each(['/api/app/config', '/app/config'])('answers the instance configuration on %s, without login', async path => {
        const response = await server.request(path);

        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('public, max-age=300');
        expect(response.headers.get('content-type')).toMatch(/^application\/json/);
        expect(response.headers.get('x-request-id')).toBeTruthy();
        expect(await response.json()).toEqual(appConfigOf(CONFIG));
      });

      it('answers the same with any Authorization header (it does not check one)', async () => {
        const response = await server.request('/api/app/config', { headers: { Authorization: 'Bearer not-a-token' } });

        expect(response.status).toBe(200);
        expect((await response.json()).icao).toBe('LSXY');
      });

      it('gives of centralLogin only the audience and whether the app sends profile changes', async () => {
        const body = await (await server.request('/api/app/config')).json();

        expect(body.centralLogin).toEqual({
          audience: 'flightbox-lsxy-test', profileSync: false, signIn: false, profileToken: false,
        });
        expect(JSON.stringify(body)).not.toContain('https://app.example.ch');
      });

      it('answers without a login, reading only the privacy policy and status settings', async () => {
        await server.request('/api/app/config');

        expect(auth.verifyIdToken).not.toHaveBeenCalled();
        expect(auth.getUserByEmail).not.toHaveBeenCalled();
        expect(reads.sort()).toEqual(['settings/aerodromeStatusBannerEnabled', 'settings/privacyPolicyUrl']);
      });

      it('shows pilots the aerodrome status as the admins switched it, as it is now', async () => {
        const aerodromeStatus = async () => (await (await server.request('/api/app/config')).json()).aerodromeStatus;

        expect(await aerodromeStatus()).toBe(false);
        data['settings/aerodromeStatusBannerEnabled'] = true;
        expect(await aerodromeStatus()).toBe(true);
        data['settings/aerodromeStatusBannerEnabled'] = false;
        expect(await aerodromeStatus()).toBe(false);
      });

      it('links the privacy policy the aerodrome\'s admins set, as it is now', async () => {
        const privacyPolicyUrl = async () => (await (await server.request('/api/app/config')).json()).privacyPolicyUrl;

        expect(await privacyPolicyUrl()).toBeNull();
        data['settings/privacyPolicyUrl'] = ' https://lsxy.ch/datenschutz ';
        expect(await privacyPolicyUrl()).toBe('https://lsxy.ch/datenschutz');
        data['settings/privacyPolicyUrl'] = 'javascript:alert(1)';
        expect(await privacyPolicyUrl()).toBeNull();
      });

      it('answers 500 when the settings cannot be read, and logs it', async () => {
        const app = express();
        registerPilotAppRoutes(app, CONFIG, {
          auth: () => auth,
          db: fakeDb,
          settings: {
            privacyPolicyUrl: async () => { throw new Error('database down'); },
            aerodromeStatus: async () => true,
          },
          loginTokens: null,
        });
        const failing = await listen(app);
        try {
          const response = await failing.request('/api/app/config');

          expect(response.status).toBe(500);
          expect(await response.json()).toEqual({ error: { code: 'internal', message: 'Internal error' } });
          expect(logger.error).toHaveBeenCalledWith('API request failed', expect.objectContaining({
            error: expect.stringContaining('database down'),
          }));
        } finally {
          await failing.close();
        }
      });

      it('answers 500 for a config without the fields, and logs it', async () => {
        const app = express();
        registerPilotAppRoutes(app, { reportApiEnabled: true, firebaseProjectId: 'lsxy-test' });
        const old = await listen(app);
        try {
          const response = await old.request('/api/app/config');

          expect(response.status).toBe(500);
          expect(await response.json()).toEqual({ error: { code: 'internal', message: 'Internal error' } });
          expect(logger.error).toHaveBeenCalledWith('API request failed', expect.objectContaining({
            error: expect.stringContaining('Invalid app config'),
          }));
        } finally {
          await old.close();
        }
      });
    });

    describe('GET /app/profile', () => {
      const get = (token, target = server, path = '/api/app/profile') =>
        target.request(path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });

      const expectProfile = async (response, profile) => {
        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(response.headers.get('x-request-id')).toBeTruthy();
        expect(await response.json()).toStrictEqual({ profile });
      };

      const expectError = async (response, status, error) => {
        expect(response.status).toBe(status);
        expect(await response.json()).toEqual({ error });
      };

      describe('for a caller of the central login (profile:read)', () => {
        it('answers the profile of the app user with the token\'s e-mail, only the fields of the contract', async () => {
          data = { 'profiles/pilot-uid': ANNA, 'profiles/other-uid': { firstname: 'Otto' } };

          await expectProfile(await get(loginToken()), ANNA_VIEW);
          expect(auth.getUserByEmail).toHaveBeenCalledWith('pilot@example.com');
        });

        it('leaves out member number, e-mail, language and privacy fields', async () => {
          data = { 'profiles/pilot-uid': ANNA };
          const text = await (await get(loginToken())).text();

          ['memberNr', '4711', 'anna.muster@example.com', 'language', 'privacyPolicyAcceptedAt']
            .forEach(field => expect(text).not.toContain(field));
        });

        it('answers null when there is no app user with the e-mail', async () => {
          data = { 'profiles/pilot-uid': ANNA };

          await expectProfile(await get(loginToken({ email: 'stranger@example.com' })), null);
        });

        it('answers null when the app user\'s address is not verified', async () => {
          data = { 'profiles/unverified-uid': ANNA };

          await expectProfile(await get(loginToken({ email: 'unverified@example.com' })), null);
        });

        it('answers null when the app user has no profile', async () => {
          await expectProfile(await get(loginToken()), null);
        });

        it('converts a profile of the single-aircraft shape', async () => {
          data = {
            'profiles/pilot-uid': {
              firstname: ' Anna ', lastname: 'Muster', immatriculation: 'HBKOF', aircraftType: 'C172', mtow: 1043,
              aircraftCategory: 'Flugzeug',
            },
          };

          await expectProfile(await get(loginToken()), {
            firstname: 'Anna',
            lastname: 'Muster',
            phone: null,
            aircrafts: [{ immatriculation: 'HBKOF', aircraftType: 'C172', aircraftCategory: 'Flugzeug', mtow: 1043 }],
          });
        });

        it('answers the profile with profile:read alone or with the movement scopes, on both paths', async () => {
          data = { 'profiles/pilot-uid': ANNA };

          await expectProfile(await get(loginToken({ scope: 'movements:write movements:read profile:read' })), ANNA_VIEW);
          await expectProfile(await get(loginToken(), server, '/app/profile'), ANNA_VIEW);
        });

        it('answers 403 insufficient-scope to a token without profile:read', async () => {
          data = { 'profiles/pilot-uid': ANNA };

          await expectError(await get(loginToken({ scope: 'movements:write movements:read' })), 403, {
            code: 'permission-denied',
            message: 'The token does not allow profile:read',
            details: { reason: 'insufficient-scope' },
          });
          expect(auth.getUserByEmail).not.toHaveBeenCalled();
        });

        it('answers 401 to a token of another instance, without a verified e-mail or scope', async () => {
          for (const token of [
            loginToken({}, 'flightbox-lszt-prod'),
            loginToken({ email_verified: false }),
            loginToken({ scope: 'openid profile' }),
          ]) {
            await expectError(await get(token), 401, { code: 'unauthenticated', message: 'Invalid or expired token' });
          }
          expect(auth.getUserByEmail).not.toHaveBeenCalled();
        });

        it('answers 401 where centralLogin is not configured', async () => {
          data = { 'profiles/pilot-uid': ANNA };

          expect((await get(loginToken(), withoutLogin)).status).toBe(401);
          expect(auth.getUserByEmail).not.toHaveBeenCalled();
        });
      });

      describe('for a user of the app (Firebase ID token)', () => {
        it('answers the user\'s own profile', async () => {
          data = { 'profiles/pilot-uid': ANNA, 'profiles/other-uid': { firstname: 'Otto', lastname: 'Andere' } };

          await expectProfile(await get('token-pilot-uid'), ANNA_VIEW);
          await expectProfile(await get('token-other-uid'), { firstname: 'Otto', lastname: 'Andere', phone: null, aircrafts: [] });
          expect(auth.getUserByEmail).not.toHaveBeenCalled();
        });

        it('answers null without a profile, also on instances without centralLogin', async () => {
          await expectProfile(await get('token-admin-uid'), null);
          data = { 'profiles/pilot-uid': ANNA };
          await expectProfile(await get('token-pilot-uid', withoutLogin), ANNA_VIEW);
        });

        it.each(['guest', 'kiosk'])('answers 403 to the %s session', async uid => {
          data = { [`profiles/${uid}`]: ANNA };

          await expectError(await get(`token-${uid}`), 403, {
            code: 'permission-denied',
            message: 'Not available to shared sessions',
            details: { reason: 'shared-session' },
          });
        });

        it('answers 401 without a valid token', async () => {
          await expectError(await get(null), 401, { code: 'unauthenticated', message: 'Authentication required' });
          expect((await get('forged')).status).toBe(401);
        });
      });

      it('answers 500 when the database fails, and logs it', async () => {
        const app = express();
        registerPilotAppRoutes(app, CONFIG, {
          auth: () => auth,
          db: fakeDb,
          profileStore: { appUserUidOf: async actor => actor.uid, loadProfile: async () => { throw new Error('database down'); } },
          loginTokens: null,
        });
        const failing = await listen(app);
        try {
          await expectError(await get('token-pilot-uid', failing), 500, { code: 'internal', message: 'Internal error' });
          expect(logger.error).toHaveBeenCalledWith('API request failed', expect.objectContaining({
            error: expect.stringContaining('database down'),
          }));
        } finally {
          await failing.close();
        }
      });
    });
    describe('PUT /app/profile', () => {
      const LINKED = Object.freeze({ ...ANNA, centralProfileSyncedAt: '2026-12-01T08:00:00.000Z' });
      const APP_PROFILE = Object.freeze({
        givenName: 'Anna',
        familyName: 'Neu',
        phone: '+41 79 765 43 21',
        aircraft: [{ immatriculation: 'hbxyz', aircraftCategory: 'Motorsegler', mtow: 850 }],
      });
      const writeToken = (claims = {}) => loginToken({ scope: 'profile:write', ...claims });

      const put = (token, body = { profile: APP_PROFILE }, { target = server, path = '/api/app/profile', type } = {}) =>
        target.request(path, {
          method: 'PUT',
          headers: {
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            'Content-Type': type || 'application/json',
          },
          body: typeof body === 'string' ? body : JSON.stringify(body),
        });

      const expectAnswer = async (response, body) => {
        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(await response.json()).toStrictEqual(body);
      };

      const expectError = async (response, status, error) => {
        expect(response.status).toBe(status);
        expect(await response.json()).toEqual({ error });
      };

      it.each(['/api/app/profile', '/app/profile'])('takes the app\'s profile over on %s', async path => {
        data = { 'profiles/pilot-uid': LINKED };

        await expectAnswer(await put(writeToken(), undefined, { path }), { applied: true });
        expect(auth.getUserByEmail).toHaveBeenCalledWith('pilot@example.com');
        expect(updates).toEqual([{
          path: 'profiles/pilot-uid',
          value: {
            immatriculation: null,
            aircraftType: null,
            mtow: null,
            aircraftCategory: null,
            firstname: 'Anna',
            lastname: 'Neu',
            phone: '+41 79 765 43 21',
            aircrafts: [{ immatriculation: 'HBXYZ', aircraftCategory: 'Motorsegler', mtow: 850 }],
            email: 'pilot@example.com',
            centralProfileSyncedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
          },
        }]);
        expect(logger.info).toHaveBeenCalledWith('Profile from the pilot app', expect.objectContaining({ applied: true }));
      });

      it('takes only categories of this instance', async () => {
        data = { 'profiles/pilot-uid': LINKED };
        const profile = { ...APP_PROFILE, aircraft: [{ immatriculation: 'HBXYZ', aircraftCategory: 'Rakete' }] };

        await expectAnswer(await put(writeToken(), { profile }), { applied: true });
        expect(updates[0].value.aircrafts).toEqual([{ immatriculation: 'HBXYZ' }]);
      });

      it('leaves a profile alone that the sign-in did not take over', async () => {
        data = { 'profiles/pilot-uid': ANNA };

        await expectAnswer(await put(writeToken()), { applied: false, reason: 'not-linked' });
        await expectAnswer(await put(writeToken({ email: 'other@example.com' })), { applied: false, reason: 'not-linked' });
        expect(updates).toEqual([]);
      });

      it('answers no-user when there is no usable app user with the e-mail', async () => {
        data = { 'profiles/unverified-uid': { ...LINKED } };

        await expectAnswer(await put(writeToken({ email: 'stranger@example.com' })), { applied: false, reason: 'no-user' });
        await expectAnswer(await put(writeToken({ email: 'unverified@example.com' })), { applied: false, reason: 'no-user' });
        expect(updates).toEqual([]);
      });

      it('keeps the profile when the app\'s has no names', async () => {
        data = { 'profiles/pilot-uid': LINKED };

        await expectAnswer(await put(writeToken(), { profile: { phone: '+41 79 765 43 21', aircraft: [] } }),
          { applied: false, reason: 'incomplete' });
        expect(updates).toEqual([]);
      });

      it('answers 403 insufficient-scope to a token without profile:write', async () => {
        data = { 'profiles/pilot-uid': LINKED };

        await expectError(await put(loginToken({ scope: 'movements:write movements:read profile:read' })), 403, {
          code: 'permission-denied',
          message: 'The token does not allow profile:write',
          details: { reason: 'insufficient-scope' },
        });
        expect(auth.getUserByEmail).not.toHaveBeenCalled();
        expect(updates).toEqual([]);
      });

      it.each(['pilot-uid', 'guest', 'kiosk'])('answers 403 central-login-required to the Firebase user %s', async uid => {
        data = { [`profiles/${uid}`]: LINKED };

        await expectError(await put(`token-${uid}`), 403, {
          code: 'permission-denied',
          message: 'Only for the pilot app',
          details: { reason: 'central-login-required' },
        });
        expect(updates).toEqual([]);
      });

      it('answers 401 without a valid token and where centralLogin is not configured', async () => {
        data = { 'profiles/pilot-uid': LINKED };

        await expectError(await put(null), 401, { code: 'unauthenticated', message: 'Authentication required' });
        expect((await put(loginToken({ scope: 'profile:write' }, 'flightbox-lszt-prod'))).status).toBe(401);
        expect((await put(writeToken(), undefined, { target: withoutLogin })).status).toBe(401);
        expect(updates).toEqual([]);
      });

      it.each([
        ['no profile', {}],
        ['a null profile', { profile: null }],
        ['a profile that is a list', { profile: [APP_PROFILE] }],
        ['a list', [APP_PROFILE]],
      ])('answers 400 to a body with %s', async (_, body) => {
        data = { 'profiles/pilot-uid': LINKED };

        const response = await put(writeToken(), body);

        expect(response.status).toBe(400);
        expect((await response.json()).error).toMatchObject({ code: 'invalid-argument', details: { reason: 'invalid-body' } });
        expect(updates).toEqual([]);
      });

      it('answers 400 to a body that is no JSON', async () => {
        const response = await put(writeToken(), 'profile=Anna', { type: 'application/x-www-form-urlencoded' });

        expect(response.status).toBe(400);
        expect(updates).toEqual([]);
      });

      it('answers 500 when the write fails, and logs it', async () => {
        const app = express();
        registerPilotAppRoutes(app, CONFIG, {
          auth: () => auth,
          db: fakeDb,
          profileStore: {
            appUserUidOf: async () => 'pilot-uid',
            loadProfile: async () => LINKED,
            takeOver: async () => { throw new Error('database down'); },
          },
          loginTokens: createLoginTokenVerifier(CONFIG.centralLogin, {
            fetchImpl: async () => ({ ok: true, status: 200, json: async () => jwks }),
          }),
        });
        const failing = await listen(app);
        try {
          await expectError(await put(writeToken(), undefined, { target: failing }), 500, {
            code: 'internal',
            message: 'Internal error',
          });
          expect(logger.error).toHaveBeenCalledWith('API request failed', expect.objectContaining({
            error: expect.stringContaining('database down'),
          }));
        } finally {
          await failing.close();
        }
      });
    });
  });
});
