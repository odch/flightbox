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
const {
  PERSONAL_KEY, FIREBASE_ID_TOKEN, SHARED_ACCESS_TOKENS, GUEST_REQUEST, KIOSK_REQUEST,
  poisonedAuth, issueTestSession, personalRequest, loggedTexts,
} = require('../../api/http/testing/sessionAuth');
const { createMemoryRtdb } = require('../../testing/memoryRtdb');
const { createMemorySessionStore } = require('../../sessions/adapters/memorySessionStore');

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

// The web app's sign-in through the central login (centralSignIn, see
// tasks/generateServerConfig.js buildCentralSignIn), without profileUrl.
const CENTRAL_SIGN_IN = Object.freeze({
  issuer: 'https://app.example.ch',
  jwksUri: 'https://app.example.ch/oidc/jwks',
  clientId: 'flightbox-web-lsxy-test',
  redirectUri: 'https://lsxy-test.web.app/central-sign-in',
});
const PROFILE_URL = 'https://app.example.ch/flightbox/profile';
// An instance that keeps the pilot's profile the same as the pilot app's
// (centralSignIn.profileUrl): the web app's sign-in takes it over and
// hands editing it to the pilot app, which sends its changes here
// (PUT /app/profile, only there). Without profileUrl (CONFIG,
// SIGN_IN_CONFIG) the web app edits the profile here.
const SYNC_CONFIG = Object.freeze({ ...CONFIG, centralSignIn: { ...CENTRAL_SIGN_IN, profileUrl: PROFILE_URL } });
const SIGN_IN_CONFIG = Object.freeze({ ...CONFIG, centralSignIn: CENTRAL_SIGN_IN });

const APP_PROFILE_PATHS = Object.freeze(['/api/app/profile', '/app/profile']);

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
// and the values written. A transaction runs as the Admin SDK runs it
// (functions/apiKeys/testing/memoryDb.js): first with null, again with the
// stored value where there is one; what it commits is stored and, where
// that changes the stored value, recorded.
let data = {};
let reads = [];
let writes = [];
const fakeDb = () => ({
  ref: path => {
    const key = path.replace(/^\//, '');
    reads.push(key);
    return {
      once: async () => ({ val: () => data[key] ?? null }),
      transaction: async fn => {
        const stored = data[key] ?? null;
        let value = fn(null);
        if (value !== undefined && stored !== null) {
          value = fn(JSON.parse(JSON.stringify(stored)));
        }
        if (value === undefined) {
          return { committed: false, snapshot: { val: () => stored } };
        }
        if (JSON.stringify(value) !== JSON.stringify(stored)) {
          data[key] = value;
          writes.push({ path: key, value });
        }
        return { committed: true, snapshot: { val: () => value } };
      },
    };
  },
});

describe('functions', () => {
  describe('pilotApp/http/pilotAppRoutes', () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwks = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'ES256', use: 'sig' }] };
    const SUB = '7f3c1a52-0d7e-4c43-9a55-2a1f1a0e8b11';
    // CONFIG: centralLogin, no centralSignIn
    let server;
    let withoutLogin;
    // SYNC_CONFIG: the instance keeps the profile the same as the pilot app
    let syncServer;
    let syncWithoutLogin;
    // SIGN_IN_CONFIG: a central sign-in without profileUrl
    let signInServer;
    let auth;

    // What the login issues to the pilot app by token exchange.
    const loginToken = (claims = {}, audience = CONFIG.centralLogin.audience) => jwt.sign(
      { sub: SUB, email: 'pilot@example.com', email_verified: true, scope: 'profile:read', ...claims },
      privateKey,
      { algorithm: 'ES256', issuer: CONFIG.centralLogin.issuer, audience, expiresIn: 300, header: { typ: 'at+jwt', kid: 'k1', alg: 'ES256' } }
    );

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
    // The login's tokens for the instance of `config` (with centralLogin)
    const withLoginTokens = config => ({ loginTokens: createLoginTokenVerifier(config.centralLogin, { fetchImpl }) });
    const withoutCentralLogin = ({ centralLogin, ...config }) => config;

    beforeAll(async () => {
      server = await register(CONFIG, withLoginTokens(CONFIG));
      withoutLogin = await register(withoutCentralLogin(CONFIG), {});
      syncServer = await register(SYNC_CONFIG, withLoginTokens(SYNC_CONFIG));
      syncWithoutLogin = await register(withoutCentralLogin(SYNC_CONFIG), {});
      signInServer = await register(SIGN_IN_CONFIG, withLoginTokens(SIGN_IN_CONFIG));
    });

    afterAll(() => Promise.all([server, withoutLogin, syncServer, syncWithoutLogin, signInServer].map(target => target.close())));

    beforeEach(() => {
      jest.clearAllMocks();
      auth = fakeAuth();
      data = {};
      reads = [];
      writes = [];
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

      it.each([
        ['keeps the profile the same as the pilot app (profileUrl)', () => syncServer, SYNC_CONFIG,
          { audience: 'flightbox-lsxy-test', profileSync: true, signIn: true, profileToken: true }],
        ['has a central sign-in without profileUrl', () => signInServer, SIGN_IN_CONFIG,
          { audience: 'flightbox-lsxy-test', profileSync: false, signIn: true, profileToken: false }],
      ])('answers the same where the instance %s', async (_, target, config, centralLogin) => {
        for (const path of ['/api/app/config', '/app/config']) {
          const response = await target().request(path);

          expect(response.status).toBe(200);
          expect(response.headers.get('cache-control')).toBe('public, max-age=300');
          const body = await response.json();
          expect(body).toEqual(appConfigOf(config));
          expect(body.centralLogin).toEqual(centralLogin);
          expect(JSON.stringify(body)).not.toContain('https://app.example.ch');
        }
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

        it('answers the same with a central sign-in, with profileUrl or without, on both paths', async () => {
          data = { 'profiles/pilot-uid': ANNA, 'profiles/other-uid': { firstname: 'Otto' } };

          for (const target of [syncServer, signInServer]) {
            for (const path of APP_PROFILE_PATHS) {
              await expectProfile(await get(loginToken(), target, path), ANNA_VIEW);
            }
          }
          expect(auth.getUserByEmail).toHaveBeenCalledWith('pilot@example.com');
          expect(writes).toEqual([]);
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
      // ANNA's profile as the central sign-in's takeover leaves it
      // (centralSignIn/adapters/rtdbProfiles.js): name, phone and aircraft
      // the app's, the token's e-mail and centralProfileSyncedAt set; every
      // other field stays.
      const TAKEN_OVER = Object.freeze({
        memberNr: '4711',
        email: 'pilot@example.com',
        firstname: 'Anna',
        lastname: 'Neu',
        phone: '+41 79 765 43 21',
        language: 'de',
        privacyPolicyAcceptedAt: '2026-03-01T10:00:00.000Z',
        aircrafts: [{ immatriculation: 'HBXYZ', aircraftCategory: 'Motorsegler', mtow: 850 }],
        centralProfileSyncedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      });
      const writeToken = (claims = {}) => loginToken({ scope: 'profile:write', ...claims });

      // To the instance that keeps the profile the same as the pilot app
      // (SYNC_CONFIG), unless `target` says otherwise.
      const put = (token, body = { profile: APP_PROFILE }, { target = syncServer, path = '/api/app/profile', type } = {}) =>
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
        expect(writes).toEqual([{ path: 'profiles/pilot-uid', value: TAKEN_OVER }]);
        expect(logger.info).toHaveBeenCalledWith('Profile from the pilot app', expect.objectContaining({ applied: true }));
      });

      it('takes only categories of this instance', async () => {
        data = { 'profiles/pilot-uid': LINKED };
        const profile = { ...APP_PROFILE, aircraft: [{ immatriculation: 'HBXYZ', aircraftCategory: 'Rakete' }] };

        await expectAnswer(await put(writeToken(), { profile }), { applied: true });
        expect(writes[0].value.aircrafts).toEqual([{ immatriculation: 'HBXYZ' }]);
      });

      // Once the pilot has a complete profile in the pilot app, that is the
      // original: the profile of the pilot's app user here becomes its
      // copy, linked by the sign-in or not, without a button.
      it('takes the app\'s profile over into a profile the sign-in did not take over, which links it', async () => {
        data = { 'profiles/pilot-uid': ANNA };

        await expectAnswer(await put(writeToken()), { applied: true });
        expect(writes).toEqual([{ path: 'profiles/pilot-uid', value: TAKEN_OVER }]);
      });

      it('writes nothing for an app user without a profile here', async () => {
        data = { 'profiles/pilot-uid': ANNA };

        await expectAnswer(await put(writeToken({ email: 'other@example.com' })), { applied: false, reason: 'no-profile' });
        expect(auth.getUserByEmail).toHaveBeenCalledWith('other@example.com');
        expect(writes).toEqual([]);
      });

      it('answers no-user when there is no usable app user with the e-mail', async () => {
        data = { 'profiles/unverified-uid': { ...LINKED } };

        await expectAnswer(await put(writeToken({ email: 'stranger@example.com' })), { applied: false, reason: 'no-user' });
        await expectAnswer(await put(writeToken({ email: 'unverified@example.com' })), { applied: false, reason: 'no-user' });
        expect(writes).toEqual([]);
      });

      it('keeps the profile when the app\'s has no names', async () => {
        data = { 'profiles/pilot-uid': LINKED };

        await expectAnswer(await put(writeToken(), { profile: { phone: '+41 79 765 43 21', aircraft: [] } }),
          { applied: false, reason: 'incomplete' });
        expect(writes).toEqual([]);
      });

      it('answers 403 insufficient-scope to a token without profile:write', async () => {
        data = { 'profiles/pilot-uid': LINKED };

        await expectError(await put(loginToken({ scope: 'movements:write movements:read profile:read' })), 403, {
          code: 'permission-denied',
          message: 'The token does not allow profile:write',
          details: { reason: 'insufficient-scope' },
        });
        expect(auth.getUserByEmail).not.toHaveBeenCalled();
        expect(writes).toEqual([]);
      });

      it.each(['pilot-uid', 'guest', 'kiosk'])('answers 403 central-login-required to the Firebase user %s', async uid => {
        data = { [`profiles/${uid}`]: LINKED };

        await expectError(await put(`token-${uid}`), 403, {
          code: 'permission-denied',
          message: 'Only for the pilot app',
          details: { reason: 'central-login-required' },
        });
        expect(writes).toEqual([]);
      });

      it('answers 401 without a valid token and where centralLogin is not configured', async () => {
        data = { 'profiles/pilot-uid': LINKED };

        await expectError(await put(null), 401, { code: 'unauthenticated', message: 'Authentication required' });
        expect((await put(loginToken({ scope: 'profile:write' }, 'flightbox-lszt-prod'))).status).toBe(401);
        expect((await put(writeToken(), undefined, { target: syncWithoutLogin })).status).toBe(401);
        expect(writes).toEqual([]);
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
        expect(writes).toEqual([]);
      });

      it('answers 400 to a body that is no JSON', async () => {
        const response = await put(writeToken(), 'profile=Anna', { type: 'application/x-www-form-urlencoded' });

        expect(response.status).toBe(400);
        expect(writes).toEqual([]);
      });

      it('answers 500 when the write fails, and logs it', async () => {
        const app = express();
        registerPilotAppRoutes(app, SYNC_CONFIG, {
          auth: () => auth,
          db: fakeDb,
          profileStore: {
            appUserUidOf: async () => 'pilot-uid',
            takeOverExisting: async () => { throw new Error('database down'); },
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

      // Only where the instance keeps the pilot's profile the same as the
      // pilot app's (centralSignIn.profileUrl, which GET /app/config
      // answers as centralLogin.profileSync). Elsewhere the web app edits
      // the profile here: a PUT would link it, and every later one would
      // overwrite what the pilot changed here. The route does not exist
      // there, so the API answers as to any route it does not have
      // (Express's 404, no error envelope), whoever calls.
      describe.each([
        ['centralLogin and no centralSignIn', () => server],
        ['a central sign-in without profileUrl', () => signInServer],
      ])('on an instance with %s', (_, instance) => {
        const CALLERS = [
          ['the pilot app (profile:write)', () => writeToken()],
          ['a token of the login without profile:write', () => loginToken()],
          ['a user of the web app', () => 'token-pilot-uid'],
          ['no token', () => null],
        ];

        it.each(APP_PROFILE_PATHS)('answers PUT %s 404 to any caller, reaching neither the use case nor the store',
          async path => {
            data = { 'profiles/pilot-uid': ANNA, 'profiles/other-uid': LINKED };

            for (const [caller, tokenOf] of CALLERS) {
              const response = await put(tokenOf(), undefined, { target: instance(), path });

              expect([caller, response.status]).toEqual([caller, 404]);
            }
            expect(reads).toEqual([]);
            expect(writes).toEqual([]);
            expect(auth.getUserByEmail).not.toHaveBeenCalled();
            expect(logger.info.mock.calls.map(([message]) => message)).not.toContain('Profile from the pilot app');
          });
      });

      // The two places that tell whether the instance keeps the profile
      // the same as the pilot app cannot disagree (one rule,
      // domain/appConfig.js profileSyncOf): with centralLogin set, the PUT
      // exists exactly where GET /app/config answers
      // centralLogin.profileSync true (without centralLogin it exists all
      // the same and refuses every caller, appConfig.spec.js).
      it.each([
        ['no centralSignIn', {}],
        ['a centralSignIn that is no object', { centralSignIn: PROFILE_URL }],
        ['a centralSignIn without profileUrl', { centralSignIn: CENTRAL_SIGN_IN }],
        ['profileUrl null', { centralSignIn: { ...CENTRAL_SIGN_IN, profileUrl: null } }],
        ['profileUrl empty', { centralSignIn: { ...CENTRAL_SIGN_IN, profileUrl: '' } }],
        ['profileUrl a number', { centralSignIn: { ...CENTRAL_SIGN_IN, profileUrl: 42 } }],
        ['profileUrl an object', { centralSignIn: { ...CENTRAL_SIGN_IN, profileUrl: { href: PROFILE_URL } } }],
        ['profileUrl a string', { centralSignIn: { ...CENTRAL_SIGN_IN, profileUrl: PROFILE_URL } }],
      ])('exists exactly where GET /app/config answers centralLogin.profileSync true: %s', async (_, changes) => {
        const config = { ...CONFIG, ...changes };
        const target = await register(config, withLoginTokens(config));
        try {
          data = { 'profiles/pilot-uid': LINKED };
          const { centralLogin } = await (await target.request('/api/app/config')).json();
          const statuses = [];
          for (const path of APP_PROFILE_PATHS) {
            statuses.push((await put(writeToken(), undefined, { target, path })).status);
          }

          expect(statuses).toEqual(centralLogin.profileSync ? [200, 200] : [404, 404]);
        } finally {
          await target.close();
        }
      });

      // End to end in both auth modes, with the profile store the
      // composition makes (createRtdbProfileStore with the app users of
      // the mode) over an in-memory database: what it holds afterwards
      // shows what was written and what stayed.
      describe('by auth mode', () => {
        const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
        // Firebase mode: the app's Firebase users by e-mail; the web app's
        // ID tokens are "token-<uid>". Session mode never asks Firebase.
        const FIREBASE_USERS = Object.freeze({
          'pilot@example.com': { uid: 'pilot-uid' },
          'other@example.com': { uid: 'other-uid' },
          'unverified@example.com': { uid: 'unverified-uid', emailVerified: false },
          'disabled@example.com': { uid: 'disabled-uid', disabled: true },
          'guest@example.com': { uid: 'guest' },
          'kiosk@example.com': { uid: 'kiosk' },
        });
        let modeServer = null;

        afterEach(async () => {
          if (modeServer) {
            await modeServer.close();
            modeServer = null;
          }
        });

        const firebaseUsers = () => ({
          getUserByEmail: jest.fn(async email => {
            if (!FIREBASE_USERS[email]) {
              throw Object.assign(new Error('no user'), { code: 'auth/user-not-found' });
            }
            return { email, emailVerified: true, disabled: false, ...FIREBASE_USERS[email] };
          }),
          verifyIdToken: jest.fn(async token => {
            if (!token.startsWith('token-')) {
              throw Object.assign(new Error('bad token'), { code: 'auth/argument-error' });
            }
            const uid = token.slice('token-'.length);
            const email = Object.keys(FIREBASE_USERS).find(address => FIREBASE_USERS[address].uid === uid);
            return { uid, email, email_verified: true };
          }),
        });

        // The routes as the composition registers them in `authMode`
        // ('firebase' or 'session', i.e. firebaseAuth: false) for the
        // instance of `config` (by default one that keeps the profile the
        // same as the pilot app), over a database holding `profiles`
        // (/profiles/<key>).
        async function start(authMode, profiles, config = SYNC_CONFIG) {
          const db = createMemoryRtdb({ profiles });
          const poisoned = poisonedAuth();
          const firebase = firebaseUsers();
          const sessions = createMemorySessionStore({ accessTokens: SHARED_ACCESS_TOKENS });
          const app = express();
          registerPilotAppRoutes(app, authMode === 'session' ? { ...config, firebaseAuth: false } : config, {
            auth: authMode === 'session' ? poisoned.auth : () => firebase,
            db: () => db,
            authMode,
            sessions,
            loginTokens: createLoginTokenVerifier(CONFIG.centralLogin, {
              fetchImpl: async () => ({ ok: true, status: 200, json: async () => jwks }),
            }),
          });
          const target = await listen(app);
          modeServer = target;
          return {
            db,
            poisoned,
            firebase,
            sessions,
            target,
            send: (token, body) => put(token, body, { target }),
            everything: () => db.read(''),
          };
        }

        describe.each([
          ['Firebase mode, for the app user with the token\'s verified e-mail', {
            authMode: 'firebase',
            keys: { pilot: 'pilot-uid', other: 'other-uid' },
            expectAppUserOf: (context, email) => expect(context.firebase.getUserByEmail).toHaveBeenCalledWith(email),
          }],
          ['session mode, for the e-mail key of the token\'s address', {
            authMode: 'session',
            keys: { pilot: PERSONAL_KEY, other: 'other@example%2Ecom' },
            expectAppUserOf: context => expect(context.poisoned.touched).toEqual([]),
          }],
        ])('in %s', (_mode, { authMode, keys, expectAppUserOf }) => {
          it.each([
            ['not linked yet', ANNA],
            ['linked before', LINKED],
          ])('takes the app\'s profile over into a profile %s, which links it, keeping its other fields', async (_, profile) => {
            const context = await start(authMode, { [keys.pilot]: profile, [keys.other]: { firstname: 'Otto' } });
            const before = Date.now();

            await expectAnswer(await context.send(writeToken()), { applied: true });

            const stored = context.db.read(`profiles/${keys.pilot}`);
            expect(stored).toStrictEqual({
              memberNr: '4711',
              language: 'de',
              privacyPolicyAcceptedAt: '2026-03-01T10:00:00.000Z',
              firstname: 'Anna',
              lastname: 'Neu',
              phone: '+41 79 765 43 21',
              aircrafts: [{ immatriculation: 'HBXYZ', aircraftCategory: 'Motorsegler', mtow: 850 }],
              email: 'pilot@example.com',
              centralProfileSyncedAt: expect.stringMatching(ISO_TIME),
            });
            expect(Date.parse(stored.centralProfileSyncedAt)).toBeGreaterThanOrEqual(before);
            expect(Date.parse(stored.centralProfileSyncedAt)).toBeLessThanOrEqual(Date.now());
            expect(context.db.read(`profiles/${keys.other}`)).toStrictEqual({ firstname: 'Otto' });
            expectAppUserOf(context, 'pilot@example.com');
          });

          // A pilot who signed in here and chose a language has a profile
          it('takes the app\'s profile over into a profile with nothing but the language chosen here', async () => {
            const context = await start(authMode, { [keys.pilot]: { language: 'en' } });

            await expectAnswer(await context.send(writeToken()), { applied: true });

            expect(context.db.read(`profiles/${keys.pilot}`)).toStrictEqual({
              language: 'en',
              firstname: 'Anna',
              lastname: 'Neu',
              phone: '+41 79 765 43 21',
              aircrafts: [{ immatriculation: 'HBXYZ', aircraftCategory: 'Motorsegler', mtow: 850 }],
              email: 'pilot@example.com',
              centralProfileSyncedAt: expect.stringMatching(ISO_TIME),
            });
          });

          it('replaces phone and aircraft of a profile not linked yet, also with none, as the sign-in does', async () => {
            const context = await start(authMode, {
              [keys.pilot]: {
                firstname: 'Anna',
                lastname: 'Muster',
                phone: '+41 79 123 45 67',
                language: 'en',
                immatriculation: 'HBKOF',
                aircraftType: 'C172',
                mtow: 1043,
                aircraftCategory: 'Flugzeug',
              },
            });

            await expectAnswer(await context.send(writeToken(), { profile: { givenName: 'Anna', familyName: 'Muster' } }),
              { applied: true });

            expect(context.db.read(`profiles/${keys.pilot}`)).toStrictEqual({
              firstname: 'Anna',
              lastname: 'Muster',
              language: 'en',
              email: 'pilot@example.com',
              centralProfileSyncedAt: expect.stringMatching(ISO_TIME),
            });
          });

          it('writes nothing for an address without a profile here: none comes into being', async () => {
            const context = await start(authMode, { [keys.pilot]: ANNA });
            const before = context.everything();

            await expectAnswer(await context.send(writeToken({ email: 'other@example.com' })),
              { applied: false, reason: 'no-profile' });

            expect(context.db.read(`profiles/${keys.other}`)).toBeNull();
            expect(context.everything()).toStrictEqual(before);
            expectAppUserOf(context, 'other@example.com');
          });

          it('writes nothing where the stored value is no profile', async () => {
            const context = await start(authMode, { [keys.pilot]: 'Anna Muster' });
            const before = context.everything();

            await expectAnswer(await context.send(writeToken()), { applied: false, reason: 'no-profile' });

            expect(context.everything()).toStrictEqual(before);
          });

          it('keeps a profile not linked yet when the app\'s has no first and last name', async () => {
            const context = await start(authMode, { [keys.pilot]: ANNA });
            const before = context.everything();

            await expectAnswer(await context.send(writeToken(), { profile: { phone: '+41 79 765 43 21', aircraft: [] } }),
              { applied: false, reason: 'incomplete' });

            expect(context.everything()).toStrictEqual(before);
          });

          it('answers 403 insufficient-scope to a token without profile:write, writing nothing', async () => {
            const context = await start(authMode, { [keys.pilot]: ANNA });
            const before = context.everything();

            await expectError(await context.send(loginToken({ scope: 'movements:write movements:read profile:read' })), 403, {
              code: 'permission-denied',
              message: 'The token does not allow profile:write',
              details: { reason: 'insufficient-scope' },
            });

            expect(context.everything()).toStrictEqual(before);
            expect(context.firebase.getUserByEmail).not.toHaveBeenCalled();
            expect(context.poisoned.touched).toEqual([]);
          });

          it('logs neither the address of the token nor its key', async () => {
            const context = await start(authMode, { [keys.pilot]: ANNA });

            await context.send(writeToken());
            await context.send(writeToken({ email: 'other@example.com' }));
            await context.send(writeToken(), { profile: { givenName: 'Anna' } });

            const logged = loggedTexts(logger.info, logger.warn, logger.error);
            expect(logged).not.toEqual([]);
            expect(logged.filter(text => ['pilot@example', 'other@example'].some(part => text.includes(part)))).toEqual([]);
          });

          // Where the web app edits the profile here (no
          // centralSignIn.profileUrl), the route does not exist in either
          // mode: 404, as to any route the API does not have.
          describe.each([
            ['centralLogin and no centralSignIn', CONFIG],
            ['a central sign-in without profileUrl', SIGN_IN_CONFIG],
          ])('on an instance with %s', (_instance, config) => {
            it.each(APP_PROFILE_PATHS)('answers PUT %s 404, changing nothing, reaching neither the use case nor the store',
              async path => {
                const context = await start(authMode, { [keys.pilot]: ANNA, [keys.other]: LINKED }, config);
                const before = context.everything();

                for (const [caller, token] of [
                  ['the pilot (not linked)', writeToken()],
                  ['another pilot (linked)', writeToken({ email: 'other@example.com' })],
                  ['no token', null],
                ]) {
                  const response = await put(token, undefined, { target: context.target, path });

                  expect([caller, response.status]).toEqual([caller, 404]);
                }

                expect(context.everything()).toStrictEqual(before);
                expect(context.db.paths().filter(used => used.startsWith('profiles'))).toEqual([]);
                expect(context.firebase.getUserByEmail).not.toHaveBeenCalled();
                expect(context.poisoned.touched).toEqual([]);
                expect(logger.info.mock.calls.map(([message]) => message)).not.toContain('Profile from the pilot app');
              });

            it('answers GET /app/profile there as before (profile:read), on both paths', async () => {
              const context = await start(authMode, { [keys.pilot]: ANNA, [keys.other]: { firstname: 'Otto' } }, config);
              const before = context.everything();

              for (const path of APP_PROFILE_PATHS) {
                const response = await context.target.request(path, { headers: { Authorization: `Bearer ${loginToken()}` } });

                expect(response.status).toBe(200);
                expect(response.headers.get('cache-control')).toBe('no-store');
                expect(await response.json()).toStrictEqual({ profile: ANNA_VIEW });
              }
              expectAppUserOf(context, 'pilot@example.com');
              expect(context.everything()).toStrictEqual(before);
            });
          });
        });

        describe('in Firebase mode', () => {
          it.each([
            ['no app user', 'stranger@example.com'],
            ['an app user whose address is not verified', 'unverified@example.com'],
            ['a disabled app user', 'disabled@example.com'],
            ['the shared guest user', 'guest@example.com'],
            ['the shared kiosk user', 'kiosk@example.com'],
          ])('answers no-user for the address of %s, writing nothing', async (_, email) => {
            const context = await start('firebase', { 'unverified-uid': ANNA, 'disabled-uid': ANNA, guest: ANNA, kiosk: ANNA });
            const before = context.everything();

            await expectAnswer(await context.send(writeToken({ email })), { applied: false, reason: 'no-user' });

            expect(context.firebase.getUserByEmail).toHaveBeenCalledWith(email);
            expect(context.everything()).toStrictEqual(before);
          });

          it.each(['pilot-uid', 'guest', 'kiosk'])('answers 403 central-login-required to the ID token of %s, writing nothing',
            async uid => {
              const context = await start('firebase', { 'pilot-uid': ANNA, guest: ANNA, kiosk: ANNA });
              const before = context.everything();

              await expectError(await context.send(`token-${uid}`), 403, {
                code: 'permission-denied',
                message: 'Only for the pilot app',
                details: { reason: 'central-login-required' },
              });

              expect(context.everything()).toStrictEqual(before);
            });
        });

        describe('in session mode', () => {
          // Every valid address has an e-mail key, also of a pilot who
          // never used this instance.
          it('creates no profile for any address without one, never asking Firebase', async () => {
            const context = await start('session', { [PERSONAL_KEY]: ANNA });
            const before = context.everything();

            for (const [email, key] of [
              ['other@example.com', 'other@example%2Ecom'],
              ['stranger@example.com', 'stranger@example%2Ecom'],
              ['Neu.Pilot+fb@Example.CH', 'neu%2Epilot+fb@example%2Ech'],
            ]) {
              await expectAnswer(await context.send(writeToken({ email })), { applied: false, reason: 'no-profile' });
              expect(context.db.read(`profiles/${key}`)).toBeNull();
            }

            expect(context.everything()).toStrictEqual(before);
            expect(context.poisoned.touched).toEqual([]);
          });

          it.each([
            ['a personal session', personalRequest()],
            ['the guest session', GUEST_REQUEST],
            ['the kiosk session', KIOSK_REQUEST],
          ])('answers 403 central-login-required to %s of this instance, writing nothing', async (_, request) => {
            const context = await start('session', { [PERSONAL_KEY]: ANNA, guest: ANNA, kiosk: ANNA });
            const { token } = await issueTestSession({ store: context.sessions, now: Date.now, request });
            const before = context.everything();

            await expectError(await context.send(token), 403, {
              code: 'permission-denied',
              message: 'Only for the pilot app',
              details: { reason: 'central-login-required' },
            });

            expect(context.everything()).toStrictEqual(before);
            expect(context.poisoned.touched).toEqual([]);
          });

          it('answers 401 to a Firebase ID token, writing nothing and never asking Firebase', async () => {
            const context = await start('session', { [PERSONAL_KEY]: ANNA });
            const before = context.everything();

            await expectError(await context.send(FIREBASE_ID_TOKEN), 401, {
              code: 'unauthenticated',
              message: 'Invalid or expired token',
            });

            expect(context.everything()).toStrictEqual(before);
            expect(context.poisoned.touched).toEqual([]);
          });
        });
      });
    });
  });
});
