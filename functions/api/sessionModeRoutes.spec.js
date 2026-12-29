/** @jest-environment node */
'use strict';

// FA3 guard: under firebaseAuth: false no route of the api function may
// use Firebase Authentication (Identity Toolkit is disabled there). Every
// route is called with real instance sessions (functions/sessions) and an
// Auth whose every use throws and is recorded:
//
//  1. Through the real composition (functions/api/index.js) with a project
//     config that switches every feature on and sets firebaseAuth: false:
//     the routes are enumerated from the app (also inside the PPR
//     routers) and must match ROUTES below exactly, so a route added
//     without a decision here fails. Every authenticated route lets the
//     sessions in (no 401), refuses a Firebase ID token (401) and never
//     touches Firebase Authentication, with any credential.
//  2. Per route module, with the options every registration takes for it
//     ({auth, db, authMode, sessions, now}; with loginTokens where the
//     module takes them): an admin's session reaches the handler without
//     Firebase, a central login token resolves its app user without it.

jest.mock('firebase-functions/v2/https', () => ({ onRequest: (options, app) => app }));
jest.mock('firebase-functions/logger', () => ({
  error: jest.fn(), warn: jest.fn(), info: jest.fn(), log: jest.fn(), debug: jest.fn(), write: jest.fn(),
}));
jest.mock('../projectConfig', () => ({
  loadProjectConfig: jest.fn(),
  runtimeProjectId: jest.fn(() => 'lspl-test'),
  readDeployedFeatures: jest.fn(() => ({ movementDetectionEnabled: true })),
}));
jest.mock('../ppr/enabled', () => ({ isPprEnabled: jest.fn(() => true) }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));
jest.mock('firebase-admin/app', () => ({ getApp: jest.fn() }));
// Tokens of the central login: "login.<anything>", verified as the admin
// with every scope (the real verifier fetches the login's keys).
jest.mock('./http/loginTokens', () => {
  const actual = jest.requireActual('./http/loginTokens');
  const verifier = {
    isLoginToken: token => typeof token === 'string' && token.startsWith('login.'),
    verify: async () => ({
      sub: 'sub-1',
      email: 'admin@example.com',
      scopes: ['movements:write', 'movements:read', 'profile:read', 'profile:write', 'ppr:read', 'ppr:write'],
    }),
  };
  return { ...actual, createLoginTokenVerifier: jest.fn(config => (config ? verifier : null)) };
});

const express = require('express');
const logger = require('firebase-functions/logger');
const projects = require('../../projects');
const { buildServerConfig } = require('../../tasks/generateServerConfig');
const { listen } = require('./http/testing/listen');
const {
  ADMIN_EMAIL, ADMIN_KEY, PERSONAL_EMAIL, PERSONAL_KEY, FIREBASE_ID_TOKEN, SHARED_ACCESS_TOKENS, SHARED_TOKEN_SETTINGS, GUEST_REQUEST, KIOSK_REQUEST,
  poisonedAuth, issueTestSession, personalRequest, leaksOf, loggedTexts,
} = require('./http/testing/sessionAuth');
const { createMemoryDb } = require('../apiKeys/testing/memoryDb');
const { createRtdbSessionStore } = require('../sessions/adapters/rtdbSessionStore');
const { createMemorySessionStore } = require('../sessions/adapters/memorySessionStore');

const LOGIN_TOKEN = 'login.eyJzdWIiOiJzdWItMSJ9.signature';

// lspl test with every feature of the api function on, without Firebase
// Authentication (as lspl production starts).
const CONFIG = Object.freeze({
  ...buildServerConfig('lspl', projects.load('lspl'), 'test'),
  firebaseAuth: false,
  reportApiEnabled: true,
  movementDetectionEnabled: true,
  movementDetection: {},
});

// How a route authenticates under firebaseAuth: false.
//  session:  appAuth or fbAuth: the instance sessions (and, where the
//            route takes them, tokens of the central login);
//  apiKey:   an API key or service token, else fbAdminAuth (sessions;
//            an instance session is no service token, though it has no
//            dot either: see serviceTokenAuth.sessionMode.spec.js);
//  public:   no login;
//  issuer:   the sign-ins of the central login; under firebaseAuth: false
//            they issue instance sessions (FA4), without Firebase;
//  signOut:  ends the session of its bearer (FA4); only in session mode,
//            and not called with the sessions the other cases use.
const ROUTES = Object.freeze({
  // PPR without login (router at /ppr)
  'POST /ppr/guest-requests': 'session',
  'POST /ppr/status/:key': 'public',
  'POST /ppr/status/:key/withdraw': 'public',
  'GET /ppr/closures': 'public',
  // PPR with login (router at /ppr and /api/ppr)
  'POST /ppr/requests': 'session',
  'GET /ppr/requests': 'session',
  'GET /ppr/requests/all': 'session',
  'POST /ppr/requests/:key/review': 'session',
  'POST /ppr/requests/:key/revoke': 'session',
  'DELETE /ppr/requests/:key': 'session',
  'GET /ppr/settings': 'session',
  'PATCH /ppr/settings': 'session',
  // functions/api/index.js
  'GET /v1/aerodrome/status': 'public',
  'GET /customs/invoices': 'session',
  'GET /customs/checkouts': 'session',
  'POST /customs/prepopulated-forms': 'session',
  'GET /customs/availability': 'session',
  // functions/settings
  'GET /settings/help-text': 'session',
  'PUT /settings/help-text': 'session',
  'GET /settings/read-access': 'session',
  'PUT /settings/read-access/:email': 'session',
  'DELETE /settings/read-access/:email': 'session',
  'GET /settings/lock-date': 'session',
  'PUT /settings/lock-date': 'session',
  'GET /settings/privacy-policy-url': 'public',
  'PUT /settings/privacy-policy-url': 'session',
  'GET /settings/privacy-policy': 'public',
  'GET /settings/privacy-policy/details': 'session',
  'PUT /settings/privacy-policy': 'session',
  'GET /settings/aerodrome-status-banner': 'public',
  'PUT /settings/aerodrome-status-banner': 'session',
  'GET /settings/movement-retention-days': 'session',
  'PUT /settings/movement-retention-days': 'session',
  'GET /settings/message-retention-days': 'session',
  'PUT /settings/message-retention-days': 'session',
  'GET /settings/customs-sync-status': 'session',
  'GET /settings/guest-access-token': 'session',
  'GET /settings/kiosk-access-token': 'session',
  'GET /settings/customs-self-declaration-emails': 'session',
  'PUT /settings/customs-self-declaration-emails/:email': 'session',
  'DELETE /settings/customs-self-declaration-emails/:email': 'session',
  'GET /settings/invoice-recipients': 'session',
  'PUT /settings/invoice-recipients/:name': 'session',
  'DELETE /settings/invoice-recipients/:name': 'session',
  'PUT /settings/invoice-recipients/:name/emails/:email': 'session',
  'DELETE /settings/invoice-recipients/:name/emails/:email': 'session',
  'GET /settings/club-aircraft': 'session',
  'PUT /settings/club-aircraft/:registration': 'session',
  'DELETE /settings/club-aircraft/:registration': 'session',
  'GET /settings/home-base-aircraft': 'session',
  'PUT /settings/home-base-aircraft/:registration': 'session',
  'DELETE /settings/home-base-aircraft/:registration': 'session',
  // functions/referenceData
  'GET /aircraft-register': 'session',
  'GET /aerodromes': 'session',
  'GET /aerodromes/:icao': 'session',
  // functions/messages, functions/aerodromeStatus
  'GET /messages': 'session',
  'POST /messages': 'session',
  'DELETE /messages/:key': 'session',
  'GET /aerodrome/status/history': 'session',
  'POST /aerodrome/status/history': 'session',
  // functions/account
  'GET /users/me/session': 'session',
  'GET /users/me/profile': 'session',
  'PATCH /users/me/profile': 'session',
  'POST /users/me/profile/privacy-policy-acceptance': 'session',
  'POST /users/me/profile/aircrafts': 'session',
  'PUT /users/me/profile/aircrafts/:immatriculation': 'session',
  'DELETE /users/me/profile/aircrafts/:immatriculation': 'session',
  'GET /users/me/passkeys': 'session',
  // functions/reports
  'GET /reports/airstat': 'session',
  'GET /reports/landings/arrivals': 'session',
  'GET /reports/invoices/arrivals': 'session',
  // API keys and the report API (functions/api)
  'GET /v1/api-keys': 'session',
  'POST /v1/api-keys': 'session',
  'DELETE /v1/api-keys/:id': 'session',
  'GET /v1/reports/airstat': 'apiKey',
  // functions/movements
  'POST /app/movements/:type': 'session',
  'PATCH /app/movements/:type/:key': 'session',
  'GET /app/movements': 'session',
  'GET /app/movements/:type/:key': 'session',
  'DELETE /app/movements/:type/:key': 'session',
  'GET /app/movements/list': 'session',
  'GET /app/movements/version': 'session',
  'GET /app/movements/frequent-aerodromes': 'session',
  'GET /app/movements/counterpart': 'session',
  'GET /app/movements/arrivals/:key/payment': 'session',
  'POST /app/movements/arrivals/:key/payment': 'session',
  'GET /app/movements/arrivals/:key/payment/:paymentId': 'session',
  'POST /app/movements/arrivals/:key/payment/:paymentId/cancel': 'session',
  // functions/pilotApp
  'GET /app/config': 'public',
  'GET /app/profile': 'session',
  'PUT /app/profile': 'session',
  // functions/ppr/pilotAppRoutes.js
  'GET /app/ppr/requests': 'session',
  'GET /app/ppr/closures': 'session',
  'POST /app/ppr/requests': 'session',
  'DELETE /app/ppr/requests/:key': 'session',
  // functions/centralSignIn
  'POST /auth/central': 'issuer',
  'POST /auth/central/token': 'issuer',
  'POST /auth/central/profile': 'session',
  // the sign-out of an instance session (FA4)
  'POST /auth/session/sign-out': 'signOut',
  // functions/movementDetections (api and operator check)
  'POST /v1/movement-detections/:date/actions': 'session',
  'PUT /v1/movement-detections/:date/:source': 'apiKey',
  'GET /app/movement-detections/days/:date': 'session',
  'GET /app/movement-detections/days/:date/version': 'session',
  'GET /app/movement-detections/days/:date/rows/:rowId': 'session',
  'GET /app/movement-detections/days/:date/link-candidates': 'session',
  'GET /app/movement-detections/pilot-hints': 'session',
});

const PARAMS = Object.freeze({
  key: '-Nx1AbCdEf', type: 'departures', email: 'someone%40example.com', name: 'recipient',
  registration: 'HBABC', immatriculation: 'HBABC', id: 'key1', icao: 'LSPL', date: '2026-11-20',
  source: 'adsb', rowId: 'row1', paymentId: 'pay1',
});

const urlOf = path => path.replace(/:(\w+)/g, (_, name) => {
  if (!(name in PARAMS)) {
    throw new Error(`no value for the route parameter :${name} (add it to PARAMS)`);
  }
  return PARAMS[name];
});

const firstPath = path => (Array.isArray(path) ? path[0] : path);
const methodsOf = route => Object.keys(route.methods).filter(method => method !== 'options' && method !== '_all');

// "METHOD /path" of every route of `app`, those of the PPR routers under /ppr
function registeredRoutes(app, routers) {
  const names = [];
  const add = (prefix, stack) => stack.forEach((layer) => {
    if (layer.route) {
      methodsOf(layer.route).forEach(method => names.push(`${method.toUpperCase()} ${prefix}${firstPath(layer.route.path)}`));
    } else if (routers.includes(layer.handle)) {
      add('/ppr', layer.handle.stack);
    } else if (layer.handle && Array.isArray(layer.handle.stack)) {
      // A router nobody decided on: its routes cannot be pinned
      names.push(`ROUTER ${layer.name}`);
    }
  });
  add('', app.router.stack);
  return [...new Set(names)];
}

// Only the test servers on this machine: no route may reach the internet
// (the customs app, the central login, a payment provider).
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
  describe('api under firebaseAuth: false: no route uses Firebase Authentication', () => {
    let consoleSpies;

    beforeEach(() => {
      jest.clearAllMocks();
      consoleSpies = ['log', 'info', 'warn', 'error'].map(level => jest.spyOn(console, level).mockImplementation(() => undefined));
    });

    afterEach(() => consoleSpies.forEach(spy => spy.mockRestore()));

    const allLogged = () => [
      ...loggedTexts(logger.error, logger.warn, logger.info, logger.log, logger.debug, logger.write),
      ...loggedTexts(...consoleSpies),
    ];
    const loggedSecrets = token => leaksOf(token, allLogged());
    // Log lines that name a personal session's address or its e-mail key
    // (its uid): personal uids are logged as a pseudonym (loggableUid)
    const loggedAddresses = emails => allLogged().filter(text => emails.some(email => (
      text.includes(email) || text.includes(email.replace(/\./g, '%2E'))
    )));

    describe('the composition of functions/api/index.js', () => {
      let poisoned;
      let db;
      let api;
      let server;
      let sessions;
      let touchedWhileRegistering;

      beforeAll(async () => {
        poisoned = poisonedAuth();
        db = createMemoryDb({ admins: { [ADMIN_KEY]: true }, settings: SHARED_TOKEN_SETTINGS });
        jest.isolateModules(() => {
          require('../projectConfig').loadProjectConfig.mockReturnValue(CONFIG);
          require('firebase-admin/auth').getAuth.mockImplementation(poisoned.auth);
          require('firebase-admin/database').getDatabase.mockReturnValue(db);
          const pprRouters = jest.spyOn(require('../ppr/routes'), 'createPprRouter');
          const publicPprRouters = jest.spyOn(require('../ppr/publicRoutes'), 'createPublicPprRouter');
          api = require('./index');
          api.routers = [...publicPprRouters.mock.results, ...pprRouters.mock.results].map(result => result.value);
        });
        touchedWhileRegistering = [...poisoned.touched];
        server = await listen(api);
        const store = createRtdbSessionStore({ db: () => db });
        const issue = request => issueTestSession({ store, now: Date.now, request });
        sessions = {
          admin: (await issue(personalRequest(ADMIN_EMAIL))).token,
          pilot: (await issue(personalRequest(PERSONAL_EMAIL))).token,
          guest: (await issue(GUEST_REQUEST)).token,
          kiosk: (await issue(KIOSK_REQUEST)).token,
        };
      });

      afterAll(() => server && server.close());

      beforeEach(() => {
        require('firebase-admin/database').getDatabase.mockReturnValue(db);
        // Each case on its own: what an earlier case touched is reported there
        poisoned.touched.length = 0;
      });

      const routes = () => registeredRoutes(api, api.routers);

      it('registers exactly the routes decided on here', () => {
        const registered = routes();
        const unpinned = registered.filter(name => !(name in ROUTES));
        const gone = Object.keys(ROUTES).filter(name => !registered.includes(name));

        expect({ unpinned, gone }).toEqual({ unpinned: [], gone: [] });
      });

      it('has a value for every route parameter', () => {
        Object.keys(ROUTES).forEach(name => expect(() => urlOf(name)).not.toThrow());
      });

      it('created no Auth while registering', () => {
        expect(touchedWhileRegistering).toEqual([]);
      });

      const request = async (name, token) => {
        const [method, path] = name.split(' ');
        const hasBody = ['POST', 'PUT', 'PATCH'].includes(method);
        const response = await server.request(urlOf(path), {
          method,
          headers: {
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(hasBody ? { body: '{}' } : {}),
        });
        return { status: response.status, text: await response.text() };
      };

      const authenticated = () => Object.keys(ROUTES).filter(name => ['session', 'apiKey'].includes(ROUTES[name]));

      it.each(['admin', 'guest', 'kiosk'])('lets the %s session in on every authenticated route', async (who) => {
        const refused = [];
        for (const name of authenticated()) {
          const { status, text } = await request(name, sessions[who]);
          if (status === 401) {
            refused.push(`${name}: ${text.slice(0, 120)}`);
          }
          expect(leaksOf(sessions[who], [text])).toEqual([]);
        }

        expect(refused).toEqual([]);
        expect(poisoned.touched).toEqual([]);
        expect(loggedSecrets(sessions[who])).toEqual([]);
      });

      it.each(['admin', 'pilot'])('logs the %s\'s address and its key on no route', async (who) => {
        for (const name of authenticated()) {
          await request(name, sessions[who]);
        }

        expect(loggedAddresses([ADMIN_EMAIL, PERSONAL_EMAIL])).toEqual([]);
        expect([ADMIN_KEY, PERSONAL_KEY].every(key => key.includes('%2E'))).toBe(true);
      });

      it('refuses a Firebase ID token on every authenticated route without asking Firebase', async () => {
        const accepted = [];
        for (const name of authenticated()) {
          const { status } = await request(name, FIREBASE_ID_TOKEN);
          if (status !== 401) {
            accepted.push(`${name}: ${status}`);
          }
        }

        expect(accepted).toEqual([]);
        expect(poisoned.touched).toEqual([]);
      });

      it.each([
        ['a token of the central login', LOGIN_TOKEN],
        ['no token', undefined],
      ])('never touches Firebase Authentication with %s, on any route', async (_, token) => {
        // Since FA4 also the sign-ins and the sign-out
        for (const name of Object.keys(ROUTES)) {
          await request(name, token);
        }

        expect(poisoned.touched).toEqual([]);
      });

      it('lets the admin\'s session past the admin checks of fbAdminAuth and appAuth', async () => {
        const adminOnly = [
          'GET /settings/read-access', 'GET /messages', 'GET /aerodrome/status/history', 'GET /v1/api-keys',
          'GET /ppr/settings', 'GET /customs/invoices', 'GET /app/movement-detections/pilot-hints',
        ];
        const refused = [];
        for (const name of adminOnly) {
          const { status, text } = await request(name, sessions.admin);
          if (status === 401 || status === 403) {
            refused.push(`${name}: ${status} ${text.slice(0, 120)}`);
          }
        }

        expect(refused).toEqual([]);
      });

      it('keeps the shared sessions out where today\'s guest and kiosk are kept out', async () => {
        for (const who of ['guest', 'kiosk']) {
          for (const name of ['GET /customs/invoices', 'POST /customs/prepopulated-forms', 'GET /ppr/requests', 'GET /messages']) {
            expect([name, who, (await request(name, sessions[who])).status]).toEqual([name, who, 403]);
          }
        }
      });
    });

    describe('each route module with the options of its registration', () => {
      const T0 = Date.parse('2026-11-20T08:00:00.000Z');
      let poisoned;
      let db;
      let sessions;
      let tokens;

      const loginTokens = {
        isLoginToken: token => typeof token === 'string' && token.startsWith('login.'),
        verify: async () => ({
          sub: 'sub-1', email: ADMIN_EMAIL, scopes: ['movements:write', 'movements:read', 'profile:read', 'profile:write'],
        }),
      };

      beforeEach(async () => {
        poisoned = poisonedAuth();
        db = createMemoryDb({
          admins: { [ADMIN_KEY]: true },
          profiles: { [ADMIN_KEY]: { firstname: 'Ada', lastname: 'Admin' } },
        });
        require('firebase-admin/auth').getAuth.mockImplementation(poisoned.auth);
        require('firebase-admin/database').getDatabase.mockReturnValue(db);
        sessions = createMemorySessionStore({ accessTokens: SHARED_ACCESS_TOKENS });
        const issue = request => issueTestSession({ store: sessions, now: () => T0, request });
        tokens = {
          admin: (await issue(personalRequest(ADMIN_EMAIL))).token,
          guest: (await issue(GUEST_REQUEST)).token,
        };
      });

      const options = () => ({ auth: poisoned.auth, db: () => db, authMode: 'session', sessions, now: () => T0 });

      // [module, register(app), request "METHOD /url", credential]
      const MODULES = [
        ['referenceData', app => require('../referenceData').registerReferenceDataRoutes(app, options()), 'GET /aerodromes', 'admin'],
        ['settings', app => require('../settings').registerSettingsRoutes(app, options()), 'GET /settings/read-access', 'admin'],
        ['messages', app => require('../messages').registerMessageRoutes(app, options()), 'GET /messages', 'admin'],
        ['aerodromeStatus', app => require('../aerodromeStatus').registerAerodromeStatusRoutes(app, options()),
          'GET /aerodrome/status/history', 'admin'],
        ['account', app => require('../account').registerAccountRoutes(app, CONFIG, options()), 'GET /users/me/session', 'admin'],
        ['account (guest)', app => require('../account').registerAccountRoutes(app, CONFIG, options()), 'GET /users/me/session', 'guest'],
        ['reports', app => require('../reports').registerReportDataRoutes(app, CONFIG, options()),
          'GET /reports/landings/arrivals?year=2026&month=11', 'admin'],
        ['movements (web app only)', app => require('../movements').registerMovementRoutes(app, CONFIG, { ...options(), loginTokens }),
          'DELETE /app/movements/departures/-Nx1AbCdEf', 'admin'],
        ['movements (list)', app => require('../movements').registerMovementRoutes(app, CONFIG, { ...options(), loginTokens }),
          'GET /app/movements/list', 'admin'],
        ['movements (central login)', app => require('../movements').registerMovementRoutes(app, CONFIG, { ...options(), loginTokens }),
          'GET /app/movements?from=2026-11-20T00:00:00.000Z&to=2026-11-20T23:59:59.999Z', 'login'],
        ['movements (payment, central login)', app => require('../movements').registerMovementRoutes(app, CONFIG, { ...options(), loginTokens }),
          'GET /app/movements/arrivals/-Nx1AbCdEf/payment', 'login'],
        ['pilotApp', app => require('../pilotApp').registerPilotAppRoutes(app, CONFIG, { ...options(), loginTokens }),
          'GET /app/profile', 'admin'],
        ['pilotApp (central login)', app => require('../pilotApp').registerPilotAppRoutes(app, CONFIG, { ...options(), loginTokens }),
          'GET /app/profile', 'login'],
        ['operatorCheck', app => require('../movementDetections').registerOperatorCheckRoutes(app, CONFIG, options()),
          'GET /app/movement-detections/pilot-hints', 'admin'],
        ['centralSignIn (profile)', app => require('../centralSignIn').registerCentralSignInRoutes(app, CONFIG, options()),
          'POST /auth/central/profile', 'admin'],
      ];

      it.each(MODULES)('%s: authenticates without Firebase', async (_, register, call, who) => {
        const app = express();
        register(app);
        const server = await listen(app);
        try {
          const [method, url] = call.split(' ');
          const token = who === 'login' ? LOGIN_TOKEN : tokens[who];
          const response = await server.request(url, {
            method,
            headers: {
              Authorization: `Bearer ${token}`,
              ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
            },
            ...(method === 'POST' ? { body: '{}' } : {}),
          });
          const text = await response.text();

          expect([call, response.status]).not.toEqual([call, 401]);
          expect(text).not.toContain('admin-required');
          expect(poisoned.touched).toEqual([]);
          expect(leaksOf(token, [text])).toEqual([]);
        } finally {
          await server.close();
        }
      });

      it('pilotApp: answers the central login caller the profile of its e-mail key', async () => {
        const app = express();
        require('../pilotApp').registerPilotAppRoutes(app, CONFIG, { ...options(), loginTokens });
        const server = await listen(app);
        try {
          const response = await server.request('/app/profile', { headers: { Authorization: `Bearer ${LOGIN_TOKEN}` } });

          expect(response.status).toBe(200);
          expect(JSON.stringify(await response.json())).toContain('Ada');
          expect(poisoned.touched).toEqual([]);
        } finally {
          await server.close();
        }
      });
    });
  });
});
