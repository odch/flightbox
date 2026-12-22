/** @jest-environment node */
'use strict';

jest.mock('firebase-functions/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const http = require('node:http');
const express = require('express');
const logger = require('firebase-functions/logger');
const { registerAccountRoutes } = require('./accountRoutes');
const { registerCentralSignInRoutes } = require('../../centralSignIn');
const { listen } = require('../../api/http/testing/listen');
const { createMemoryRtdb } = require('../../testing/memoryRtdb');

const NOW = Date.UTC(2026, 11, 16, 9, 30);
const NOW_ISO = '2026-12-16T09:30:00.000Z';

const DEFAULT_SESSION = Object.freeze({
  admin: false,
  readAccess: false,
  links: true,
  hintsDismissable: true,
  movementDetectionVisible: false,
});

// What the ID tokens carry: `token-<uid>` is a valid token of that uid.
const TOKEN_CLAIMS = {
  'admin-uid': { email: 'admin@example.com', email_verified: true },
  'root-uid': { email: 'root@example.com', email_verified: true },
  'alice-uid': { email: 'alice@example.com', email_verified: true },
  'bob-uid': { email: 'bob@example.com', email_verified: true },
  'operator-uid': { email: 'operator@example.com', email_verified: true },
  'unverified-uid': { email: 'operator@example.com', email_verified: false },
  // the guest user can carry an address (ppr/publicRoutes.js)
  guest: { email: 'listed@example.com', email_verified: true },
  kiosk: { email: 'listed@example.com', email_verified: true },
  // the UI flag in its login record, no admin rights under /admins
  'ui-admin-uid': { email: 'ui-admin@example.com', email_verified: true },
  // a static login of a shared-access project (no address)
  'foo-uid': {},
  // a uid that is no database key
  'odd.uid': { email: 'odd@example.com', email_verified: true },
  // an address neither the sign-in here nor the check of a PATCH takes,
  // e.g. of an account added in the console
  'juerg-uid': { email: 'jürg@example.com', email_verified: true },
};

// Firebase rejects everything else, also access tokens of the central login
const authClient = {
  verifyIdToken: jest.fn(async token => {
    if (!token.startsWith('token-')) {
      throw Object.assign(new Error('Decoding Firebase ID token failed.'), { code: 'auth/argument-error' });
    }
    const uid = token.slice('token-'.length);
    return { uid, ...(TOKEN_CLAIMS[uid] || {}) };
  }),
};

// The database of appAuth's admin lookup: /admins/<uid>
const ADMINS = ['admin-uid', 'root-uid'];
const adminDb = {
  ref: jest.fn(path => ({
    once: async () => ({ val: () => (ADMINS.some(uid => path === `/admins/${uid}`) ? true : null) }),
  })),
};

const C172 = { immatriculation: 'HBKOF', aircraftType: 'C172', mtow: 1043, aircraftCategory: 'Flugzeug' };
const DG800 = { immatriculation: 'HBSGW', aircraftType: 'DG-800', mtow: 525, aircraftCategory: 'Motorsegler' };

const ALICE_PROFILE = {
  firstname: 'Alice',
  lastname: 'Example',
  email: 'alice@example.com',
  phone: '079 111 22 33',
  language: 'de',
  centralProfileSyncedAt: '2026-12-13T10:00:00.000Z',
  aircrafts: [C172],
  // never answered
  uid: 'alice-uid',
  notes: 'internal',
};

const ALICE_CREDENTIALS = {
  Y3JlZDE: {
    publicKey: 'cHVia2V5',
    counter: 7,
    transports: ['internal'],
    aaguid: 'aa-guid',
    backupEligible: true,
    backupState: false,
    deviceName: 'Chrome on macOS',
    createdAt: 1765000000000,
    lastUsedAt: 1765100000000,
  },
  Y3JlZDI: { publicKey: 'eA', counter: 0, deviceName: 'iPhone', createdAt: 1765200000000 },
};

const SEED = {
  logins: {
    'admin-uid': { admin: true, links: true },
    'ui-admin-uid': { admin: true },
    'alice-uid': { links: false, movementDetectionVisible: true },
    'operator-uid': { movementDetectionVisible: true },
    guest: { links: false },
    kiosk: { hintsDismissable: false },
  },
  listed: ['operator@example.com', 'listed@example.com', 'alice@example.com'],
  profiles: {
    'alice-uid': ALICE_PROFILE,
    'bob-uid': { firstname: 'Bob', aircrafts: [{ immatriculation: 'HBBOB' }] },
    guest: { firstname: 'Guest' },
    kiosk: { firstname: 'Kiosk' },
  },
  webauthnCredentials: {
    'alice-uid': ALICE_CREDENTIALS,
    guest: { cred2: { publicKey: 'x', deviceName: 'Old', createdAt: 1 } },
  },
};

const copy = value => (value === undefined || value === null ? null : JSON.parse(JSON.stringify(value)));

// In-memory ports with spies. `change` runs the update like the Admin SDK
// without a cache: first with null, then with the stored value.
function memoryStores(seed) {
  const state = copy(seed);
  return {
    state,
    loginStore: { loadLogin: jest.fn(async uid => copy(state.logins[uid])) },
    readAccessList: {
      isListed: jest.fn(async email => state.listed.includes(String(email).trim().toLowerCase())),
    },
    profileStore: {
      load: jest.fn(async uid => copy(state.profiles[uid])),
      change: jest.fn(async (uid, fn) => {
        fn(null);
        const next = fn(copy(state.profiles[uid]));
        if (next === null) {
          delete state.profiles[uid];
        } else {
          state.profiles[uid] = copy(next);
        }
        return copy(state.profiles[uid]);
      }),
    },
    passkeyStore: { loadPasskeys: jest.fn(async uid => copy(state.webauthnCredentials[uid])) },
  };
}

const allStoreSpies = stores => [
  stores.loginStore.loadLogin,
  stores.readAccessList.isListed,
  stores.profileStore.load,
  stores.profileStore.change,
  stores.passkeyStore.loadPasskeys,
];

// Every call of the logger, as one text
const allLogs = () => JSON.stringify([logger.info.mock.calls, logger.warn.mock.calls, logger.error.mock.calls]);

// An access token of the central login: a JWT of its issuer (unsigned here;
// only its shape matters, isLoginToken of loginTokens.js would take it)
function loginShapedToken() {
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  return [
    part({ alg: 'RS256', typ: 'at+jwt', kid: 'k1' }),
    part({ iss: 'https://login.example.com', sub: 'acc-1', aud: 'flightbox-test', email: 'alice@example.com' }),
    'c2lnbmF0dXJl',
  ].join('.');
}

const SHARED_SESSION_ERROR = {
  error: {
    code: 'permission-denied',
    message: 'Not available to shared sessions',
    details: { reason: 'shared-session' },
  },
};

const INVALID_BODY_ERROR = {
  error: {
    code: 'invalid-argument',
    message: 'The body must be a JSON object',
    details: { reason: 'invalid-body' },
  },
};

// A JSON body {<field>: "xx…"} of exactly `bytes` bytes
function bodyOfBytes(field, bytes) {
  const text = JSON.stringify({ [field]: 'x'.repeat(bytes - JSON.stringify({ [field]: '' }).length) });
  if (Buffer.byteLength(text) !== bytes) {
    throw new Error(`body of ${Buffer.byteLength(text)} bytes`);
  }
  return text;
}

const validationFailed = validationErrors => ({
  error: {
    code: 'invalid-argument',
    message: 'Validation failed',
    details: { reason: 'validation-failed', validationErrors },
  },
});

// Every route with a request it answers 200 for alice
const ROUTES = [
  ['GET', 'users/me/session', undefined],
  ['GET', 'users/me/profile', undefined],
  ['PATCH', 'users/me/profile', { phone: '079 999 88 77' }],
  ['POST', 'users/me/profile/privacy-policy-acceptance', undefined],
  ['POST', 'users/me/profile/aircrafts', { immatriculation: 'HBSGW' }],
  ['PUT', 'users/me/profile/aircrafts/HBKOF', { immatriculation: 'HBKOF', aircraftType: 'C172S' }],
  ['DELETE', 'users/me/profile/aircrafts/HBKOF', undefined],
  ['GET', 'users/me/passkeys', undefined],
];
const PROFILE_AND_PASSKEY_ROUTES = ROUTES.filter(([, path]) => path !== 'users/me/session');
const PROFILE_ROUTES = ROUTES.filter(([, path]) => path.startsWith('users/me/profile'));

// An instance with the central login that takes the pilot app's profile
// over (POST /auth/central/profile), and what makes it take none over
const CENTRAL_SIGN_IN = Object.freeze({
  issuer: 'https://app.example.ch',
  jwksUri: 'https://app.example.ch/oidc/jwks',
  clientId: 'flightbox-web-lsxy-test',
  redirectUri: 'https://lsxy-test.web.app/central-sign-in',
  profileUrl: 'https://app.example.ch/flightbox/profile',
});
const CENTRAL_LOGIN = Object.freeze({
  issuer: 'https://app.example.ch',
  jwksUri: 'https://app.example.ch/oidc/jwks',
  audience: 'flightbox-lsxy-test',
});
const TAKES_PROFILE = Object.freeze({
  loginForm: 'email', centralSignIn: CENTRAL_SIGN_IN, centralLogin: CENTRAL_LOGIN,
});
const TAKES_NO_PROFILE = [
  ['no central sign-in', { centralSignIn: undefined }],
  ['a central sign-in without the pilot app\'s profile', { centralSignIn: { ...CENTRAL_SIGN_IN, profileUrl: undefined } }],
  ['an incomplete central sign-in', { centralSignIn: { ...CENTRAL_SIGN_IN, clientId: '' } }],
  ['no central login', { centralLogin: undefined }],
  ['an invalid central login', { centralLogin: { ...CENTRAL_LOGIN, audience: 'X' } }],
];

describe('functions', () => {
  describe('account/http/accountRoutes', () => {
    let emailServer;
    let sharedServer;
    let stores;
    let now;

    // The ports delegate to the stores of the running test
    const deps = () => ({
      auth: () => authClient,
      db: () => adminDb,
      loginStore: { loadLogin: (...args) => stores.loginStore.loadLogin(...args) },
      readAccessList: { isListed: (...args) => stores.readAccessList.isListed(...args) },
      profileStore: {
        load: (...args) => stores.profileStore.load(...args),
        change: (...args) => stores.profileStore.change(...args),
      },
      passkeyStore: { loadPasskeys: (...args) => stores.passkeyStore.loadPasskeys(...args) },
      now: () => now(),
    });

    beforeAll(async () => {
      const emailApp = express();
      registerAccountRoutes(emailApp, { loginForm: 'email' }, deps());
      emailServer = await listen(emailApp);

      const sharedApp = express();
      registerAccountRoutes(sharedApp, { loginForm: 'usernamePassword' }, deps());
      sharedServer = await listen(sharedApp);
    });

    afterAll(async () => {
      await emailServer.close();
      await sharedServer.close();
    });

    beforeEach(() => {
      jest.clearAllMocks();
      stores = memoryStores(SEED);
      now = jest.fn(() => NOW);
    });

    // `contentType: null` sends no Content-Type of our own
    const request = (
      method,
      path,
      { uid = 'alice-uid', token, body, contentType = 'application/json', prefix = '/api/', server = emailServer } = {},
    ) => {
      const headers = {};
      const bearer = token !== undefined ? token : uid ? `token-${uid}` : null;
      if (bearer) {
        headers.Authorization = `Bearer ${bearer}`;
      }
      if (body !== undefined && contentType) {
        headers['Content-Type'] = contentType;
      }
      return server.request(`${prefix}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
      });
    };

    // node:http sends the path as written; fetch and new URL would turn
    // %2E%2E into a dot segment first
    const rawRequest = (method, path, { uid = 'bob-uid', body } = {}) =>
      new Promise((resolve, reject) => {
        const { hostname, port } = new URL(emailServer.baseUrl);
        const headers = { Authorization: `Bearer token-${uid}` };
        const payload = body !== undefined ? JSON.stringify(body) : undefined;
        if (payload !== undefined) {
          headers['Content-Type'] = 'application/json';
          headers['Content-Length'] = Buffer.byteLength(payload);
        }
        const req = http.request({ host: hostname, port, path, method, headers }, res => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', chunk => {
            text += chunk;
          });
          res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
        });
        req.on('error', reject);
        if (payload !== undefined) {
          req.write(payload);
        }
        req.end();
      });

    describe('every route', () => {
      it.each(ROUTES.flatMap(route => ['/', '/api/'].map(prefix => [prefix, ...route])))(
        'answers on %s: %s %s without caching',
        async (prefix, method, path, body) => {
          const response = await request(method, path, { prefix, body });

          expect(response.status).toBe(200);
          expect(response.headers.get('cache-control')).toBe('no-store');
          expect(response.headers.get('content-type')).toMatch(/^application\/json/);
        },
      );

      it.each(ROUTES)('answers %s %s without a token with 401', async (method, path, body) => {
        const response = await request(method, path, { uid: null, body });

        expect(response.status).toBe(401);
        expect(response.headers.get('www-authenticate')).toBe('Bearer');
        expect((await response.json()).error.code).toBe('unauthenticated');
        allStoreSpies(stores).forEach(spy => expect(spy).not.toHaveBeenCalled());
      });

      it.each(ROUTES)('answers %s %s with a token of the central login with 401', async (method, path, body) => {
        const token = loginShapedToken();

        const response = await request(method, path, { token, body });

        expect(response.status).toBe(401);
        expect(response.headers.get('www-authenticate')).toBe('Bearer');
        expect((await response.json()).error.code).toBe('unauthenticated');
        expect(authClient.verifyIdToken).toHaveBeenCalledWith(token, true);
        allStoreSpies(stores).forEach(spy => expect(spy).not.toHaveBeenCalled());
        expect(allLogs()).not.toContain(token);
        expect(allLogs()).not.toContain('alice@example.com');
      });

      it.each(ROUTES)('answers %s %s with an invalid token with 401', async (method, path, body) => {
        const response = await request(method, path, { token: 'forged', body });

        expect(response.status).toBe(401);
        expect(response.headers.get('www-authenticate')).toBe('Bearer');
      });
    });

    describe('GET /users/me/session', () => {
      const sessionOf = async (uid, server = emailServer, query = '') => {
        const response = await request('GET', `users/me/session${query}`, { uid, server });
        expect(response.status).toBe(200);
        return response.json();
      };

      it('answers the flags of an admin', async () => {
        expect(await sessionOf('admin-uid')).toEqual({ session: { ...DEFAULT_SESSION, admin: true } });
        expect(stores.loginStore.loadLogin).toHaveBeenCalledWith('admin-uid');
      });

      it('answers the flags of a pilot from its login record', async () => {
        expect(await sessionOf('alice-uid', sharedServer)).toEqual({
          session: { ...DEFAULT_SESSION, links: false, movementDetectionVisible: true },
        });
      });

      it('takes the UI admin flag from the login record, not from /admins', async () => {
        expect(await sessionOf('root-uid')).toEqual({ session: DEFAULT_SESSION });
      });

      // The flag alone counts, also without the admin rights of
      // /admins/<uid> (no AND with actor.isAdmin)
      it('answers the UI admin flag of a login record without admin rights', async () => {
        expect(await sessionOf('ui-admin-uid')).toEqual({ session: { ...DEFAULT_SESSION, admin: true } });
        expect(adminDb.ref).toHaveBeenCalledWith('/admins/ui-admin-uid');
      });

      it('answers a login without record with the defaults', async () => {
        expect(await sessionOf('bob-uid')).toEqual({ session: DEFAULT_SESSION });
        expect(stores.readAccessList.isListed).toHaveBeenCalledTimes(1);
        expect(stores.readAccessList.isListed).toHaveBeenCalledWith('bob@example.com');
      });

      it('gives read access to a verified, listed login on a project with e-mail logins', async () => {
        expect(await sessionOf('operator-uid')).toEqual({
          session: { ...DEFAULT_SESSION, readAccess: true, movementDetectionVisible: true },
        });
        expect(stores.readAccessList.isListed).toHaveBeenCalledTimes(1);
        expect(stores.readAccessList.isListed).toHaveBeenCalledWith('operator@example.com');
      });

      it('gives no read access on a project with shared access', async () => {
        expect(await sessionOf('operator-uid', sharedServer)).toEqual({
          session: { ...DEFAULT_SESSION, movementDetectionVisible: true },
        });
        expect(stores.readAccessList.isListed).not.toHaveBeenCalled();
      });

      it('gives no read access to a listed address that is not verified', async () => {
        expect(await sessionOf('unverified-uid')).toEqual({ session: DEFAULT_SESSION });
        expect(stores.readAccessList.isListed).not.toHaveBeenCalled();
      });

      it('answers the flags of the guest session, never with read access', async () => {
        expect(await sessionOf('guest')).toEqual({ session: { ...DEFAULT_SESSION, links: false } });
        expect(stores.loginStore.loadLogin).toHaveBeenCalledWith('guest');
        expect(stores.readAccessList.isListed).not.toHaveBeenCalled();
      });

      // The kiosk token carries a listed, verified address too: the
      // strongest case for it
      it('answers the flags of the kiosk session, never with read access', async () => {
        expect(await sessionOf('kiosk')).toEqual({ session: { ...DEFAULT_SESSION, hintsDismissable: false } });
        expect(stores.loginStore.loadLogin).toHaveBeenCalledWith('kiosk');
        expect(stores.readAccessList.isListed).not.toHaveBeenCalled();
      });

      it('answers a static login without an address with the defaults', async () => {
        expect(await sessionOf('foo-uid', sharedServer)).toEqual({ session: DEFAULT_SESSION });
        expect(stores.readAccessList.isListed).not.toHaveBeenCalled();
      });

      it('reads no login record for a uid that is no database key', async () => {
        expect(await sessionOf('odd.uid')).toEqual({ session: DEFAULT_SESSION });
        expect(stores.loginStore.loadLogin).not.toHaveBeenCalled();
      });

      it('logs nothing on success', async () => {
        await sessionOf('operator-uid');

        expect(logger.info).not.toHaveBeenCalled();
      });

      it('answers a failure of the login store as an internal error', async () => {
        stores.loginStore.loadLogin.mockRejectedValueOnce(new Error('database down at /logins/admin-uid'));

        const response = await request('GET', 'users/me/session', { uid: 'admin-uid' });

        expect(response.status).toBe(500);
        const text = await response.text();
        expect(JSON.parse(text)).toEqual({ error: { code: 'internal', message: 'Internal error' } });
        expect(text).not.toContain('database down');
        expect(logger.error).toHaveBeenCalledWith('API request failed', expect.any(Object));
      });

      it('answers a failure of the list as an internal error', async () => {
        stores.readAccessList.isListed.mockRejectedValueOnce(new Error('database down'));

        const response = await request('GET', 'users/me/session', { uid: 'operator-uid' });

        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({ error: { code: 'internal', message: 'Internal error' } });
      });

      // Whether the web app asks for the pilot app's profile when it opens
      // (src/modules/auth/sagas.ts): where the instance takes it over
      // (POST /auth/central/profile), for a pilot whose profile is empty.
      // What a pilot saved here is not replaced without a word.
      describe('centralProfileWanted', () => {
        const SYNCED_AT = '2026-12-13T10:00:00.000Z';
        let server;
        let db;

        // The routes of `config` over a database with `data`
        const start = async (data, config = TAKES_PROFILE) => {
          db = createMemoryRtdb(data);
          const app = express();
          const options = { auth: () => authClient, db: () => db };
          registerAccountRoutes(app, config, options);
          registerCentralSignInRoutes(app, config, options);
          server = await listen(app);
        };

        afterEach(async () => {
          await server.close();
          expect(allLogs()).not.toMatch(/example\.com|Bob/);
        });

        // The takeover leaves these fields (centralSignIn/adapters/rtdbProfiles.js)
        const KEPT = Object.freeze({
          memberNr: '42', email: 'bob@example.com', language: 'en', privacyPolicyAcceptedAt: '2026-03-01T10:00:00.000Z',
        });

        it.each([
          ['no profile', null],
          ['nothing but the language', { language: 'en' }],
          ['nothing but the member number', { memberNr: '42' }],
          ['nothing but the address', { email: 'bob@example.com' }],
          ['nothing but the consent to the privacy policy', { privacyPolicyAcceptedAt: '2026-03-01T10:00:00.000Z' }],
          ['all that does not count', KEPT],
          ['blank texts', { ...KEPT, firstname: ' ', lastname: '', phone: '  ' }],
          ['texts that are none', { ...KEPT, firstname: 1, lastname: true, phone: 791234567 }],
          ['aircraft without a registration', { ...KEPT, aircrafts: [null, { aircraftType: 'C172' }, { immatriculation: '' }] }],
          ['a list with gaps without a registration', { ...KEPT, aircrafts: { 1: { aircraftType: 'C172' }, 4: { mtow: 1043 } } }],
          ['the single-aircraft fields without a registration', { ...KEPT, aircraftType: 'C172', mtow: 1043 }],
        ])('is true for a pilot with %s', async (label, profile) => {
          await start({ profiles: { 'bob-uid': profile, 'alice-uid': ALICE_PROFILE } });

          expect(await sessionOf('bob-uid', server)).toEqual({ session: { ...DEFAULT_SESSION, centralProfileWanted: true } });
        });

        it.each([
          ['first and last name', { firstname: 'Bob', lastname: 'Example' }],
          ['a first name alone', { firstname: 'Bob' }],
          ['a last name alone', { lastname: 'Example' }],
          ['a phone alone', { phone: '+41 79 000 00 00' }],
          ['an aircraft alone', { aircrafts: [{ immatriculation: 'HBABC' }] }],
          ['an aircraft after an empty entry', { aircrafts: [null, { aircraftType: 'C172' }, { immatriculation: 'HBABC' }] }],
          ['an aircraft in a list with gaps', { aircrafts: { 1: { aircraftType: 'C172' }, 4: { immatriculation: 'HBABC' } } }],
          ['an aircraft of the single-aircraft shape', { immatriculation: 'HBABC', aircraftType: 'C172', mtow: 1043 }],
          ['the pilot app\'s profile', { firstname: 'Bob', lastname: 'Example', centralProfileSyncedAt: SYNCED_AT }],
          ['the pilot app\'s profile without a name', { language: 'de', centralProfileSyncedAt: SYNCED_AT }],
        ])('is false for a pilot with %s', async (label, profile) => {
          await start({ profiles: { 'bob-uid': profile, 'alice-uid': { language: 'de' } } });

          expect(await sessionOf('bob-uid', server)).toEqual({ session: { ...DEFAULT_SESSION, centralProfileWanted: false } });
        });

        it('leaves the other flags as they are', async () => {
          await start({ logins: { 'bob-uid': { admin: true, links: false, movementDetectionVisible: true } } });

          expect(await sessionOf('bob-uid', server)).toEqual({
            session: { ...DEFAULT_SESSION, admin: true, links: false, movementDetectionVisible: true, centralProfileWanted: true },
          });
        });

        it.each([
          ['whose address is not verified', 'unverified-uid'],
          ['without an address', 'foo-uid'],
        ])('is false for a login %s', async (label, uid) => {
          await start({});

          expect(await sessionOf(uid, server)).toEqual({ session: { ...DEFAULT_SESSION, centralProfileWanted: false } });
        });

        // Both carry a verified address here (TOKEN_CLAIMS)
        it.each(['guest', 'kiosk'])('is false for the %s session, whose profile is not read', async uid => {
          await start({ profiles: { [uid]: { language: 'de' } } });

          expect(await sessionOf(uid, server)).toEqual({ session: { ...DEFAULT_SESSION, centralProfileWanted: false } });
          expect(db.paths().filter(path => path.startsWith('profiles'))).toEqual([]);
        });

        it.each(TAKES_NO_PROFILE)('is not answered where the instance takes no profile over: %s', async (label, config) => {
          await start({}, { ...TAKES_PROFILE, ...config });

          expect(await sessionOf('bob-uid', server)).toEqual({ session: DEFAULT_SESSION });
          const takeOver = await request('POST', 'auth/central/profile', { uid: 'bob-uid', body: {}, server });
          expect(takeOver.status).toBe(404);
        });
      });
    });

    describe('GET /users/me/profile', () => {
      it('answers the whitelisted view of the own profile', async () => {
        const response = await request('GET', 'users/me/profile');

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
          profile: {
            firstname: 'Alice',
            lastname: 'Example',
            email: 'alice@example.com',
            phone: '079 111 22 33',
            language: 'de',
            centralProfileSyncedAt: '2026-12-13T10:00:00.000Z',
            aircrafts: [C172],
          },
        });
        expect(stores.profileStore.load).toHaveBeenCalledTimes(1);
        expect(stores.profileStore.load).toHaveBeenCalledWith('alice-uid');
        expect(logger.info).not.toHaveBeenCalled();
      });

      it('answers no profile as an empty one', async () => {
        const response = await request('GET', 'users/me/profile', { uid: 'operator-uid' });

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ profile: {} });
      });

      it('answers an empty profile, unread, for a uid that is no database key', async () => {
        const response = await request('GET', 'users/me/profile', { uid: 'odd.uid' });

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ profile: {} });
        expect(stores.profileStore.load).not.toHaveBeenCalled();
      });

      it('answers a failure of the store as an internal error', async () => {
        stores.profileStore.load.mockRejectedValueOnce(new Error('database down at /profiles/alice-uid'));

        const response = await request('GET', 'users/me/profile');

        expect(response.status).toBe(500);
        const text = await response.text();
        expect(JSON.parse(text)).toEqual({ error: { code: 'internal', message: 'Internal error' } });
        expect(text).not.toContain('database down');
      });
    });

    describe('PATCH /users/me/profile', () => {
      it('changes the given fields and keeps the others', async () => {
        const response = await request('PATCH', 'users/me/profile', {
          body: { firstname: ' Alicia ', phone: null, memberNr: '4711' },
        });

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
          profile: {
            memberNr: '4711',
            firstname: 'Alicia',
            lastname: 'Example',
            email: 'alice@example.com',
            language: 'de',
            centralProfileSyncedAt: '2026-12-13T10:00:00.000Z',
            aircrafts: [C172],
          },
        });
        const { phone, ...rest } = ALICE_PROFILE;
        expect(phone).toBeDefined();
        expect(stores.state.profiles['alice-uid']).toEqual({ ...rest, firstname: 'Alicia', memberNr: '4711' });
        expect(stores.profileStore.change).toHaveBeenCalledTimes(1);
        expect(stores.profileStore.change).toHaveBeenCalledWith('alice-uid', expect.any(Function));
      });

      it('logs the names of the changed fields, never their values', async () => {
        await request('PATCH', 'users/me/profile', { body: { firstname: 'Alicia', phone: '079 555 44 33' } });

        expect(logger.info).toHaveBeenCalledTimes(1);
        expect(logger.info).toHaveBeenCalledWith('Profile changed', {
          requestId: expect.any(String),
          uid: 'alice-uid',
          fields: ['firstname', 'phone'],
        });
        const logged = JSON.stringify(logger.info.mock.calls);
        expect(logged).not.toContain('Alicia');
        expect(logged).not.toContain('079 555 44 33');
      });

      it('creates a profile', async () => {
        const response = await request('PATCH', 'users/me/profile', {
          uid: 'operator-uid',
          body: { lastname: 'Operator', language: 'en' },
        });

        expect(await response.json()).toEqual({ profile: { lastname: 'Operator', language: 'en' } });
        expect(stores.state.profiles['operator-uid']).toEqual({ lastname: 'Operator', language: 'en' });
      });

      it('removes the profile when nothing is left', async () => {
        const response = await request('PATCH', 'users/me/profile', { uid: 'bob-uid', body: { firstname: '' } });
        expect(await response.json()).toEqual({
          profile: {
            aircrafts: [{ immatriculation: 'HBBOB', aircraftType: null, mtow: null, aircraftCategory: null }],
          },
        });
        expect(stores.state.profiles['bob-uid']).toEqual({ aircrafts: [{ immatriculation: 'HBBOB' }] });

        await request('DELETE', 'users/me/profile/aircrafts/HBBOB', { uid: 'bob-uid' });
        expect(stores.state.profiles).not.toHaveProperty('bob-uid');
      });

      it('changes nothing for an empty body', async () => {
        const response = await request('PATCH', 'users/me/profile', { body: {} });

        expect(response.status).toBe(200);
        expect((await response.json()).profile.firstname).toBe('Alice');
        expect(stores.state.profiles['alice-uid']).toEqual(ALICE_PROFILE);
      });

      it('refuses invalid fields with the list of errors, in body key order', async () => {
        const response = await request('PATCH', 'users/me/profile', {
          body: { email: 'a@b', firstname: 'Alicia', language: 'fr', phone: 'x'.repeat(31), lastname: 42, admin: true },
        });

        expect(response.status).toBe(400);
        expect(await response.json()).toEqual(
          validationFailed([
            { field: 'email', reason: 'invalid' },
            { field: 'language', reason: 'not-allowed' },
            { field: 'phone', reason: 'too-long' },
            { field: 'lastname', reason: 'not-a-string' },
            { field: 'admin', reason: 'unknown-field' },
          ]),
        );
        expect(stores.profileStore.change).not.toHaveBeenCalled();
        expect(stores.state.profiles['alice-uid']).toEqual(ALICE_PROFILE);
        expect(logger.info).not.toHaveBeenCalled();
      });

      describe('with the details of a movement, which the web app offers to save', () => {
        const save = email => request('PATCH', 'users/me/profile', {
          uid: 'operator-uid',
          body: { firstname: 'Erin', lastname: 'O\'Neill', email, phone: '079 555 44 33', memberNr: null },
        });

        it('stores them, also with the address o\'neill@example.com', async () => {
          const response = await save('o\'neill@example.com');

          expect(response.status).toBe(200);
          expect(stores.state.profiles['operator-uid']).toEqual({
            firstname: 'Erin', lastname: 'O\'Neill', email: 'o\'neill@example.com', phone: '079 555 44 33',
          });
        });

        it('stores none of them with an address nobody can sign in with', async () => {
          const response = await save('o\'neill@example');

          expect(response.status).toBe(400);
          expect(await response.json()).toEqual(validationFailed([{ field: 'email', reason: 'invalid' }]));
          expect(stores.state.profiles).not.toHaveProperty('operator-uid');
        });
      });

      it('refuses a body that is no JSON object', async () => {
        const text = await request('PATCH', 'users/me/profile', { body: 'firstname=Alicia', contentType: 'text/plain' });
        expect(text.status).toBe(400);
        expect(await text.json()).toEqual(INVALID_BODY_ERROR);

        const none = await request('PATCH', 'users/me/profile');
        expect(none.status).toBe(400);
        expect(await none.json()).toEqual(INVALID_BODY_ERROR);

        const list = await request('PATCH', 'users/me/profile', { body: [{ firstname: 'Alicia' }] });
        expect(list.status).toBe(400);
        expect(await list.json()).toEqual(INVALID_BODY_ERROR);

        // The JSON parser of jsonBody is strict (only objects and arrays at
        // the top), as movementRoutes.spec.js documents: null is malformed
        const nothing = await request('PATCH', 'users/me/profile', { body: 'null' });
        expect(nothing.status).toBe(400);
        expect((await nothing.json()).error.details).toEqual({ reason: 'malformed-body' });

        const malformed = await request('PATCH', 'users/me/profile', { body: '{"firstname":' });
        expect(malformed.status).toBe(400);
        expect((await malformed.json()).error.details.reason).toBe('malformed-body');

        expect(stores.profileStore.change).not.toHaveBeenCalled();
      });

      it('takes a body up to 8 KiB', async () => {
        const big = await request('PATCH', 'users/me/profile', { body: { firstname: 'x'.repeat(9 * 1024) } });
        expect(big.status).toBe(400);
        expect((await big.json()).error.details.reason).toBe('body-too-large');

        const below = await request('PATCH', 'users/me/profile', { body: { firstname: 'x'.repeat(7 * 1024) } });
        expect(below.status).toBe(400);
        expect(await below.json()).toEqual(validationFailed([{ field: 'firstname', reason: 'too-long' }]));

        expect(stores.profileStore.change).not.toHaveBeenCalled();
      });

      it('takes exactly 8192 bytes, not one more', async () => {
        const atLimit = bodyOfBytes('firstname', 8 * 1024);
        const response = await request('PATCH', 'users/me/profile', { body: atLimit });
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual(validationFailed([{ field: 'firstname', reason: 'too-long' }]));

        const above = await request('PATCH', 'users/me/profile', { body: bodyOfBytes('firstname', 8 * 1024 + 1) });
        expect(above.status).toBe(400);
        expect((await above.json()).error.details).toEqual({ reason: 'body-too-large' });
      });

      it('refuses a write for a uid that is no database key', async () => {
        const response = await request('PATCH', 'users/me/profile', { uid: 'odd.uid', body: { firstname: 'Odd' } });

        expect(response.status).toBe(409);
        expect(await response.json()).toEqual({
          error: {
            code: 'failed-precondition',
            message: 'Profile not available for this login',
            details: { reason: 'unsupported-uid' },
          },
        });
        expect(stores.profileStore.change).not.toHaveBeenCalled();
      });

      it('answers a failure of the store as an internal error', async () => {
        stores.profileStore.change.mockRejectedValueOnce(new Error('database down at /profiles/alice-uid'));

        const response = await request('PATCH', 'users/me/profile', { body: { firstname: 'Alicia' } });

        expect(response.status).toBe(500);
        const text = await response.text();
        expect(JSON.parse(text)).toEqual({ error: { code: 'internal', message: 'Internal error' } });
        expect(text).not.toContain('database down');
        expect(logger.info).not.toHaveBeenCalled();
      });
    });

    describe('POST /users/me/profile/privacy-policy-acceptance', () => {
      it('records the acceptance at the time of the server clock', async () => {
        const response = await request('POST', 'users/me/profile/privacy-policy-acceptance');

        expect(response.status).toBe(200);
        expect((await response.json()).profile).toEqual(
          expect.objectContaining({ firstname: 'Alice', privacyPolicyAcceptedAt: NOW_ISO }),
        );
        expect(stores.state.profiles['alice-uid'].privacyPolicyAcceptedAt).toBe(NOW_ISO);
        expect(now).toHaveBeenCalledTimes(1);
        expect(logger.info).toHaveBeenCalledWith('Privacy policy acceptance recorded', {
          requestId: expect.any(String),
          uid: 'alice-uid',
          recorded: true,
        });
      });

      it('keeps an acceptance that is recorded already', async () => {
        stores.state.profiles['alice-uid'].privacyPolicyAcceptedAt = '2026-12-01T10:00:00.000Z';

        const response = await request('POST', 'users/me/profile/privacy-policy-acceptance');

        expect((await response.json()).profile.privacyPolicyAcceptedAt).toBe('2026-12-01T10:00:00.000Z');
        expect(stores.state.profiles['alice-uid'].privacyPolicyAcceptedAt).toBe('2026-12-01T10:00:00.000Z');
        expect(logger.info).toHaveBeenCalledWith('Privacy policy acceptance recorded', {
          requestId: expect.any(String),
          uid: 'alice-uid',
          recorded: false,
        });
      });

      it('reads no body: the time is never the client one', async () => {
        const json = await request('POST', 'users/me/profile/privacy-policy-acceptance', {
          body: { privacyPolicyAcceptedAt: '2020-01-01T00:00:00.000Z' },
        });
        expect(json.status).toBe(200);
        expect((await json.json()).profile.privacyPolicyAcceptedAt).toBe(NOW_ISO);

        delete stores.state.profiles['alice-uid'].privacyPolicyAcceptedAt;
        const text = await request('POST', 'users/me/profile/privacy-policy-acceptance', {
          body: 'not json',
          contentType: 'text/plain',
        });
        expect(text.status).toBe(200);
        expect(stores.state.profiles['alice-uid'].privacyPolicyAcceptedAt).toBe(NOW_ISO);
      });

      it('refuses a write for a uid that is no database key', async () => {
        const response = await request('POST', 'users/me/profile/privacy-policy-acceptance', { uid: 'odd.uid' });

        expect(response.status).toBe(409);
        expect((await response.json()).error.details).toEqual({ reason: 'unsupported-uid' });
      });
    });

    describe('POST /users/me/profile/aircrafts', () => {
      it('adds the aircraft, sorted by registration', async () => {
        const response = await request('POST', 'users/me/profile/aircrafts', {
          body: { immatriculation: ' HBSGW ', aircraftType: 'DG-800', mtow: 525, aircraftCategory: 'Motorsegler' },
        });

        expect(response.status).toBe(200);
        expect((await response.json()).profile.aircrafts).toEqual([C172, DG800]);
        expect(stores.state.profiles['alice-uid'].aircrafts).toEqual([C172, DG800]);
        expect(stores.profileStore.change).toHaveBeenCalledWith('alice-uid', expect.any(Function));
      });

      it('logs whether it changed, never the registration', async () => {
        await request('POST', 'users/me/profile/aircrafts', { body: { immatriculation: 'HBSGW' } });
        await request('POST', 'users/me/profile/aircrafts', { body: { immatriculation: 'HBSGW' } });

        expect(logger.info.mock.calls).toEqual([
          ['Profile aircraft added', { requestId: expect.any(String), uid: 'alice-uid', changed: true }],
          ['Profile aircraft added', { requestId: expect.any(String), uid: 'alice-uid', changed: false }],
        ]);
        expect(JSON.stringify(logger.info.mock.calls)).not.toContain('HBSGW');
      });

      it('answers a registration that is listed already unchanged', async () => {
        const response = await request('POST', 'users/me/profile/aircrafts', {
          body: { immatriculation: 'HBKOF', aircraftType: 'Other' },
        });

        expect(response.status).toBe(200);
        expect((await response.json()).profile.aircrafts).toEqual([C172]);
        expect(stores.state.profiles['alice-uid']).toEqual(ALICE_PROFILE);
      });

      it('refuses a 51st aircraft', async () => {
        const full = Array.from({ length: 50 }, (_, index) => ({ immatriculation: `HB${100 + index}` }));
        stores.state.profiles['alice-uid'].aircrafts = full;

        const response = await request('POST', 'users/me/profile/aircrafts', { body: { immatriculation: 'HBZZZ' } });

        expect(response.status).toBe(409);
        expect(await response.json()).toEqual({
          error: { code: 'failed-precondition', message: 'Too many aircraft', details: { reason: 'too-many-aircraft' } },
        });
        expect(stores.state.profiles['alice-uid'].aircrafts).toEqual(full);
      });

      it('refuses an invalid aircraft', async () => {
        const response = await request('POST', 'users/me/profile/aircrafts', {
          body: {
            immatriculation: '',
            aircraftType: 'Piper PA-28-181 Archer III',
            mtow: 0,
            aircraftCategory: 'Rakete',
            owner: 'x',
          },
        });

        expect(response.status).toBe(400);
        expect(await response.json()).toEqual(
          validationFailed([
            { field: 'immatriculation', reason: 'required' },
            { field: 'aircraftType', reason: 'too-long' },
            { field: 'mtow', reason: 'invalid' },
            { field: 'aircraftCategory', reason: 'not-allowed' },
            { field: 'owner', reason: 'unknown-field' },
          ]),
        );
        expect(stores.profileStore.change).not.toHaveBeenCalled();
      });

      // The client could never address it again: '..' and '.' are dot
      // segments of its PUT and DELETE paths
      it.each([['.'], ['..'], [' .. ']])('refuses the registration %p of dots only', async immatriculation => {
        const response = await request('POST', 'users/me/profile/aircrafts', { body: { immatriculation } });

        expect(response.status).toBe(400);
        expect(await response.json()).toEqual(validationFailed([{ field: 'immatriculation', reason: 'invalid' }]));
        expect(stores.profileStore.change).not.toHaveBeenCalled();
        expect(stores.state.profiles['alice-uid']).toEqual(ALICE_PROFILE);
      });

      it('refuses a body that is no JSON object', async () => {
        const text = await request('POST', 'users/me/profile/aircrafts', { body: 'HBSGW', contentType: 'text/plain' });
        expect(text.status).toBe(400);
        expect(await text.json()).toEqual(INVALID_BODY_ERROR);

        const list = await request('POST', 'users/me/profile/aircrafts', { body: [{ immatriculation: 'HBSGW' }] });
        expect(list.status).toBe(400);
        expect(await list.json()).toEqual(INVALID_BODY_ERROR);

        expect(stores.profileStore.change).not.toHaveBeenCalled();
      });

      it('takes a body up to 4 KiB', async () => {
        const big = await request('POST', 'users/me/profile/aircrafts', {
          body: { immatriculation: 'x'.repeat(5 * 1024) },
        });
        expect(big.status).toBe(400);
        expect((await big.json()).error.details.reason).toBe('body-too-large');

        const below = await request('POST', 'users/me/profile/aircrafts', {
          body: { immatriculation: 'x'.repeat(3 * 1024) },
        });
        expect(below.status).toBe(400);
        expect(await below.json()).toEqual(validationFailed([{ field: 'immatriculation', reason: 'too-long' }]));
      });

      it.each([
        ['POST', 'users/me/profile/aircrafts'],
        ['PUT', 'users/me/profile/aircrafts/HBKOF'],
      ])('%s %s takes exactly 4096 bytes, not one more', async (method, path) => {
        const atLimit = await request(method, path, { body: bodyOfBytes('immatriculation', 4 * 1024) });
        expect(atLimit.status).toBe(400);
        expect(await atLimit.json()).toEqual(validationFailed([{ field: 'immatriculation', reason: 'too-long' }]));

        const above = await request(method, path, { body: bodyOfBytes('immatriculation', 4 * 1024 + 1) });
        expect(above.status).toBe(400);
        expect((await above.json()).error.details).toEqual({ reason: 'body-too-large' });
        expect(stores.profileStore.change).not.toHaveBeenCalled();
      });
    });

    describe('PUT /users/me/profile/aircrafts/:immatriculation', () => {
      it('replaces the aircraft and sorts the list', async () => {
        stores.state.profiles['alice-uid'].aircrafts = [C172, DG800];

        const response = await request('PUT', 'users/me/profile/aircrafts/HBKOF', {
          body: { immatriculation: 'HBZZZ', aircraftType: 'C182' },
        });

        expect(response.status).toBe(200);
        expect((await response.json()).profile.aircrafts).toEqual([
          DG800,
          { immatriculation: 'HBZZZ', aircraftType: 'C182', mtow: null, aircraftCategory: null },
        ]);
        expect(stores.state.profiles['alice-uid'].aircrafts).toEqual([
          DG800,
          { immatriculation: 'HBZZZ', aircraftType: 'C182' },
        ]);
        expect(logger.info).toHaveBeenCalledWith('Profile aircraft changed', {
          requestId: expect.any(String),
          uid: 'alice-uid',
          changed: true,
        });
        expect(JSON.stringify(logger.info.mock.calls)).not.toMatch(/HBKOF|HBZZZ/);
      });

      it('answers a registration that is not listed with 404', async () => {
        const response = await request('PUT', 'users/me/profile/aircrafts/HBXXX', {
          body: { immatriculation: 'HBXXX' },
        });

        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({
          error: {
            code: 'not-found',
            message: 'No aircraft with this registration',
            details: { reason: 'aircraft-not-found' },
          },
        });
        expect(stores.state.profiles['alice-uid']).toEqual(ALICE_PROFILE);
      });

      it('compares the registration exactly', async () => {
        const response = await request('PUT', 'users/me/profile/aircrafts/hbkof', {
          body: { immatriculation: 'HBKOF', aircraftType: 'C182' },
        });

        expect(response.status).toBe(404);
      });

      it('changes nothing when another aircraft has the new registration', async () => {
        stores.state.profiles['alice-uid'].aircrafts = [C172, DG800];

        const response = await request('PUT', 'users/me/profile/aircrafts/HBKOF', {
          body: { immatriculation: 'HBSGW' },
        });

        expect(response.status).toBe(200);
        expect((await response.json()).profile.aircrafts).toEqual([C172, DG800]);
        expect(logger.info).toHaveBeenCalledWith('Profile aircraft changed', {
          requestId: expect.any(String),
          uid: 'alice-uid',
          changed: false,
        });
      });

      it('refuses an invalid aircraft', async () => {
        const response = await request('PUT', 'users/me/profile/aircrafts/HBKOF', {
          body: { immatriculation: 'HBKOF', mtow: '1000' },
        });

        expect(response.status).toBe(400);
        expect(await response.json()).toEqual(validationFailed([{ field: 'mtow', reason: 'invalid' }]));
        expect(stores.profileStore.change).not.toHaveBeenCalled();
      });

      describe('a type above 20 characters (stored before the limit)', () => {
        const PORTER = { immatriculation: 'HBFKA', aircraftType: 'Pilatus PC-6/B2-H4 Porter', mtow: 2800 };

        beforeEach(() => {
          stores.state.profiles['alice-uid'].aircrafts = [PORTER, C172];
        });

        it('keeps it when it is sent back unchanged with other changes', async () => {
          const response = await request('PUT', 'users/me/profile/aircrafts/HBFKA', {
            body: { ...PORTER, mtow: 2900, aircraftCategory: 'Flugzeug' },
          });

          expect(response.status).toBe(200);
          expect((await response.json()).profile.aircrafts).toEqual([
            { ...PORTER, mtow: 2900, aircraftCategory: 'Flugzeug' },
            C172,
          ]);
          expect(stores.state.profiles['alice-uid'].aircrafts).toEqual([
            { ...PORTER, mtow: 2900, aircraftCategory: 'Flugzeug' },
            C172,
          ]);
        });

        it('refuses a changed one and keeps the stored aircraft', async () => {
          const response = await request('PUT', 'users/me/profile/aircrafts/HBFKA', {
            body: { ...PORTER, aircraftType: 'Pilatus PC-6/B2-H4 Turbo' },
          });

          expect(response.status).toBe(400);
          expect(await response.json()).toEqual(validationFailed([{ field: 'aircraftType', reason: 'too-long' }]));
          expect(stores.state.profiles['alice-uid'].aircrafts).toEqual([PORTER, C172]);
          expect(logger.info).not.toHaveBeenCalled();
        });

        it('refuses it for another aircraft', async () => {
          const response = await request('PUT', 'users/me/profile/aircrafts/HBKOF', {
            body: { ...C172, aircraftType: PORTER.aircraftType },
          });

          expect(response.status).toBe(400);
          expect(await response.json()).toEqual(validationFailed([{ field: 'aircraftType', reason: 'too-long' }]));
          expect(stores.state.profiles['alice-uid'].aircrafts).toEqual([PORTER, C172]);
        });

        it('refuses it for a new aircraft (POST)', async () => {
          const response = await request('POST', 'users/me/profile/aircrafts', {
            body: { ...PORTER, immatriculation: 'HBFKB' },
          });

          expect(response.status).toBe(400);
          expect(await response.json()).toEqual(validationFailed([{ field: 'aircraftType', reason: 'too-long' }]));
          expect(stores.profileStore.change).not.toHaveBeenCalled();
        });
      });

      it('refuses a new registration of dots only', async () => {
        const response = await request('PUT', 'users/me/profile/aircrafts/HBKOF', { body: { immatriculation: '..' } });

        expect(response.status).toBe(400);
        expect(await response.json()).toEqual(validationFailed([{ field: 'immatriculation', reason: 'invalid' }]));
        expect(stores.profileStore.change).not.toHaveBeenCalled();
      });

      it('refuses a body that is no JSON object or above 4 KiB', async () => {
        const text = await request('PUT', 'users/me/profile/aircrafts/HBKOF', { body: 'x', contentType: 'text/plain' });
        expect(text.status).toBe(400);
        expect(await text.json()).toEqual(INVALID_BODY_ERROR);

        const big = await request('PUT', 'users/me/profile/aircrafts/HBKOF', {
          body: { immatriculation: 'x'.repeat(5 * 1024) },
        });
        expect(big.status).toBe(400);
        expect((await big.json()).error.details.reason).toBe('body-too-large');
        expect(stores.profileStore.change).not.toHaveBeenCalled();
      });
    });

    describe('DELETE /users/me/profile/aircrafts/:immatriculation', () => {
      it('removes the aircraft', async () => {
        stores.state.profiles['alice-uid'].aircrafts = [DG800, C172];

        const response = await request('DELETE', 'users/me/profile/aircrafts/HBSGW');

        expect(response.status).toBe(200);
        expect((await response.json()).profile.aircrafts).toEqual([C172]);
        expect(stores.state.profiles['alice-uid'].aircrafts).toEqual([C172]);
        expect(logger.info).toHaveBeenCalledWith('Profile aircraft removed', {
          requestId: expect.any(String),
          uid: 'alice-uid',
          changed: true,
        });
        expect(JSON.stringify(logger.info.mock.calls)).not.toContain('HBSGW');
      });

      it('removes aircrafts with the last aircraft', async () => {
        const response = await request('DELETE', 'users/me/profile/aircrafts/HBKOF');

        expect(response.status).toBe(200);
        expect((await response.json()).profile).not.toHaveProperty('aircrafts');
        expect(stores.state.profiles['alice-uid']).not.toHaveProperty('aircrafts');
      });

      it('answers no match unchanged', async () => {
        const response = await request('DELETE', 'users/me/profile/aircrafts/HBXXX');

        expect(response.status).toBe(200);
        expect((await response.json()).profile.aircrafts).toEqual([C172]);
        expect(stores.state.profiles['alice-uid']).toEqual(ALICE_PROFILE);
        expect(logger.info).toHaveBeenCalledWith('Profile aircraft removed', {
          requestId: expect.any(String),
          uid: 'alice-uid',
          changed: false,
        });
      });

      it('refuses a write for a uid that is no database key', async () => {
        const response = await request('DELETE', 'users/me/profile/aircrafts/HBKOF', { uid: 'odd.uid' });

        expect(response.status).toBe(409);
        expect((await response.json()).error.details).toEqual({ reason: 'unsupported-uid' });
      });
    });

    describe('GET /users/me/passkeys', () => {
      it('answers the public fields of the own passkeys', async () => {
        const response = await request('GET', 'users/me/passkeys');

        expect(response.status).toBe(200);
        const text = await response.text();
        expect(JSON.parse(text)).toEqual({
          passkeys: [
            { credentialId: 'Y3JlZDE', deviceName: 'Chrome on macOS', createdAt: 1765000000000, lastUsedAt: 1765100000000 },
            { credentialId: 'Y3JlZDI', deviceName: 'iPhone', createdAt: 1765200000000, lastUsedAt: null },
          ],
        });
        ['publicKey', 'counter', 'transports', 'aaguid', 'backupEligible', 'backupState', 'cHVia2V5'].forEach(secret =>
          expect(text).not.toContain(secret),
        );
        expect(stores.passkeyStore.loadPasskeys).toHaveBeenCalledWith('alice-uid');
        expect(logger.info).not.toHaveBeenCalled();
      });

      it('answers no passkeys as an empty list', async () => {
        const response = await request('GET', 'users/me/passkeys', { uid: 'bob-uid' });

        expect(await response.json()).toEqual({ passkeys: [] });
      });

      it('answers an empty list, unread, for a uid that is no database key', async () => {
        const response = await request('GET', 'users/me/passkeys', { uid: 'odd.uid' });

        expect(await response.json()).toEqual({ passkeys: [] });
        expect(stores.passkeyStore.loadPasskeys).not.toHaveBeenCalled();
      });

      it('answers a failure of the store as an internal error', async () => {
        stores.passkeyStore.loadPasskeys.mockRejectedValueOnce(new Error('database down'));

        const response = await request('GET', 'users/me/passkeys');

        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({ error: { code: 'internal', message: 'Internal error' } });
      });
    });

    describe('shared sessions', () => {
      it.each(
        PROFILE_AND_PASSKEY_ROUTES.flatMap(route => ['guest', 'kiosk'].map(uid => [uid, ...route])),
      )('refuses the %s session: %s %s', async (uid, method, path, body) => {
        const response = await request(method, path, { uid, body });

        expect(response.status).toBe(403);
        expect(await response.json()).toEqual(SHARED_SESSION_ERROR);
        expect(stores.profileStore.load).not.toHaveBeenCalled();
        expect(stores.profileStore.change).not.toHaveBeenCalled();
        expect(stores.passkeyStore.loadPasskeys).not.toHaveBeenCalled();
        expect(now).not.toHaveBeenCalled();
        expect(stores.state.profiles[uid]).toEqual(SEED.profiles[uid]);
        expect(logger.error).not.toHaveBeenCalled();
        expect(allLogs()).not.toContain(`token-${uid}`);
        expect(allLogs()).not.toContain('listed@example.com');
      });
    });

    // No route takes a uid or an address from the request, so nothing
    // foreign can be addressed.
    describe('route-level negatives', () => {
      it('answers only the own session, profile and passkeys for ?uid= of another login', async () => {
        const session = await request('GET', 'users/me/session?uid=alice-uid', { uid: 'bob-uid' });
        const profile = await request('GET', 'users/me/profile?uid=alice-uid', { uid: 'bob-uid' });
        const passkeys = await request('GET', 'users/me/passkeys?uid=alice-uid', { uid: 'bob-uid' });

        expect(await session.json()).toEqual({ session: DEFAULT_SESSION });
        expect(await profile.json()).toEqual({
          profile: {
            firstname: 'Bob',
            aircrafts: [{ immatriculation: 'HBBOB', aircraftType: null, mtow: null, aircraftCategory: null }],
          },
        });
        expect(await passkeys.json()).toEqual({ passkeys: [] });
        expect(stores.loginStore.loadLogin.mock.calls).toEqual([['bob-uid']]);
        expect(stores.profileStore.load.mock.calls).toEqual([['bob-uid']]);
        expect(stores.passkeyStore.loadPasskeys.mock.calls).toEqual([['bob-uid']]);
        expect(stores.readAccessList.isListed.mock.calls).toEqual([['bob@example.com']]);
      });

      it('checks the address of the token, never one of the query', async () => {
        const response = await request('GET', 'users/me/session?email=listed@example.com', { uid: 'bob-uid' });

        expect(await response.json()).toEqual({ session: DEFAULT_SESSION });
        expect(stores.readAccessList.isListed).toHaveBeenCalledTimes(1);
        expect(stores.readAccessList.isListed).toHaveBeenCalledWith('bob@example.com');
      });

      it.each([
        [{ uid: 'alice-uid' }, 'uid'],
        [{ centralProfileSyncedAt: null }, 'centralProfileSyncedAt'],
        [{ privacyPolicyAcceptedAt: '2026-12-01T10:00:00.000Z' }, 'privacyPolicyAcceptedAt'],
        [{ aircrafts: [] }, 'aircrafts'],
        [{ immatriculation: 'HBXXX' }, 'immatriculation'],
      ])('refuses the PATCH body %p as an unknown field', async (body, field) => {
        const response = await request('PATCH', 'users/me/profile', { uid: 'bob-uid', body });

        expect(response.status).toBe(400);
        expect(await response.json()).toEqual(validationFailed([{ field, reason: 'unknown-field' }]));
        expect(stores.profileStore.change).not.toHaveBeenCalled();
        expect(stores.state.profiles['alice-uid']).toEqual(SEED.profiles['alice-uid']);
        expect(stores.state.profiles['bob-uid']).toEqual(SEED.profiles['bob-uid']);
      });

      it('refuses keys of Object.prototype in a body as unknown fields', async () => {
        const patch = await request('PATCH', 'users/me/profile', {
          uid: 'bob-uid',
          body: '{"__proto__":{"firstname":"Mallory"},"constructor":"x"}',
        });
        expect(patch.status).toBe(400);
        expect(await patch.json()).toEqual(
          validationFailed([
            { field: '__proto__', reason: 'unknown-field' },
            { field: 'constructor', reason: 'unknown-field' },
          ]),
        );

        const post = await request('POST', 'users/me/profile/aircrafts', {
          uid: 'bob-uid',
          body: '{"immatriculation":"HBXYZ","toString":"x"}',
        });
        expect(post.status).toBe(400);
        expect(await post.json()).toEqual(validationFailed([{ field: 'toString', reason: 'unknown-field' }]));
        expect(stores.profileStore.change).not.toHaveBeenCalled();
        expect(stores.state.profiles['bob-uid']).toEqual(SEED.profiles['bob-uid']);
      });

      it('takes HB%2FKOF as the registration HB/KOF of the own list', async () => {
        const put = await request('PUT', 'users/me/profile/aircrafts/HB%2FKOF', {
          uid: 'bob-uid',
          body: { immatriculation: 'HBXYZ' },
        });
        expect(put.status).toBe(404);
        expect((await put.json()).error.details).toEqual({ reason: 'aircraft-not-found' });

        const remove = await request('DELETE', 'users/me/profile/aircrafts/HB%2FKOF', { uid: 'bob-uid' });
        expect(remove.status).toBe(200);
        expect((await remove.json()).profile.aircrafts).toEqual([
          { immatriculation: 'HBBOB', aircraftType: null, mtow: null, aircraftCategory: null },
        ]);

        expect(stores.profileStore.change.mock.calls).toEqual([
          ['bob-uid', expect.any(Function)],
          ['bob-uid', expect.any(Function)],
        ]);
        expect(stores.state.profiles).toEqual(SEED.profiles);
      });

      // %2E%2E reaches the route as the registration '..', never as a path
      // of the database; no registration is dots only
      it.each(['%2E%2E', '%2E'])('refuses %s as a registration of dots only, without a write', async param => {
        const put = await rawRequest('PUT', `/api/users/me/profile/aircrafts/${param}`, {
          body: { immatriculation: 'HBXYZ' },
        });
        expect(put.status).toBe(400);
        expect(put.body).toEqual(validationFailed([{ field: 'immatriculation', reason: 'invalid' }]));

        const remove = await rawRequest('DELETE', `/api/users/me/profile/aircrafts/${param}`);
        expect(remove.status).toBe(400);
        expect(remove.body).toEqual(validationFailed([{ field: 'immatriculation', reason: 'invalid' }]));

        expect(stores.profileStore.change).not.toHaveBeenCalled();
        expect(stores.state.profiles).toEqual(SEED.profiles);
      });

      it.each(['PUT', 'DELETE'])('refuses %s with a registration above 20 characters', async method => {
        const response = await request(method, `users/me/profile/aircrafts/${'A'.repeat(21)}`, {
          uid: 'bob-uid',
          ...(method === 'PUT' ? { body: { immatriculation: 'HBXYZ' } } : {}),
        });

        expect(response.status).toBe(400);
        expect(await response.json()).toEqual(validationFailed([{ field: 'immatriculation', reason: 'invalid' }]));
        expect(stores.profileStore.change).not.toHaveBeenCalled();
      });

      it.each([
        ['PUT', 404],
        ['DELETE', 200],
      ])('takes %s with a registration of exactly 20 characters', async (method, status) => {
        const response = await request(method, `users/me/profile/aircrafts/${'A'.repeat(20)}`, {
          uid: 'bob-uid',
          ...(method === 'PUT' ? { body: { immatriculation: 'HBXYZ' } } : {}),
        });

        expect(response.status).toBe(status);
        expect(stores.profileStore.change).toHaveBeenCalledTimes(1);
        expect(stores.state.profiles['bob-uid']).toEqual(SEED.profiles['bob-uid']);
      });

      it('never gives read access to the guest session, also with a listed, verified address', async () => {
        const response = await request('GET', 'users/me/session', { uid: 'guest' });

        expect((await response.json()).session.readAccess).toBe(false);
        expect(stores.readAccessList.isListed).not.toHaveBeenCalled();
      });
    });

    // Every caller with a personal or static login gets every route, and
    // every store call is for its own uid
    describe('access matrix', () => {
      it.each([
        ['admin-uid', 'email'],
        ['root-uid', 'email'],
        ['ui-admin-uid', 'email'],
        ['alice-uid', 'email'],
        ['operator-uid', 'email'],
        ['unverified-uid', 'email'],
        ['foo-uid', 'shared'],
        ['operator-uid', 'shared'],
      ])('serves %s (%s project) every route on its own records only', async (uid, project) => {
        const server = project === 'email' ? emailServer : sharedServer;
        stores.state.profiles[uid] = { firstname: 'Own', aircrafts: [C172] };
        stores.state.webauthnCredentials[uid] = { b3du: { publicKey: 'x', deviceName: 'Own', createdAt: 2 } };

        for (const [method, path, body] of ROUTES) {
          const response = await request(method, path, { uid, body, server });
          expect([method, path, response.status]).toEqual([method, path, 200]);
        }

        const passkeys = await request('GET', 'users/me/passkeys', { uid, server });
        expect(await passkeys.json()).toEqual({
          passkeys: [{ credentialId: 'b3du', deviceName: 'Own', createdAt: 2, lastUsedAt: null }],
        });
        [
          stores.loginStore.loadLogin,
          stores.profileStore.load,
          stores.profileStore.change,
          stores.passkeyStore.loadPasskeys,
        ].forEach(spy => {
          expect(spy).toHaveBeenCalled();
          spy.mock.calls.forEach(call => expect(call[0]).toBe(uid));
        });
        expect(stores.profileStore.change).toHaveBeenCalledTimes(5);
        expect(stores.state.profiles[uid]).toEqual({
          firstname: 'Own',
          phone: '079 999 88 77',
          privacyPolicyAcceptedAt: NOW_ISO,
          aircrafts: [{ immatriculation: 'HBSGW' }],
        });
        Object.keys(SEED.profiles)
          .filter(other => other !== uid)
          .forEach(other => expect(stores.state.profiles[other]).toEqual(SEED.profiles[other]));
      });
    });

    // A raw stored profile carries more (here uid and notes); every answer
    // is the whitelisted view of GET /users/me/profile (profileView)
    describe('answers of the writes', () => {
      const ALICE_VIEW = {
        firstname: 'Alice',
        lastname: 'Example',
        email: 'alice@example.com',
        phone: '079 111 22 33',
        language: 'de',
        centralProfileSyncedAt: '2026-12-13T10:00:00.000Z',
        aircrafts: [C172],
      };
      const NO_TYPE = { aircraftType: null, mtow: null, aircraftCategory: null };
      const { aircrafts, ...ALICE_VIEW_WITHOUT_AIRCRAFTS } = ALICE_VIEW;

      it.each([
        ['PATCH', 'users/me/profile', { phone: '079 999 88 77' }, { ...ALICE_VIEW, phone: '079 999 88 77' }],
        [
          'POST',
          'users/me/profile/privacy-policy-acceptance',
          undefined,
          { ...ALICE_VIEW, privacyPolicyAcceptedAt: NOW_ISO },
        ],
        [
          'POST',
          'users/me/profile/aircrafts',
          { immatriculation: 'HBSGW' },
          { ...ALICE_VIEW, aircrafts: [C172, { immatriculation: 'HBSGW', ...NO_TYPE }] },
        ],
        [
          'PUT',
          'users/me/profile/aircrafts/HBKOF',
          { immatriculation: 'HBKOF', aircraftType: 'C172S' },
          { ...ALICE_VIEW, aircrafts: [{ immatriculation: 'HBKOF', ...NO_TYPE, aircraftType: 'C172S' }] },
        ],
        ['DELETE', 'users/me/profile/aircrafts/HBKOF', undefined, ALICE_VIEW_WITHOUT_AIRCRAFTS],
        ['DELETE', 'users/me/profile/aircrafts/HBXXX', undefined, ALICE_VIEW],
      ])('answers %s %s with the whitelisted view only', async (method, path, body, view) => {
        expect(aircrafts).toEqual([C172]);

        const response = await request(method, path, { body });

        expect(response.status).toBe(200);
        const text = await response.text();
        expect(JSON.parse(text)).toEqual({ profile: view });
        expect(text).not.toContain('"uid"');
        expect(text).not.toContain('internal');
        expect(stores.state.profiles['alice-uid']).toEqual(
          expect.objectContaining({ uid: 'alice-uid', notes: 'internal' }),
        );
      });
    });

    // At an instance with the central login the profile's address is the one
    // the pilot signs in with, as in the pilot app: another one would get
    // lost when the pilot app's profile takes the place of the one here.
    describe('the e-mail address with the central login', () => {
      const PROFILE = '/users/me/profile';
      // The session's address, one stored before, and one a PATCH brings
      const { email: ADDRESS, ...WITHOUT_ADDRESS } = ALICE_PROFILE;
      const OTHER = 'alice@club.example.org';
      const BROUGHT = 'alice@work.example.org';
      const WITH_OTHER = Object.freeze({ ...ALICE_PROFILE, email: OTHER });

      // The answer to one request of `uid`, whose profile is `profile`, and
      // what the database holds then
      const ask = async (method, path, { uid = 'alice-uid', profile = WITH_OTHER, body, config = TAKES_PROFILE } = {}) => {
        const db = createMemoryRtdb({ profiles: { [uid]: profile } });
        const app = express();
        registerAccountRoutes(app, config, { auth: () => authClient, db: () => db, now: () => NOW });
        const server = await listen(app);
        try {
          const response = await request(method, path, { uid, body, prefix: '', server });
          return {
            status: response.status,
            answer: await response.json(),
            stored: db.read(`profiles/${uid}`),
            touched: db.paths().filter(used => used.startsWith('profiles')),
          };
        } finally {
          await server.close();
        }
      };

      afterEach(() => {
        expect(allLogs()).not.toMatch(/example\.(com|org)/);
      });

      // Without a profile PUT finds no aircraft to replace
      const EVERY_ANSWER = PROFILE_ROUTES.flatMap(([method, path, body]) => ['/', '/api/'].flatMap(prefix => [
        [method, `${prefix}${path}`, 'another address', WITH_OTHER, body],
        [method, `${prefix}${path}`, 'no address', WITHOUT_ADDRESS, body],
        ...(method === 'PUT' ? [] : [[method, `${prefix}${path}`, 'no profile', null, body]]),
      ]));

      it.each(EVERY_ANSWER)('is the session\'s in the answer to %s %s with %s stored; all else is as ever', async (
        method, path, label, profile, body,
      ) => {
        const central = await ask(method, path, { profile, body });
        const elsewhere = await ask(method, path, { profile, body, config: { loginForm: 'email' } });

        expect([central.status, elsewhere.status]).toEqual([200, 200]);
        expect(central.answer).toEqual({ profile: { ...elsewhere.answer.profile, email: ADDRESS } });
        expect(central.stored).toEqual(elsewhere.stored);
      });

      it('is all that GET answers a pilot without a profile, and GET stores nothing', async () => {
        const { answer, stored } = await ask('GET', PROFILE, { profile: null });

        expect(answer).toEqual({ profile: { email: ADDRESS } });
        expect(stored).toBeNull();
      });

      it.each([
        ['an address that is not verified', 'unverified-uid', 'operator@example.com'],
        ['a uid that is no database key', 'odd.uid', 'odd@example.com'],
      ])('is the session\'s in a session with %s', async (label, uid, address) => {
        expect((await ask('GET', PROFILE, { uid, profile: null })).answer).toEqual({ profile: { email: address } });
      });

      it('stays the pilot\'s to change in a session without an address', async () => {
        const session = { uid: 'foo-uid', profile: { firstname: 'Foo', email: OTHER } };
        const patch = email => ask('PATCH', PROFILE, { ...session, body: { email } });

        expect((await ask('GET', PROFILE, session)).answer).toEqual({ profile: session.profile });
        expect((await patch('a@b')).status).toBe(400);
        expect((await patch(BROUGHT)).stored).toEqual({ firstname: 'Foo', email: BROUGHT });
      });

      it.each([
        ['another address', BROUGHT],
        ['one that is not valid', 'a@b'],
        ['one that is too long', `${'a'.repeat(250)}@example.com`],
        ['null', null],
        ['an empty text', ''],
        ['false', false],
        ['a number', 42],
        ['an object', { address: BROUGHT }],
        ['a list', [BROUGHT]],
      ])('is what PATCH stores in place of %s, with the other changes', async (label, email) => {
        const { status, answer, stored } = await ask('PATCH', PROFILE, { body: { email, firstname: ' Alicia ' } });

        expect(status).toBe(200);
        expect(answer.profile).toEqual(expect.objectContaining({ firstname: 'Alicia', email: ADDRESS }));
        expect(stored).toEqual({ ...ALICE_PROFILE, firstname: 'Alicia', email: ADDRESS });
      });

      it('is what PATCH stores for a pilot without a profile who sends another one', async () => {
        const { answer, stored } = await ask('PATCH', PROFILE, { profile: null, body: { email: BROUGHT } });

        expect(answer).toEqual({ profile: { email: ADDRESS } });
        expect(stored).toEqual({ email: ADDRESS });
      });

      // The web app sends the address it shows with every change: a pilot
      // with such an address could not save anything otherwise
      it('is what PATCH stores, also where it would refuse it in a body', async () => {
        const { status, stored } = await ask('PATCH', PROFILE, {
          uid: 'juerg-uid', profile: null, body: { email: 'jürg@example.com', firstname: 'Jürg' },
        });

        expect(status).toBe(200);
        expect(stored).toEqual({ email: 'jürg@example.com', firstname: 'Jürg' });
      });

      it('leaves the checks of the other fields and of the body as they are', async () => {
        const fields = await ask('PATCH', PROFILE, {
          body: { email: 'a@b', firstname: 'Alicia', language: 'fr', phone: 'x'.repeat(31), lastname: 42, admin: true },
        });
        expect(fields.status).toBe(400);
        expect(fields.answer).toEqual(
          validationFailed([
            { field: 'language', reason: 'not-allowed' },
            { field: 'phone', reason: 'too-long' },
            { field: 'lastname', reason: 'not-a-string' },
            { field: 'admin', reason: 'unknown-field' },
          ]),
        );
        expect(fields.stored).toEqual(WITH_OTHER);

        const list = await ask('PATCH', PROFILE, { body: [{ email: BROUGHT }] });
        expect(list.status).toBe(400);
        expect(list.answer).toEqual(INVALID_BODY_ERROR);
      });

      // Both carry an address here (TOKEN_CLAIMS)
      it.each(PROFILE_ROUTES.flatMap(route => ['guest', 'kiosk'].map(uid => [uid, ...route])))(
        'is answered to no %s session, whose profile is not touched: %s %s',
        async (uid, method, path, body) => {
          const { status, answer, touched } = await ask(method, `/${path}`, { uid, body });

          expect(status).toBe(403);
          expect(answer).toEqual(SHARED_SESSION_ERROR);
          expect(touched).toEqual([]);
        },
      );

      it.each([
        ['with one', { phone: '079 999 88 77', email: BROUGHT }, ['email', 'phone']],
        ['without one', { phone: '079 999 88 77' }, ['phone']],
      ])('is never in the log, which names the fields of a PATCH %s', async (label, body, names) => {
        await ask('PATCH', PROFILE, { body });

        expect(logger.info.mock.calls).toEqual([
          ['Profile changed', { requestId: expect.any(String), uid: 'alice-uid', fields: expect.any(Array) }],
        ]);
        expect([...logger.info.mock.calls[0][1].fields].sort()).toEqual(names);
      });

      it.each(TAKES_NO_PROFILE)('stays the pilot\'s to change where the instance takes no profile over: %s', async (label, change) => {
        const config = { ...TAKES_PROFILE, ...change };
        const patch = email => ask('PATCH', PROFILE, { config, body: { email } });

        expect((await ask('GET', PROFILE, { config })).answer.profile.email).toBe(OTHER);
        expect((await ask('GET', PROFILE, { config, profile: null })).answer).toEqual({ profile: {} });

        const refused = await patch('a@b');
        expect(refused.answer).toEqual(validationFailed([{ field: 'email', reason: 'invalid' }]));
        expect(refused.stored).toEqual(WITH_OTHER);

        const changed = await patch(BROUGHT);
        expect(changed.answer.profile.email).toBe(BROUGHT);
        expect(changed.stored).toEqual({ ...ALICE_PROFILE, email: BROUGHT });

        const removed = await patch(null);
        expect(removed.answer.profile).not.toHaveProperty('email');
        expect(removed.stored).toEqual(WITHOUT_ADDRESS);
      });
    });

    // A write is one transaction on the stored value, never a read
    // followed by a write. Here another write lands between the request
    // and the commit.
    describe('concurrent writes', () => {
      const WRITES = ROUTES.filter(([method, path]) => method !== 'GET');

      const withConcurrentWrite = change => {
        const original = stores.profileStore.change.getMockImplementation();
        stores.profileStore.change.mockImplementation(async (uid, fn) => {
          stores.state.profiles[uid] = change(stores.state.profiles[uid]);
          return original(uid, fn);
        });
      };

      it.each(WRITES)('applies %s %s to the value at commit time, without a read', async (method, path, body) => {
        withConcurrentWrite(stored => ({ ...stored, lastname: 'Concurrent', memberNr: '77' }));

        const response = await request(method, path, { body });

        expect(response.status).toBe(200);
        const { profile } = await response.json();
        expect(profile).toEqual(expect.objectContaining({ lastname: 'Concurrent', memberNr: '77' }));
        expect(stores.state.profiles['alice-uid']).toEqual(
          expect.objectContaining({ lastname: 'Concurrent', memberNr: '77', uid: 'alice-uid' }),
        );
        expect(stores.profileStore.load).not.toHaveBeenCalled();
        expect(stores.profileStore.change).toHaveBeenCalledTimes(1);
      });

      it('answers 404 when the aircraft is removed before the commit', async () => {
        withConcurrentWrite(({ aircrafts: removed, ...stored }) => stored);

        const response = await request('PUT', 'users/me/profile/aircrafts/HBKOF', {
          body: { immatriculation: 'HBNEW' },
        });

        expect(response.status).toBe(404);
        expect((await response.json()).error.details).toEqual({ reason: 'aircraft-not-found' });
        expect(stores.state.profiles['alice-uid']).not.toHaveProperty('aircrafts');
      });

      it('adds nothing when the aircraft is added before the commit', async () => {
        withConcurrentWrite(stored => ({ ...stored, aircrafts: [...stored.aircrafts, DG800] }));

        const response = await request('POST', 'users/me/profile/aircrafts', { body: { immatriculation: 'HBSGW' } });

        expect(response.status).toBe(200);
        expect((await response.json()).profile.aircrafts).toEqual([C172, DG800]);
        expect(stores.state.profiles['alice-uid'].aircrafts).toEqual([C172, DG800]);
        expect(logger.info).toHaveBeenCalledWith('Profile aircraft added', {
          requestId: expect.any(String),
          uid: 'alice-uid',
          changed: false,
        });
      });

      it('refuses a 51st aircraft that arrives with the commit', async () => {
        const full = Array.from({ length: 50 }, (_, index) => ({ immatriculation: `HB${100 + index}` }));
        withConcurrentWrite(stored => ({ ...stored, aircrafts: full }));

        const response = await request('POST', 'users/me/profile/aircrafts', { body: { immatriculation: 'HBZZZ' } });

        expect(response.status).toBe(409);
        expect((await response.json()).error.details).toEqual({ reason: 'too-many-aircraft' });
        expect(stores.state.profiles['alice-uid'].aircrafts).toEqual(full);
      });
    });

    // Logs carry request ids, uids, field names and flags, never a token,
    // an address, a name, a phone number, a registration or a credential
    describe('logs', () => {
      const SECRETS = [
        'token-alice-uid',
        'alice@example.com',
        'Alice',
        'Example',
        '079 111 22 33',
        '079 999 88 77',
        'HBSGW',
        'C172S',
        'Chrome on macOS',
        'Y3JlZDE',
        'cHVia2V5',
      ];

      it('carry no token and no personal data over every route', async () => {
        for (const [method, path, body] of ROUTES) {
          expect((await request(method, path, { body })).status).toBe(200);
        }

        const logged = allLogs();
        SECRETS.forEach(secret => expect([secret, logged.includes(secret)]).toEqual([secret, false]));
        expect(logger.warn).not.toHaveBeenCalled();
        expect(logger.error).not.toHaveBeenCalled();
      });

      it.each(ROUTES)('carry no token and no address when %s %s fails', async (method, path, body) => {
        const failure = new Error('database down');
        stores.loginStore.loadLogin.mockRejectedValue(failure);
        stores.readAccessList.isListed.mockRejectedValue(failure);
        stores.profileStore.load.mockRejectedValue(failure);
        stores.profileStore.change.mockRejectedValue(failure);
        stores.passkeyStore.loadPasskeys.mockRejectedValue(failure);

        const response = await request(method, path, { body });

        expect(response.status).toBe(500);
        expect(logger.error).toHaveBeenCalledTimes(1);
        const logged = allLogs();
        ['token-alice-uid', 'alice@example.com', 'Alice', '079 999 88 77', 'HBSGW'].forEach(secret =>
          expect([secret, logged.includes(secret)]).toEqual([secret, false]),
        );
      });
    });
  });
});
