/** @jest-environment node */
// The options each loaded index.js passed to onRequest, in load order.
const mockOnRequestOptions = [];
jest.mock('firebase-functions/v2/https', () => ({
  onRequest: (options, app) => {
    mockOnRequestOptions.push(options);
    return app;
  },
}));
jest.mock('../projectConfig', () => ({
  loadProjectConfig: jest.fn(),
  readDeployedFeatures: jest.fn(() => ({ movementDetectionEnabled: false })),
}));
// The composition's createFbAuth hands out these mocks (and the mode it
// was asked for), so the routes can be checked for them.
jest.mock('./fbAuth', () => {
  const middlewares = {
    fbAuth: jest.fn(),
    fbAdminAuth: jest.fn((req, res, next) => next()),
    fbAuthExcludingShared: jest.fn(),
    fbAdminOrReadAccessAuth: jest.fn(),
  };
  return { ...middlewares, createFbAuth: jest.fn(({ authMode }) => ({ authMode, ...middlewares })) };
});
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));
jest.mock('../ppr/enabled', () => ({
  isPprEnabled: jest.fn(),
}));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/app', () => ({ getApp: jest.fn() }));

const { createMemoryDb } = require('../apiKeys/testing/memoryDb');
const { listen } = require('./http/testing/listen');

const routeLayers = app => app.router.stack.filter(layer => layer.route);

const fs = require('fs');
const path = require('path');

// The source files of the functions, without dependencies, coverage
// output and specs.
function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return ['node_modules', 'coverage'].includes(entry.name) || entry.name.startsWith('.')
        ? []
        : sourceFiles(file);
    }
    return entry.name.endsWith('.js') && !entry.name.endsWith('.spec.js') ? [file] : [];
  });
}

// The text between the parenthesis at `open` and its closing partner.
function argumentAt(source, open) {
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '(') depth += 1;
    if (source[i] === ')') {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i).trim();
    }
  }
  return source.slice(open + 1).trim();
}

// What in `source` may give every function a timeout above 60 s: a
// setGlobalOptions call with a longer timeoutSeconds, or one whose options
// cannot be read from the source (a variable, a spread, a computed
// timeout), or setGlobalOptions under another name.
function globalTimeoutProblems(source) {
  const problems = [];
  if (/setGlobalOptions\s*:/.test(source)) {
    problems.push('renamed setGlobalOptions');
  }
  for (const call of source.matchAll(/setGlobalOptions\s*\(/g)) {
    const options = argumentAt(source, call.index + call[0].length - 1);
    if (!options.startsWith('{')) {
      problems.push(`not an object literal: ${options}`);
    } else if (options.includes('...')) {
      problems.push(`not checkable: ${options}`);
    } else if (/timeoutSeconds/.test(options)) {
      const literal = options.match(/timeoutSeconds\s*:\s*(\d+)\s*[,}]/);
      if (!literal) {
        problems.push(`not checkable: ${options}`);
      } else if (Number(literal[1]) > 60) {
        problems.push(`timeoutSeconds ${literal[1]}`);
      }
    }
  }
  return problems;
}

// `realAdminAuth`: the routes get the real fbAdminAuth (token check with
// getAuth, /admins/<uid> with getDatabase) instead of the pass-through mock.
// `spyMovementRoutes`: registerMovementRoutes of the movements module is
// spied on (calling through) before index.js loads; index.js calls it
// through the module object, so the spy sees how it is called.
function loadApi(projectConfig, {
  pprEnabled = false, realAdminAuth = false, spyMovementRoutes = false,
  deployedFeatures = { movementDetectionEnabled: false },
} = {}) {
  let loaded;
  jest.isolateModules(() => {
    require('../projectConfig').loadProjectConfig.mockReturnValue(projectConfig);
    require('../projectConfig').readDeployedFeatures.mockReturnValue(deployedFeatures);
    require('../ppr/enabled').isPprEnabled.mockReturnValue(pprEnabled);
    if (realAdminAuth) {
      require('./fbAuth').fbAdminAuth.mockImplementation(jest.requireActual('./fbAuth').fbAdminAuth);
    }
    const registerMovementRoutes = spyMovementRoutes
      ? jest.spyOn(require('../movements'), 'registerMovementRoutes')
      : undefined;
    // The routers index.js makes (undefined where it makes none)
    const pprRouters = jest.spyOn(require('../ppr/routes'), 'createPprRouter');
    const publicPprRouters = jest.spyOn(require('../ppr/publicRoutes'), 'createPublicPprRouter');
    const api = require('./index');
    loaded = {
      createFbAuth: require('./fbAuth').createFbAuth,
      loadProjectConfig: require('../projectConfig').loadProjectConfig,
      registerMovementRoutes,
      api,
      fbAdminAuth: require('./fbAuth').fbAdminAuth,
      fbAuthExcludingShared: require('./fbAuth').fbAuthExcludingShared,
      getDatabase: require('firebase-admin/database').getDatabase,
      getAuth: require('firebase-admin/auth').getAuth,
      pprRoutes: pprRouters.mock.results.length > 0 ? pprRouters.mock.results[0].value : undefined,
      publicPprRoutes: publicPprRouters.mock.results.length > 0 ? publicPprRouters.mock.results[0].value : undefined,
    };
  });
  return loaded;
}

// The movement list of the app, its version and the frequent aerodromes.
const LIST_ROUTES = [
  [['get'], ['/app/movements/list', '/api/app/movements/list']],
  [['get'], ['/app/movements/version', '/api/app/movements/version']],
  [['get'], ['/app/movements/frequent-aerodromes', '/api/app/movements/frequent-aerodromes']],
];

// Paying the landing fee of an arrival: the options and the choice, and
// for the web app the status and the cancel of a card payment.
const PAYMENT_PATHS = ['/app/movements/arrivals/:key/payment', '/api/app/movements/arrivals/:key/payment'];
const PAYMENT_STATUS_PATHS = [
  '/app/movements/arrivals/:key/payment/:paymentId', '/api/app/movements/arrivals/:key/payment/:paymentId',
];
const PAYMENT_CANCEL_PATHS = [
  '/app/movements/arrivals/:key/payment/:paymentId/cancel', '/api/app/movements/arrivals/:key/payment/:paymentId/cancel',
];
const PAYMENT_ROUTES = [
  [['get'], PAYMENT_PATHS],
  [['post'], PAYMENT_PATHS],
  [['get'], PAYMENT_STATUS_PATHS],
  [['post'], PAYMENT_CANCEL_PATHS],
];

const findRoute = (api, path) => routeLayers(api).find(layer => layer.route.path.includes(path));

const pprLayer = ({ api, pprRoutes }) => api.router.stack.find(layer => layer.handle === pprRoutes);
const publicPprIndex = ({ api, publicPprRoutes }) => api.router.stack.findIndex(layer => layer.handle === publicPprRoutes);
const corsIndex = ({ api }) => api.router.stack.findIndex(layer => layer.name === 'corsMiddleware');

describe('functions', () => {
  describe('api', () => {
    // The web app gives up on a movement save after 70 s
    // (SAVE_TIMEOUT_MS in src/modules/movements/remoteApi.ts) and then
    // tells the user that the function has ended and only its answer was
    // lost. That holds only while this function stops first: the default
    // timeout of a v2 HTTPS function is 60 s. A longer timeout, set here or
    // for all functions with setGlobalOptions, needs a longer client
    // deadline.
    describe('runs at most 60 seconds, less than the web app waits for a save', () => {
      it('sets no longer timeout of its own', () => {
        mockOnRequestOptions.length = 0;
        loadApi({ reportApiEnabled: false });

        expect(mockOnRequestOptions).toHaveLength(1);
        expect(mockOnRequestOptions[0]).toMatchObject({ region: 'europe-west1' });
        const { timeoutSeconds } = mockOnRequestOptions[0];
        if (timeoutSeconds !== undefined) {
          expect(timeoutSeconds).toBeLessThanOrEqual(60);
        }
      });

      it('finds global timeouts that are longer or cannot be checked', () => {
        expect(globalTimeoutProblems('setGlobalOptions({ region: "europe-west1" });')).toEqual([]);
        expect(globalTimeoutProblems('setGlobalOptions({ timeoutSeconds: 60 });')).toEqual([]);
        expect(globalTimeoutProblems('v2.setGlobalOptions({ memory: "1GiB", timeoutSeconds: 120 });'))
          .toEqual(['timeoutSeconds 120']);
        expect(globalTimeoutProblems('setGlobalOptions(OPTIONS);')).toEqual(['not an object literal: OPTIONS']);
        expect(globalTimeoutProblems('setGlobalOptions({ ...defaults, region: "x" });'))
          .toEqual(['not checkable: { ...defaults, region: "x" }']);
        expect(globalTimeoutProblems('setGlobalOptions({ timeoutSeconds: LONG });'))
          .toEqual(['not checkable: { timeoutSeconds: LONG }']);
        expect(globalTimeoutProblems('const { setGlobalOptions: setOptions } = require("firebase-functions/v2");'))
          .toEqual(['renamed setGlobalOptions']);
        expect(globalTimeoutProblems('const { onRequest } = require("firebase-functions/v2/https");')).toEqual([]);
      });

      it('is not given a longer timeout by setGlobalOptions anywhere in the functions', () => {
        const problems = sourceFiles(path.join(__dirname, '..'))
          .flatMap(file => globalTimeoutProblems(fs.readFileSync(file, 'utf8'))
            .map(problem => `${path.relative(path.join(__dirname, '..'), file)}: ${problem}`));

        expect(problems).toEqual([]);
      });
    });

    it('has no PPR routes for aerodromes without PPR', () => {
      const loaded = loadApi({ reportApiEnabled: false });

      expect(pprLayer(loaded)).toBeUndefined();
      expect(publicPprIndex(loaded)).toBe(-1);
    });

    it('serves the PPR routes without login on /ppr only, ahead of the permissive CORS', () => {
      const loaded = loadApi({ reportApiEnabled: false }, { pprEnabled: true });
      const index = publicPprIndex(loaded);
      const layer = loaded.api.router.stack[index];

      expect(index).toBeGreaterThanOrEqual(0);
      // Otherwise the permissive CORS would answer their preflights
      expect(index).toBeLessThan(corsIndex(loaded));
      expect(layer.match('/ppr/status/-NxAbC_12')).toBe(true);
      // Not through Firebase Hosting, whose CDN hides the client's address
      expect(layer.match('/api/ppr/status/-NxAbC_12')).toBe(false);
    });

    it('keeps the PPR routes with login behind the permissive CORS', () => {
      const loaded = loadApi({ reportApiEnabled: false }, { pprEnabled: true });

      expect(loaded.api.router.stack.indexOf(pprLayer(loaded))).toBeGreaterThan(corsIndex(loaded));
    });

    it('serves the PPR routes on /ppr and /api/ppr for aerodromes with PPR', () => {
      const layer = pprLayer(loadApi({ reportApiEnabled: false }, { pprEnabled: true }));

      expect(layer).toBeDefined();
      expect(layer.match('/ppr/requests')).toBe(true);
      expect(layer.match('/api/ppr/requests')).toBe(true);
      expect(layer.match('/aerodrome/status')).toBe(false);
    });

    it('serves the pilot app\'s PPR routes only with PPR and the central login', () => {
      const centralLogin = {
        issuer: 'https://app.example.ch', jwksUri: 'https://app.example.ch/oidc/jwks', audience: 'flightbox-lsxy-test',
      };
      const project = { reportApiEnabled: false, firebaseProjectId: 'lsxy-test' };
      const has = (config, pprEnabled) => Boolean(findRoute(loadApi(config, { pprEnabled }).api, '/api/app/ppr/requests'));

      expect(has({ ...project, centralLogin }, true)).toBe(true);
      expect(has({ ...project, centralLogin }, false)).toBe(false);
      expect(has(project, true)).toBe(false);
    });

    it('serves the public aerodrome status on the v1 and the unversioned paths', async () => {
      const { api, getDatabase } = loadApi({ reportApiEnabled: false });
      const layer = findRoute(api, '/api/v1/aerodrome/status');

      expect(layer.route.path).toEqual(expect.arrayContaining([
        '/v1/aerodrome/status', '/api/v1/aerodrome/status', '/aerodrome/status', '/api/aerodrome/status',
      ]));
      expect(layer.route.methods).toEqual({ get: true });
      expect(layer.route.stack).toHaveLength(1);

      const statuses = { s1: { status: 'open', timestamp: Date.UTC(2026, 9, 4, 7), by: 'Hans Meier', details: 'Offen' } };
      const query = { orderByChild: () => query, limitToLast: () => query, once: async () => ({ val: () => statuses }) };
      getDatabase.mockReturnValue({ ref: () => query });
      const res = { setHeader: jest.fn(), send: jest.fn() };
      await layer.route.stack[0].handle({}, res);

      expect(res.send).toHaveBeenCalledWith({
        status: 'open', last_update_date: '2026-10-04T07:00:00.000Z', last_update_by: 'Hans Meier', message: 'Offen',
      });
    });

    describe('customs data of the invoices report', () => {
      const CUSTOMS = { accessToken: 'customs-token', baseUrl: 'https://customs.example.com', aerodrome: 'LSZT' };
      const ROUTES = [['invoices', 'invoices'], ['checkouts', 'checkouts']];

      let fetchBefore;

      beforeEach(() => {
        fetchBefore = global.fetch;
        global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ invoices: [], checkouts: [] }) }));
        jest.spyOn(console, 'error').mockImplementation(() => undefined);
      });

      afterEach(() => {
        global.fetch = fetchBefore;
        console.error.mockRestore();
      });

      // Runs the route's whole chain like Express: each handler runs only
      // when the one before called next. `adminAuth` stands in for
      // fbAdminAuth (by default an admin with the given uid).
      const callRoute = async (endpoint, query, { uid = 'admin-uid', adminAuth } = {}) => {
        const loaded = loadApi({ reportApiEnabled: false });
        loaded.getDatabase.mockReturnValue(createMemoryDb({ settings: { customsDeclarationApp: CUSTOMS } }));
        loaded.fbAdminAuth.mockImplementation(adminAuth || ((req, res, next) => {
          req.fbUserId = uid;
          next();
        }));
        const layer = findRoute(loaded.api, `/api/customs/${endpoint}`);
        const headers = {};
        const res = {
          status: jest.fn(() => res),
          send: jest.fn(() => res),
          set: jest.fn((name, value) => {
            headers[name.toLowerCase()] = value;
            return res;
          }),
        };
        const req = { query };
        for (const { handle } of layer.route.stack) {
          let proceed = false;
          await handle(req, res, () => {
            proceed = true;
          });
          if (!proceed) {
            break;
          }
        }
        return { layer, res, headers, fbAdminAuth: loaded.fbAdminAuth };
      };

      it.each(ROUTES)('serves the customs %s to admins only', async endpoint => {
        const { layer, fbAdminAuth } = await callRoute(endpoint, { year: '2026', month: '3' });

        expect(layer.route.path).toEqual([`/customs/${endpoint}`, `/api/customs/${endpoint}`]);
        expect(layer.route.stack.map(({ handle }) => handle)).toContain(fbAdminAuth);
      });

      it.each(ROUTES)('marks the customs %s as not cacheable when it serves them', async endpoint => {
        const { res, headers } = await callRoute(endpoint, { year: '2026', month: '3' });

        expect(res.status).toHaveBeenCalledWith(200);
        expect(headers['cache-control']).toBe('no-store');
      });

      it.each(ROUTES)('marks the refusal of an invalid query for the customs %s as not cacheable', async endpoint => {
        const { res, headers } = await callRoute(endpoint, { year: '2026', month: '13' });

        expect(res.status).toHaveBeenCalledWith(400);
        expect(headers['cache-control']).toBe('no-store');
      });

      it.each(ROUTES)('marks the refusal of a non-admin for the customs %s as not cacheable', async endpoint => {
        const refuse = (req, res) => {
          res.status(403).send('Forbidden: Admins only');
        };
        const { res, headers } = await callRoute(endpoint, { year: '2026', month: '3' }, { adminAuth: refuse });

        expect(res.status).toHaveBeenCalledWith(403);
        expect(headers['cache-control']).toBe('no-store');
        expect(global.fetch).not.toHaveBeenCalled();
      });

      it.each([
        ['guest', 'invoices'], ['guest', 'checkouts'], ['kiosk', 'invoices'], ['kiosk', 'checkouts'],
      ])('refuses the shared %s session the customs %s even with an admin entry', async (uid, endpoint) => {
        // An invalid query too: the shared session learns nothing about it
        for (const query of [{ year: '2026', month: '3' }, { year: '2026', month: '13' }]) {
          const { res, headers } = await callRoute(endpoint, query, { uid });

          expect(res.status).toHaveBeenCalledWith(403);
          expect(res.send).toHaveBeenCalledWith('Forbidden: Admins only');
          expect(headers['cache-control']).toBe('no-store');
        }
        expect(global.fetch).not.toHaveBeenCalled();
      });

      it.each(ROUTES)('asks the customs app for the %s of the validated month', async endpoint => {
        const { res } = await callRoute(endpoint, { year: '2026', month: '03' });

        expect(res.status).toHaveBeenCalledWith(200);
        expect(global.fetch).toHaveBeenCalledTimes(1);
        expect(global.fetch.mock.calls[0][0])
          .toBe(`https://customs.example.com/api/${endpoint}?ad=LSZT&year=2026&month=3`);
      });

      it.each([
        ['a second aerodrome in the month', { year: '2026', month: '1&ad=LSXY' }],
        ['a fragment in the month', { year: '2026', month: '1#' }],
        ['a repeated month', { year: '2026', month: ['1', '2'] }],
        ['a year outside the bounds', { year: '1999', month: '1' }],
        ['a month outside the bounds', { year: '2026', month: '13' }],
        ['no month', { year: '2026' }],
        ['an unknown parameter', { year: '2026', month: '1', ad: 'LSXY' }],
      ])('answers 400 for %s without calling the customs app', async (_, query) => {
        for (const [endpoint] of ROUTES) {
          const { res } = await callRoute(endpoint, query);

          expect(res.status).toHaveBeenCalledWith(400);
          expect(res.send).toHaveBeenCalledWith({ error: 'Invalid query' });
        }
        expect(global.fetch).not.toHaveBeenCalled();
      });
    });

    describe('customs prepopulated form', () => {
      const { loadVariant } = require('../movements/domain/testing/projectPolicies');
      const { serverConfig } = loadVariant('lsze');
      const DEPARTURE = {
        createdBy: 'pilot@example.com', dateTime: '2026-06-16T10:00:00.000Z', immatriculation: 'HBABC',
        location: 'LSZH', mtow: 1000, aircraftCategory: 'Flugzeug', duration: '01:30', email: 'pilot@example.com',
      };

      beforeEach(() => {
        jest.spyOn(console, 'info').mockImplementation(() => undefined);
        jest.spyOn(console, 'error').mockImplementation(() => undefined);
      });

      afterEach(() => {
        console.info.mockRestore();
        console.error.mockRestore();
      });

      const callRoute = async ({ api, getDatabase }, db, req) => {
        getDatabase.mockReturnValue(db);
        const layer = findRoute(api, '/api/customs/prepopulated-forms');
        const res = { status: jest.fn(() => res), send: jest.fn(() => res) };
        const stack = layer.route.stack;
        await stack[stack.length - 1].handle(req, res, jest.fn());
        return res;
      };

      it('serves the customs prepopulated form to users that are not guest or kiosk', () => {
        const { api, fbAuthExcludingShared } = loadApi({ ...serverConfig, reportApiEnabled: false });
        const layer = findRoute(api, '/api/customs/prepopulated-forms');

        expect(layer.route.methods).toEqual({ post: true });
        expect(layer.route.path).toEqual(['/customs/prepopulated-forms', '/api/customs/prepopulated-forms']);
        expect(layer.route.stack[0].handle).toBe(fbAuthExcludingShared);
        expect(layer.route.stack).toHaveLength(2);
      });

      it('builds the form of another pilot\'s movement for nobody (404)', async () => {
        const loaded = loadApi({ ...serverConfig, reportApiEnabled: false });
        const db = createMemoryDb({ departures: { k1: DEPARTURE } });

        const res = await callRoute(loaded, db, {
          body: { movementType: 'departure', movementKey: 'k1' }, fbUserId: 'other-uid', fbUserEmail: 'other@example.com',
        });

        expect(res.status).toHaveBeenCalledWith(404);
        expect(res.send).toHaveBeenCalledWith({ error: 'Movement not found' });
        expect(console.info).not.toHaveBeenCalled();
      });

      it('builds the form of the owner\'s movement (503 while customs is not configured)', async () => {
        const loaded = loadApi({ ...serverConfig, reportApiEnabled: false });
        const db = createMemoryDb({ departures: { k1: DEPARTURE } });

        const res = await callRoute(loaded, db, {
          body: { movementType: 'departure', movementKey: 'k1' }, fbUserId: 'pilot-uid', fbUserEmail: 'pilot@example.com',
          // As fbAuth sets it for a sign-in with an e-mail code
          fbUserEmailVerified: true,
        });

        expect(res.status).toHaveBeenCalledWith(503);
        expect(console.info).toHaveBeenCalledTimes(1);
      });
    });

    it('lists no invoice recipients per user: the payment options name them', () => {
      const { api } = loadApi({ reportApiEnabled: false });
      const paths = routeLayers(api).map(layer => layer.route.path).flat();

      expect(paths.filter(path => path.includes('users/me/invoice-recipients'))).toEqual([]);
    });

    it('has no report or API key routes for tenants without an API feature', () => {
      const { api } = loadApi({ reportApiEnabled: false });
      const paths = routeLayers(api).map(layer => layer.route.path).flat();

      expect(paths).toContain('/api/aerodrome/status');
      expect(paths.filter(path => path.includes('/v1/reports') || path.includes('api-keys'))).toEqual([]);
    });

    it('serves the airstat report to API keys and admins when the tenant enables it', async () => {
      const { api, fbAdminAuth } = loadApi({ reportApiEnabled: true, aerodrome: { ICAO: 'LSZE', runways: [] } });
      const layer = findRoute(api, '/api/v1/reports/airstat');

      expect(layer.route.path).toEqual(['/v1/reports/airstat', '/api/v1/reports/airstat']);
      expect(layer.route.methods).toEqual({ get: true });

      // A Firebase ID token goes to the admin check.
      const req = { headers: { authorization: 'Bearer eyJ.id.token' }, query: {} };
      const next = jest.fn();
      await layer.route.stack[0].handle(req, {}, next);
      expect(fbAdminAuth).toHaveBeenCalledWith(req, {}, next);
    });

    it('serves the movement writes, the period list, one movement, its delete, the list, its version, the frequent aerodromes and the landing fee payment on every project', () => {
      [
        { reportApiEnabled: false },
        { reportApiEnabled: true, aerodrome: { ICAO: 'LSZE', runways: [] } },
        { reportApiEnabled: false, loginForm: 'email' },
      ].forEach(config => {
        const { api } = loadApi(config);
        const movementLayers = routeLayers(api).filter(layer =>
          [].concat(layer.route.path).some(path => path.includes('/app/movements')));

        expect(movementLayers.map(layer => [Object.keys(layer.route.methods), layer.route.path])).toEqual([
          [['post'], ['/app/movements/:type', '/api/app/movements/:type']],
          [['patch'], ['/app/movements/:type/:key', '/api/app/movements/:type/:key']],
          [['get'], ['/app/movements', '/api/app/movements']],
          [['get'], ['/app/movements/:type/:key', '/api/app/movements/:type/:key']],
          [['delete'], ['/app/movements/:type/:key', '/api/app/movements/:type/:key']],
          ...LIST_ROUTES,
          ...PAYMENT_ROUTES,
        ]);
        // Writes: requestId, noStore, appAuth, requireScope, JSON body,
        // handler; the period list: requestId, noStore, appAuth,
        // requireScope, handler; one movement: requestId, appAuth,
        // requireScope, handler; its delete, the list, its version and the
        // frequent aerodromes: requestId, appAuth, handler. Payment:
        // requestId, noStore, appAuth, requireScope, (JSON body,) handler;
        // status and cancel: requestId, noStore, appAuth, handler.
        expect(movementLayers.map(layer => layer.route.stack.length)).toEqual([6, 6, 5, 4, 3, 3, 3, 3, 5, 6, 4, 4]);
        movementLayers.forEach(layer => expect(layer.route.stack[0].name).toBe('requestId'));
        [...movementLayers.slice(0, 3), ...movementLayers.slice(-4)]
          .forEach(layer => expect(layer.route.stack[1].name).toBe('noStore'));
      });
    });

    it('serves the list, its version and the frequent aerodromes once', () => {
      const { api } = loadApi({ reportApiEnabled: false });
      const listLayers = routeLayers(api).filter(layer =>
        LIST_ROUTES.some(([, paths]) => JSON.stringify(paths) === JSON.stringify(layer.route.path)));

      expect(listLayers.map(layer => [Object.keys(layer.route.methods), layer.route.path])).toEqual(LIST_ROUTES);
      expect(listLayers.map(layer => layer.route.stack.length)).toEqual([3, 3, 3]);
      listLayers.forEach(layer => expect(layer.route.stack[0].name).toBe('requestId'));
    });

    it.each([
      ['firebaseAuth: false', { firebaseAuth: false }, 'session'],
      ['firebaseAuth: true', { firebaseAuth: true }, 'firebase'],
      ['no firebaseAuth', {}, 'firebase'],
    ])('decides the mode once from %s and hands it, with one session store, to every module', (_, switchOf, mode) => {
      const loaded = loadApi({ reportApiEnabled: false, ...switchOf }, { spyMovementRoutes: true });

      expect(loaded.loadProjectConfig).toHaveBeenCalledTimes(1);
      expect(loaded.createFbAuth).toHaveBeenCalledTimes(1);
      const [{ authMode, sessions }] = loaded.createFbAuth.mock.calls[0];
      expect(authMode).toBe(mode);
      const [, , options] = loaded.registerMovementRoutes.mock.calls[0];
      expect(options.authMode).toBe(mode);
      expect(options.sessions).toBe(sessions);
    });

    it('decides session mode where the exports are those of session mode, though the config is not for this project', () => {
      // readDeployedFeatures (functions/index.js exports) says false,
      // loadProjectConfig the disabled defaults (another project's file)
      const loaded = loadApi(
        { reportApiEnabled: false, movementDetectionEnabled: false, firebaseAuth: true },
        { spyMovementRoutes: true, deployedFeatures: { movementDetectionEnabled: false, firebaseAuth: false } },
      );

      const [{ authMode, sessions }] = loaded.createFbAuth.mock.calls[0];
      expect(authMode).toBe('session');
      const [, , options] = loaded.registerMovementRoutes.mock.calls[0];
      expect(options.authMode).toBe('session');
      expect(options.sessions).toBe(sessions);
    });

    it('hands the movement routes a verifier for tokens of the central login only where the project sets centralLogin', () => {
      const centralLogin = { issuer: 'https://login.example.com', jwksUri: 'https://login.example.com/jwks', audience: 'flightbox-test' };

      const without = loadApi({ reportApiEnabled: false }, { spyMovementRoutes: true });
      expect(without.registerMovementRoutes).toHaveBeenCalledTimes(1);
      expect(without.registerMovementRoutes).toHaveBeenCalledWith(without.api, { reportApiEnabled: false }, {
        loginTokens: null, authMode: 'firebase', sessions: expect.any(Object),
      });

      const withLogin = loadApi({ reportApiEnabled: false, centralLogin }, { spyMovementRoutes: true });
      expect(withLogin.registerMovementRoutes).toHaveBeenCalledTimes(1);
      const [app, config, { loginTokens }] = withLogin.registerMovementRoutes.mock.calls[0];
      expect(app).toBe(withLogin.api);
      expect(config).toEqual({ reportApiEnabled: false, centralLogin });
      expect(loginTokens).toEqual(expect.objectContaining({ isLoginToken: expect.any(Function), verify: expect.any(Function) }));

      const { createLoginTokenVerifier } = require('./http/loginTokens');
      const { buildServerConfigFor } = require('../../tasks/generateServerConfig');
      const { DEPLOYED_PROJECTS } = require('../movements/domain/testing/deployedProjects');
      DEPLOYED_PROJECTS.forEach(([project, env]) => {
        const generated = buildServerConfigFor(project, env);
        const verifier = createLoginTokenVerifier(generated.centralLogin);
        expect([project, env, verifier === null]).toEqual([project, env, generated.centralLogin === undefined]);
      });
    });

    it('serves the movement writes exactly once with the generated config of every deployed project', () => {
      const { buildServerConfigFor } = require('../../tasks/generateServerConfig');
      const { DEPLOYED_PROJECTS } = require('../movements/domain/testing/deployedProjects');

      DEPLOYED_PROJECTS.forEach(([project, env]) => {
        const { api } = loadApi(buildServerConfigFor(project, env));
        const count = (method, path) => routeLayers(api).filter(layer => layer.route.methods[method] === true
          && [].concat(layer.route.path).includes(path)).length;

        expect([project, env, [
          count('post', '/app/movements/:type'),
          count('post', '/api/app/movements/:type'),
          count('patch', '/app/movements/:type/:key'),
          count('patch', '/api/app/movements/:type/:key'),
          count('get', '/api/app/movements'),
          count('get', '/api/app/movements/:type/:key'),
          count('delete', '/api/app/movements/:type/:key'),
        ]]).toEqual([project, env, [1, 1, 1, 1, 1, 1, 1]]);
      });
    });

    it('serves the movement API to central login clients when the tenant sets centralLogin', () => {
      const centralLogin = { issuer: 'https://login.example.com', jwksUri: 'https://login.example.com/jwks', audience: 'flightbox-test' };
      const { api } = loadApi({ reportApiEnabled: false, centralLogin });
      const paths = routeLayers(api).map(layer => layer.route.path).flat();

      expect(paths).toEqual(expect.arrayContaining([
        '/api/app/movements/:type', '/api/app/movements/:type/:key', '/api/app/movements',
        '/api/app/movements/arrivals/:key/payment',
        '/api/app/movements/arrivals/:key/payment/:paymentId',
        '/api/app/movements/arrivals/:key/payment/:paymentId/cancel',
      ]));
      // Exactly one route per payment path and method, as for the delete.
      PAYMENT_ROUTES.forEach(([[method], paths]) => {
        const layers = routeLayers(api).filter(layer => layer.route.methods[method] === true
          && JSON.stringify(layer.route.path) === JSON.stringify(paths));
        expect(layers).toHaveLength(1);
      });
      const deletes = routeLayers(api).filter(layer => layer.route.methods.delete === true
        && [].concat(layer.route.path).includes('/api/app/movements/:type/:key'));
      expect(deletes).toHaveLength(1);
      expect(deletes[0].route.path).toEqual(['/app/movements/:type/:key', '/api/app/movements/:type/:key']);
      // The list routes once, also next to the central-login routes.
      LIST_ROUTES.forEach(([, [path]]) => expect(paths.filter(p => p === path)).toHaveLength(1));
      // The writes once each.
      [['post', '/api/app/movements/:type'], ['patch', '/api/app/movements/:type/:key']].forEach(([method, path]) => {
        const writes = routeLayers(api).filter(layer => layer.route.methods[method] === true
          && [].concat(layer.route.path).includes(path));
        expect([method, writes.length]).toEqual([method, 1]);
      });
    });

    it('serves the counterpart check to the pilot app only where the tenant sets centralLogin', () => {
      const centralLogin = { issuer: 'https://login.example.com', jwksUri: 'https://login.example.com/jwks', audience: 'flightbox-test' };
      const counterpartLayers = config => routeLayers(loadApi(config).api).filter(layer =>
        [].concat(layer.route.path).includes('/api/app/movements/counterpart'));

      const layers = counterpartLayers({ reportApiEnabled: false, centralLogin });
      expect(layers.map(layer => [Object.keys(layer.route.methods), layer.route.path])).toEqual([
        [['get'], ['/app/movements/counterpart', '/api/app/movements/counterpart']],
      ]);
      // requestId, appAuth, requireCentralLogin, requireScope, handler.
      expect(layers[0].route.stack.map(layer => layer.name)).toEqual(
        expect.arrayContaining(['requestId', 'requireCentralLogin']));
      expect(layers[0].route.stack).toHaveLength(5);

      expect(counterpartLayers({ reportApiEnabled: false })).toEqual([]);
    });

    const pilotAppLayers = api => routeLayers(api).filter(layer =>
      [].concat(layer.route.path).some(path => ['/api/app/config', '/api/app/profile'].includes(path)));
    const routesOf = layers => layers.map(layer => [Object.keys(layer.route.methods), layer.route.path]);
    const PILOT_APP_READS = [
      [['get'], ['/app/config', '/api/app/config']],
      [['get'], ['/app/profile', '/api/app/profile']],
    ];

    it('serves the pilot app its configuration and the profile on every instance with a generated config', () => {
      const { api } = loadApi({ firebaseProjectId: 'lszo-prod', reportApiEnabled: false });
      const layers = pilotAppLayers(api);

      expect(routesOf(layers)).toEqual(PILOT_APP_READS);
      // Config: requestId, handler (no login); profile: requestId, appAuth,
      // requireScope, handler.
      expect(layers.map(layer => layer.route.stack.length)).toEqual([2, 4]);
    });

    // Only where the instance keeps the pilot's profile the same as the
    // pilot app's (centralSignIn.profileUrl; GET /app/config answers it as
    // centralLogin.profileSync). Elsewhere the web app edits the profile
    // here, which the pilot app's changes would overwrite.
    it('takes the pilot app\'s profile only where the instance keeps it the same as the pilot app', () => {
      const centralLogin = { issuer: 'https://login.example.com', jwksUri: 'https://login.example.com/jwks', audience: 'flightbox-test' };
      const centralSignIn = {
        issuer: 'https://login.example.com',
        jwksUri: 'https://login.example.com/jwks',
        clientId: 'flightbox-web-test',
        redirectUri: 'https://lszm-test.web.app/central-sign-in',
      };
      const configOf = changes => ({ firebaseProjectId: 'lszm-test', reportApiEnabled: false, centralLogin, ...changes });

      const layers = pilotAppLayers(loadApi(configOf({
        centralSignIn: { ...centralSignIn, profileUrl: 'https://login.example.com/flightbox/profile' },
      })).api);
      expect(routesOf(layers)).toEqual([...PILOT_APP_READS, [['put'], ['/app/profile', '/api/app/profile']]]);
      // The update: requestId, appAuth, requireCentralLogin, requireScope,
      // jsonBody, handler.
      expect(layers.map(layer => layer.route.stack.length)).toEqual([2, 4, 6]);

      expect(routesOf(pilotAppLayers(loadApi(configOf({})).api))).toEqual(PILOT_APP_READS);
      expect(routesOf(pilotAppLayers(loadApi(configOf({ centralSignIn })).api))).toEqual(PILOT_APP_READS);
    });

    it('serves the movement API and the pilot app routes to central login clients', () => {
      const centralLogin = { issuer: 'https://login.example.com', jwksUri: 'https://login.example.com/jwks', audience: 'flightbox-test' };
      const { api } = loadApi({ firebaseProjectId: 'lszm-test', reportApiEnabled: false, centralLogin });
      const paths = routeLayers(api).map(layer => layer.route.path).flat();

      expect(paths).toEqual(expect.arrayContaining(['/api/app/movements', '/api/app/config', '/api/app/profile']));
    });

    it('has no pilot app routes without a generated config', () => {
      const { api } = loadApi({ reportApiEnabled: false, movementDetectionEnabled: false });
      const paths = routeLayers(api).map(layer => layer.route.path).flat();

      expect(paths.filter(path => path.includes('/app/config') || path.includes('/app/profile'))).toEqual([]);
    });

    it('serves the help text to users and lets admins change it', () => {
      const { api } = loadApi({ reportApiEnabled: false });
      const layers = routeLayers(api).filter(layer =>
        [].concat(layer.route.path).includes('/api/settings/help-text'));

      expect(layers.map(layer => [Object.keys(layer.route.methods), layer.route.path])).toEqual([
        [['get'], ['/settings/help-text', '/api/settings/help-text']],
        [['put'], ['/settings/help-text', '/api/settings/help-text']],
      ]);
      // GET: requestId, appAuth, handler; PUT: requestId, appAuth,
      // requireAdmin, JSON body, handler.
      expect(layers.map(layer => layer.route.stack.length)).toEqual([3, 5]);
    });

    it('lets admins manage the logins with read access', () => {
      const { api } = loadApi({ reportApiEnabled: false });
      const layers = routeLayers(api).filter(layer =>
        [].concat(layer.route.path).some(path => path.startsWith('/api/settings/read-access')));

      expect(layers.map(layer => [Object.keys(layer.route.methods), layer.route.path])).toEqual([
        [['get'], ['/settings/read-access', '/api/settings/read-access']],
        [['put'], ['/settings/read-access/:email', '/api/settings/read-access/:email']],
        [['delete'], ['/settings/read-access/:email', '/api/settings/read-access/:email']],
      ]);
      // requestId, appAuth, requireAdmin, handler
      expect(layers.map(layer => layer.route.stack.length)).toEqual([4, 4, 4]);
    });

    it('serves the aircraft register and the aerodromes to signed-in users', () => {
      const { api } = loadApi({ reportApiEnabled: false });
      const layers = routeLayers(api).filter(layer =>
        [].concat(layer.route.path).some(path => path === '/api/aircraft-register' || path.startsWith('/api/aerodromes')));

      expect(layers.map(layer => [Object.keys(layer.route.methods), layer.route.path])).toEqual([
        [['get'], ['/aircraft-register', '/api/aircraft-register']],
        [['get'], ['/aerodromes', '/api/aerodromes']],
        [['get'], ['/aerodromes/:icao', '/api/aerodromes/:icao']],
      ]);
      // requestId, appAuth, handler
      expect(layers.map(layer => layer.route.stack.length)).toEqual([3, 3, 3]);
    });

    it('lets signed-in users read the aircraft lists and admins change them', () => {
      const { api } = loadApi({ reportApiEnabled: false });
      const layers = routeLayers(api).filter(layer =>
        [].concat(layer.route.path).some(path => path.startsWith('/api/settings/club-aircraft')));

      expect(layers.map(layer => [Object.keys(layer.route.methods), layer.route.path])).toEqual([
        [['get'], ['/settings/club-aircraft', '/api/settings/club-aircraft']],
        [['put'], ['/settings/club-aircraft/:registration', '/api/settings/club-aircraft/:registration']],
        [['delete'], ['/settings/club-aircraft/:registration', '/api/settings/club-aircraft/:registration']],
      ]);
      // GET: requestId, appAuth, handler; changes also requireAdmin
      expect(layers.map(layer => layer.route.stack.length)).toEqual([3, 4, 4]);
    });

    it('lets signed-in users send messages and admins read and remove them', () => {
      const { api } = loadApi({ reportApiEnabled: false });
      const layers = routeLayers(api).filter(layer =>
        [].concat(layer.route.path).some(path => path.startsWith('/api/messages')));

      expect(layers.map(layer => [Object.keys(layer.route.methods), layer.route.path])).toEqual([
        [['get'], ['/messages', '/api/messages']],
        [['post'], ['/messages', '/api/messages']],
        [['delete'], ['/messages/:key', '/api/messages/:key']],
      ]);
      // GET, DELETE: requestId, appAuth, requireAdmin, handler;
      // POST: requestId, appAuth, jsonBody, handler
      expect(layers.map(layer => layer.route.stack.map(entry => entry.name))).toEqual([
        ['requestId', expect.any(String), 'requireAdmin', expect.any(String)],
        ['requestId', expect.any(String), expect.any(String), expect.any(String)],
        ['requestId', expect.any(String), 'requireAdmin', expect.any(String)],
      ]);
    });

    it('serves the session, the own profile and passkeys to signed-in users', () => {
      const { api } = loadApi({ reportApiEnabled: false });
      const layers = routeLayers(api).filter(layer =>
        [].concat(layer.route.path).some(path => ['/api/users/me/session', '/api/users/me/profile', '/api/users/me/passkeys']
          .some(prefix => path.startsWith(prefix))));

      expect(layers.map(layer => [Object.keys(layer.route.methods), layer.route.path])).toEqual([
        [['get'], ['/users/me/session', '/api/users/me/session']],
        [['get'], ['/users/me/profile', '/api/users/me/profile']],
        [['patch'], ['/users/me/profile', '/api/users/me/profile']],
        [['post'], ['/users/me/profile/privacy-policy-acceptance', '/api/users/me/profile/privacy-policy-acceptance']],
        [['post'], ['/users/me/profile/aircrafts', '/api/users/me/profile/aircrafts']],
        [['put'], ['/users/me/profile/aircrafts/:immatriculation', '/api/users/me/profile/aircrafts/:immatriculation']],
        [['delete'], ['/users/me/profile/aircrafts/:immatriculation', '/api/users/me/profile/aircrafts/:immatriculation']],
        [['get'], ['/users/me/passkeys', '/api/users/me/passkeys']],
      ]);
      // GET, POST privacy acceptance, DELETE: requestId, appAuth, handler;
      // PATCH, POST aircraft, PUT: requestId, appAuth, jsonBody, handler
      const withoutBody = ['requestId', expect.any(String), expect.any(String)];
      const withBody = ['requestId', expect.any(String), expect.any(String), expect.any(String)];
      expect(layers.map(layer => layer.route.stack.map(entry => entry.name))).toEqual([
        withoutBody, withoutBody, withBody, withoutBody, withBody, withBody, withoutBody, withoutBody,
      ]);
    });

    it('serves the account routes also on projects with shared access', () => {
      const { api } = loadApi({ reportApiEnabled: false, loginForm: 'usernamePassword', firebaseProjectId: 'lspv-test' });
      const paths = routeLayers(api).map(layer => layer.route.path).flat();

      expect(paths).toEqual(expect.arrayContaining([
        '/api/users/me/session', '/api/users/me/profile', '/api/users/me/profile/privacy-policy-acceptance',
        '/api/users/me/profile/aircrafts', '/api/users/me/profile/aircrafts/:immatriculation', '/api/users/me/passkeys',
      ]));
    });

    // Guards against a later {loginTokens} in registerAccountRoutes: an
    // access token of the central login must never reach these routes.
    it('never lets central login tokens into the account routes', async () => {
      const centralLogin = { issuer: 'https://login.example.com', jwksUri: 'https://login.example.com/jwks', audience: 'flightbox-test' };
      const { api, getAuth, getDatabase } = loadApi({ reportApiEnabled: false, centralLogin });
      const verifyIdToken = jest.fn().mockRejectedValue(Object.assign(new Error('x'), { code: 'auth/argument-error' }));
      getAuth.mockReturnValue({ verifyIdToken });
      getDatabase.mockClear();
      const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
      const token = [
        part({ alg: 'RS256', typ: 'at+jwt', kid: 'k1' }),
        part({ iss: centralLogin.issuer, sub: 'acc-1', aud: centralLogin.audience, email: 'pilot@example.com' }),
        'c2lnbmF0dXJl',
      ].join('.');

      const server = await listen(api);
      try {
        const requests = [
          ['GET', '/api/users/me/session'],
          ['GET', '/api/users/me/profile'],
          ['PATCH', '/api/users/me/profile', { firstname: 'Pilot' }],
          ['POST', '/api/users/me/profile/privacy-policy-acceptance'],
          ['POST', '/api/users/me/profile/aircrafts', { immatriculation: 'HBKOF' }],
          ['PUT', '/api/users/me/profile/aircrafts/HBKOF', { immatriculation: 'HBKOF' }],
          ['DELETE', '/api/users/me/profile/aircrafts/HBKOF'],
          ['GET', '/api/users/me/passkeys'],
          ['GET', '/users/me/session'],
          ['PATCH', '/users/me/profile', { firstname: 'Pilot' }],
        ];
        for (const [method, path, body] of requests) {
          verifyIdToken.mockClear();
          const headers = { Authorization: `Bearer ${token}` };
          if (body) {
            headers['Content-Type'] = 'application/json';
          }
          const response = await server.request(path, {
            method,
            headers,
            ...(body ? { body: JSON.stringify(body) } : {}),
          });

          expect(response.status).toBe(401);
          expect(response.headers.get('www-authenticate')).toBe('Bearer');
          expect((await response.json()).error.code).toBe('unauthenticated');
          expect(verifyIdToken).toHaveBeenCalledWith(token, true);
        }
        expect(getDatabase).not.toHaveBeenCalled();
      } finally {
        await server.close();
      }
    });

    // The default composition of registerAccountRoutes: the project config
    // of index.js (loginForm decides whether the read-access list counts)
    // and the stores on the Admin SDK database, end to end.
    describe('account routes with the project config and the Admin SDK stores', () => {
      const PILOT = { uid: 'pilot-uid', email: 'pilot@example.com', email_verified: true };
      const SEED = {
        logins: { 'pilot-uid': { links: false } },
        settings: { readAccess: { 'pilot@example%2Ecom': true } },
        profiles: { 'pilot-uid': { firstname: 'P', aircrafts: [{ immatriculation: 'HBKOF' }] } },
      };

      async function withAccountApi(projectConfig, run) {
        const { api, getAuth, getDatabase } = loadApi({ reportApiEnabled: false, ...projectConfig });
        const verifyIdToken = jest.fn(async () => ({ ...PILOT }));
        getAuth.mockReturnValue({ verifyIdToken });
        const db = createMemoryDb(SEED);
        getDatabase.mockReturnValue(db);
        const server = await listen(api);
        const request = (method, path, body) => server.request(path, {
          method,
          headers: {
            Authorization: 'Bearer id-token',
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        try {
          await run({ request, db, verifyIdToken });
        } finally {
          await server.close();
        }
      }

      it('gives a verified, listed login read access where the project has personal logins', async () => {
        await withAccountApi({ loginForm: 'email' }, async ({ request, verifyIdToken }) => {
          const session = await request('GET', '/api/users/me/session');
          expect(session.status).toBe(200);
          expect(await session.json()).toEqual({
            session: {
              admin: false,
              readAccess: true,
              links: false,
              hintsDismissable: true,
              movementDetectionVisible: false,
            },
          });
          expect(verifyIdToken).toHaveBeenCalledWith('id-token', true);

          const profile = await request('GET', '/api/users/me/profile');
          expect(profile.status).toBe(200);
          expect(await profile.json()).toEqual({
            profile: {
              firstname: 'P',
              aircrafts: [{ immatriculation: 'HBKOF', aircraftType: null, mtow: null, aircraftCategory: null }],
            },
          });
        });
      });

      it.each([
        ['shared access', { loginForm: 'usernamePassword' }],
        ['no login form', {}],
      ])('gives no read access on a project with %s', async (_, projectConfig) => {
        await withAccountApi(projectConfig, async ({ request }) => {
          const session = await request('GET', '/api/users/me/session');
          expect(session.status).toBe(200);
          expect((await session.json()).session).toEqual({
            admin: false,
            readAccess: false,
            links: false,
            hintsDismissable: true,
            movementDetectionVisible: false,
          });
        });
      });

      it('writes the own profile in the database through the transaction store', async () => {
        await withAccountApi({ loginForm: 'email' }, async ({ request, db }) => {
          const patch = await request('PATCH', '/api/users/me/profile', { lastname: ' Pilot ', firstname: null });
          expect(patch.status).toBe(200);
          expect((await patch.json()).profile).toEqual({
            lastname: 'Pilot',
            aircrafts: [{ immatriculation: 'HBKOF', aircraftType: null, mtow: null, aircraftCategory: null }],
          });

          const add = await request('POST', '/api/users/me/profile/aircrafts', { immatriculation: 'HBAAA' });
          expect(add.status).toBe(200);

          expect(db.read('/profiles')).toEqual({
            'pilot-uid': { lastname: 'Pilot', aircrafts: [{ immatriculation: 'HBAAA' }, { immatriculation: 'HBKOF' }] },
          });
          expect(db.read('/logins')).toEqual(SEED.logins);
          expect(db.read('/settings')).toEqual(SEED.settings);
        });
      });
    });

    describe('report data routes', () => {
      const REPORT_PATHS = ['/reports/airstat', '/reports/landings/arrivals', '/reports/invoices/arrivals'];
      const REPORT_QUERIES = {
        '/reports/airstat': 'year=2026&month=3&internal=true',
        '/reports/landings/arrivals': 'year=2026&month=3',
        '/reports/invoices/arrivals': 'year=2026&month=3',
      };
      const SIX_PATHS = REPORT_PATHS.flatMap(path => [path, `/api${path}`]);
      // Exactly these paths: /v1/reports/airstat of the API keys ends the
      // same way
      const reportLayers = api => routeLayers(api).filter(layer =>
        [].concat(layer.route.path).some(path => SIX_PATHS.includes(path)));
      const AERODROME = { ICAO: 'LSZE', runways: [{ name: '12', type: 'A' }, { name: '30', type: 'A' }] };

      it.each([
        ['without an API feature', { reportApiEnabled: false }],
        ['with personal logins', { reportApiEnabled: false, loginForm: 'email' }],
        ['with the API features', { reportApiEnabled: true, aerodrome: AERODROME }],
      ])('serves the report data to admins on every project (%s)', (_, projectConfig) => {
        const { api } = loadApi(projectConfig);
        const layers = reportLayers(api);

        expect(layers.map(layer => [Object.keys(layer.route.methods), layer.route.path])).toEqual(
          REPORT_PATHS.map(path => [['get'], [path, `/api${path}`]]));
        const chain = ['requestId', 'noStore', expect.any(String), 'requireAdmin', expect.any(String)];
        expect(layers.map(layer => layer.route.stack.map(entry => entry.name))).toEqual([chain, chain, chain]);
      });

      // The API-key report stays as it is, next to the admins' route
      it('keeps the airstat report of the API keys where the tenant enables it', () => {
        const { api } = loadApi({ reportApiEnabled: true, aerodrome: AERODROME });
        const paths = routeLayers(api).map(layer => layer.route.path).flat();

        expect(paths.filter(path => path.endsWith('/reports/airstat'))).toEqual([
          '/reports/airstat', '/api/reports/airstat', '/v1/reports/airstat', '/api/v1/reports/airstat',
        ]);
        expect(findRoute(api, '/api/v1/reports/airstat').route.path)
          .toEqual(['/v1/reports/airstat', '/api/v1/reports/airstat']);
      });

      // Guards against a later {loginTokens} on these routes: an access token
      // of the central login must never reach the report data.
      it('never lets central login tokens into the report routes', async () => {
        const centralLogin = { issuer: 'https://login.example.com', jwksUri: 'https://login.example.com/jwks', audience: 'flightbox-test' };
        const { api, getAuth, getDatabase } = loadApi({ reportApiEnabled: true, centralLogin });
        const verifyIdToken = jest.fn().mockRejectedValue(Object.assign(new Error('x'), { code: 'auth/argument-error' }));
        getAuth.mockReturnValue({ verifyIdToken });
        getDatabase.mockClear();
        const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
        const token = [
          part({ alg: 'RS256', typ: 'at+jwt', kid: 'k1' }),
          part({ iss: centralLogin.issuer, sub: 'acc-1', aud: centralLogin.audience, email: 'admin@example.com' }),
          'c2lnbmF0dXJl',
        ].join('.');

        const server = await listen(api);
        try {
          for (const path of SIX_PATHS) {
            verifyIdToken.mockClear();
            const report = path.replace(/^\/api/, '');
            const response = await server.request(`${path}?${REPORT_QUERIES[report]}`, {
              headers: { Authorization: `Bearer ${token}` },
            });

            expect(response.status).toBe(401);
            expect(response.headers.get('www-authenticate')).toBe('Bearer');
            expect(response.headers.get('cache-control')).toBe('no-store');
            expect((await response.json()).error.code).toBe('unauthenticated');
            expect(verifyIdToken).toHaveBeenCalledWith(token, true);
          }
          expect(getDatabase).not.toHaveBeenCalled();
        } finally {
          await server.close();
        }
      });

      // The default composition of registerReportDataRoutes: the project
      // config of index.js and the store on the Admin SDK database, end to
      // end. ONE fake database per test, so its calls hold every read.
      describe('report routes with the project config and the Admin SDK database', () => {
        const { createFakeRtdb } = require('../reports/airstat/testing/fakeRtdb');

        const TOKENS = {
          'token-a1': { uid: 'a1' },
          'token-p1': { uid: 'p1', email: 'pilot@example.com', email_verified: true },
          'token-r1': { uid: 'r1', email: 'reader@example.com', email_verified: true },
          'token-guest': { uid: 'guest' },
          'token-kiosk': { uid: 'kiosk' },
        };
        // In March 2026 (Zurich): one departure, one arrival paid by invoice
        const MOVEMENTS = {
          departures: {
            '-Nd1': {
              dateTime: '2026-03-10T09:00:00.000Z', immatriculation: 'HBKOF', aircraftCategory: 'Flugzeug',
              flightType: 'private', departureRoute: 'N', runway: '30', location: 'LSZH', passengerCount: 0,
              lastname: 'Muster', firstname: 'Max', email: 'max@example.com', phone: '+41 79 123 45 67',
              memberNr: '4711', mtow: 750, remarks: 'Rundflug',
            },
          },
          arrivals: {
            '-Na1': {
              dateTime: '2026-03-10T11:00:00.000Z', immatriculation: 'HBKOF', aircraftCategory: 'Flugzeug',
              flightType: 'private', arrivalRoute: 'N', runway: '30', location: 'LSZH', passengerCount: 0,
              landingCount: 1, goAroundCount: 0, landingFeeTotal: 20, goAroundFeeTotal: 0,
              feeTotalNet: 18.57, feeVat: 1.43, feeRoundingDifference: 0, feeTotalGross: 20,
              lastname: 'Muster', firstname: 'Max', email: 'max@example.com', phone: '+41 79 123 45 67',
              memberNr: '4711', mtow: 750, remarks: 'Zurück',
              paymentMethod: { method: 'invoice', invoiceRecipientName: 'MG Ragaz', status: 'completed' },
            },
          },
        };
        // The reference data of the airstat CSV
        const REFERENCE = { aerodromes: { LSZH: { name: 'Zürich' } }, settings: { aircrafts: { club: { HBKOF: true } } } };
        const AIRSTAT_HEADER = 'ARP,TYPMO,ACREG,TYPTR,NUMMO,ORIDE,PAX,DATMO,TIMMO,PIMO,TYPPI,DIRDE,CID,CDT,CDM';
        // A data row without CDT and CDM, the time of the generation
        const rowOf = line => line.split(',').filter((cell, index) => index !== 13 && index !== 14).join(',');

        async function withReportApi(projectConfig, seed, run) {
          const { api, getAuth, getDatabase } = loadApi(projectConfig);
          const verifyIdToken = jest.fn(async token => {
            if (!TOKENS[token]) {
              throw Object.assign(new Error('x'), { code: 'auth/argument-error' });
            }
            return { ...TOKENS[token] };
          });
          getAuth.mockReturnValue({ verifyIdToken });
          const fake = createFakeRtdb(seed);
          getDatabase.mockReturnValue(fake);
          const server = await listen(api);
          const request = (path, uid) => server.request(path, { headers: { Authorization: `Bearer token-${uid}` } });
          try {
            await run({ request, fake });
          } finally {
            await server.close();
          }
        }

        it.each([
          ['with member management', { reportApiEnabled: false, memberManagement: true, aerodrome: AERODROME },
            'ND1,4711,'],
          ['without member management', { aerodrome: AERODROME }, 'ND1,'],
        ])('answers an admin the airstat CSV of the month %s', async (_, projectConfig, keyAndMember) => {
          await withReportApi(projectConfig, { admins: { a1: true }, ...REFERENCE, ...MOVEMENTS },
            async ({ request, fake }) => {
              const response = await request('/api/reports/airstat?year=2026&month=3&internal=true', 'a1');

              expect(response.status).toBe(200);
              expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8');
              expect(response.headers.get('content-disposition'))
                .toBe('attachment; filename="ARP_LSZE_032026_internal.csv"');
              expect(response.headers.get('cache-control')).toBe('no-store');
              const lines = (await response.text()).split('\n');
              expect(lines[0].startsWith(`${AIRSTAT_HEADER},KEY,`)).toBe(true);
              expect(lines.slice(1).map(rowOf)).toEqual([
                `LSZE,D,HBKOF,42,1,LSZH,0,20260310,1000,30,A,N,LSZE,${keyAndMember}`
                  + 'Muster,max@example.com,750,1,,,Rundflug,0,0,0,,',
                `LSZE,A,HBKOF,42,1,LSZH,0,20260310,1200,30,A,N,LSZE,${keyAndMember.replace('ND1', 'NA1')}`
                  + 'Muster,max@example.com,750,1,,,Zurück,20,1,0,invoice,MG Ragaz',
                '',
              ]);
              expect(fake.calls.map(call => call.path)).toEqual([
                '/admins/a1', '/departures', '/arrivals', '/settings/aircrafts/club', '/settings/aircrafts/homeBase',
                '/aerodromes',
              ]);
            });
        });

        it('answers an admin the airstat CSV without personal data, with the semicolon', async () => {
          await withReportApi({ aerodrome: AERODROME }, { admins: { a1: true }, ...REFERENCE, ...MOVEMENTS },
            async ({ request }) => {
              const response = await request('/reports/airstat?year=2026&month=3&delimiter=semicolon', 'a1');

              expect(response.status).toBe(200);
              expect(response.headers.get('content-disposition')).toBe('attachment; filename="ARP_LSZE_032026.csv"');
              const csv = await response.text();
              expect(csv.split('\n')[0]).toBe(AIRSTAT_HEADER.replace(/,/g, ';'));
              expect(csv.split('\n')).toHaveLength(4);
              ['Muster', 'max@example.com', 'Rundflug', '4711', 'MG Ragaz'].forEach(value =>
                expect(csv).not.toContain(value));
            });
        });

        it('tells an admin which movements the airstat CSV cannot render', async () => {
          const movements = {
            ...MOVEMENTS,
            arrivals: { '-Na1': { ...MOVEMENTS.arrivals['-Na1'], flightType: 'bogus' } },
          };
          await withReportApi({ aerodrome: AERODROME }, { admins: { a1: true }, ...REFERENCE, ...movements },
            async ({ request }) => {
              const response = await request('/api/reports/airstat?year=2026&month=3', 'a1');

              expect(response.status).toBe(422);
              expect(response.headers.get('cache-control')).toBe('no-store');
              expect((await response.json()).error.details).toEqual({
                reason: 'invalid-movement-data',
                problems: [{ code: 'unknown_flight_type', list: 'arrivals', reference: 'NA1', value: 'bogus' }],
              });
            });
        });

        it('answers an admin the landings and the invoices of the month', async () => {
          await withReportApi({}, { admins: { a1: true }, ...MOVEMENTS }, async ({ request }) => {
            const landings = await request('/reports/landings/arrivals?year=2026&month=3', 'a1');
            expect(landings.status).toBe(200);
            expect(await landings.json()).toEqual({
              arrivals: [{ key: '-Na1', immatriculation: 'HBKOF', mtow: 750, landingCount: 1 }],
            });

            const invoices = await request('/reports/invoices/arrivals?year=2026&month=3', 'a1');
            expect(invoices.status).toBe(200);
            expect(await invoices.json()).toEqual({
              arrivals: [{
                key: '-Na1', dateTime: '2026-03-10T11:00:00.000Z', immatriculation: 'HBKOF', mtow: 750,
                firstname: 'Max', lastname: 'Muster', email: 'max@example.com', flightType: 'private',
                feeTotalNet: 18.57, feeVat: 1.43, feeRoundingDifference: 0, feeTotalGross: 20, landingFeeTotal: 20,
                paymentMethod: { method: 'invoice', invoiceRecipientName: 'MG Ragaz' },
              }],
            });
          });
        });

        it.each(SIX_PATHS)('refuses a pilot %s and reads only the admin entry', async path => {
          await withReportApi({ reportApiEnabled: false, memberManagement: true }, { admins: { a1: true }, ...MOVEMENTS },
            async ({ request, fake }) => {
              const response = await request(`${path}?${REPORT_QUERIES[path.replace(/^\/api/, '')]}`, 'p1');

              expect(response.status).toBe(403);
              expect(await response.json()).toEqual({
                error: { code: 'permission-denied', message: 'Admins only', details: { reason: 'admin-required' } },
              });
              expect(fake.calls.map(call => call.path)).toEqual(['/admins/p1']);
            });
        });

        // requireAdmin alone would let them in: the shared sessions are
        // refused by the use case of the default composition
        it.each(['guest', 'kiosk'])('refuses the %s session with an admin entry and reads no movement', async uid => {
          await withReportApi({ reportApiEnabled: false, memberManagement: true },
            { admins: { a1: true, [uid]: true }, ...MOVEMENTS }, async ({ request, fake }) => {
              for (const path of SIX_PATHS) {
                const response = await request(`${path}?${REPORT_QUERIES[path.replace(/^\/api/, '')]}`, uid);

                expect(response.status).toBe(403);
                expect((await response.json()).error).toEqual({
                  code: 'permission-denied', message: 'Admins only', details: { reason: 'admin-required' },
                });
              }
              expect(fake.calls.map(call => call.path)).toEqual(SIX_PATHS.map(() => `/admins/${uid}`));
            });
        });

        // Read access to the movements does not open the reports.
        it('refuses the reports to a login with read access', async () => {
          const seed = {
            admins: { a1: true },
            logins: { r1: { links: false } },
            settings: { readAccess: { 'reader@example%2Ecom': true } },
            ...MOVEMENTS,
          };
          await withReportApi({ loginForm: 'email' }, seed, async ({ request, fake }) => {
            const session = await request('/api/users/me/session', 'r1');
            expect(session.status).toBe(200);
            expect((await session.json()).session).toEqual(expect.objectContaining({ admin: false, readAccess: true }));

            const before = fake.calls.length;
            for (const path of SIX_PATHS) {
              const response = await request(`${path}?${REPORT_QUERIES[path.replace(/^\/api/, '')]}`, 'r1');

              expect(response.status).toBe(403);
              expect((await response.json()).error).toEqual({
                code: 'permission-denied', message: 'Admins only', details: { reason: 'admin-required' },
              });
            }
            expect(fake.calls.slice(before).map(call => call.path)).toEqual(SIX_PATHS.map(() => '/admins/r1'));
          });
        });
      });
    });

    it('lets admins read and change the aerodrome status, everybody read it', () => {
      const { api } = loadApi({ reportApiEnabled: false });
      const layers = routeLayers(api).filter(layer =>
        [].concat(layer.route.path).some(path => path.startsWith('/api/aerodrome/status')));

      expect(layers.map(layer => [Object.keys(layer.route.methods), layer.route.path])).toEqual([
        [['get'], ['/v1/aerodrome/status', '/api/v1/aerodrome/status', '/aerodrome/status', '/api/aerodrome/status']],
        [['get'], ['/aerodrome/status/history', '/api/aerodrome/status/history']],
        [['post'], ['/aerodrome/status/history', '/api/aerodrome/status/history']],
      ]);
      // The current status without a sign-in; the history requestId,
      // appAuth, requireAdmin, (jsonBody,) handler
      expect(layers.map(layer => layer.route.stack.length)).toEqual([1, 4, 5]);
      expect(layers.slice(1).map(layer => layer.route.stack[2].name)).toEqual(['requireAdmin', 'requireAdmin']);
    });

    it('has no movement detection routes without the flag', () => {
      [{ reportApiEnabled: false }, { reportApiEnabled: true, aerodrome: { ICAO: 'LSZE', runways: [] } },
        { reportApiEnabled: false, movementDetectionEnabled: false }, { movementDetectionEnabled: 'true' }]
        .forEach(config => {
          const { api } = loadApi(config);
          const paths = routeLayers(api).map(layer => layer.route.path).flat();
          expect(paths.filter(path => path.includes('movement-detections'))).toEqual([]);
        });
    });

    it('registers the ingest and action routes on both path forms with the flag', async () => {
      const { api, fbAdminAuth } = loadApi({
        reportApiEnabled: false, movementDetectionEnabled: true, aerodrome: { ICAO: 'LSZE', runways: [] }, movementDetection: {},
      });
      const ingest = routeLayers(api).find(layer => layer.route.methods.put
        && layer.route.path.includes('/api/v1/movement-detections/:date/:source'));
      const actions = routeLayers(api).find(layer => layer.route.methods.post
        && layer.route.path.includes('/api/v1/movement-detections/:date/actions'));

      expect(ingest.route.path).toEqual(['/v1/movement-detections/:date/:source', '/api/v1/movement-detections/:date/:source']);
      expect(actions.route.path).toEqual(['/v1/movement-detections/:date/actions', '/api/v1/movement-detections/:date/actions']);
      // noStore, fbAdminAuth, the operator check gate, the handler
      expect(actions.route.stack).toHaveLength(4);
      expect(actions.route.stack[0].name).toBe('noStore');
      expect(actions.route.stack[1].handle).toBe(fbAdminAuth);
      expect(actions.route.stack[2].name).toBe('operatorCheckActionGate');

      // The ingest takes the job's service token; a Firebase ID token goes to
      // the admin check.
      const req = { headers: { authorization: 'Bearer eyJ.id.token' }, query: {} };
      const next = jest.fn();
      await ingest.route.stack[0].handle(req, {}, next);
      expect(fbAdminAuth).toHaveBeenCalledWith(req, {}, next);
    });

    it('registers the operator check routes on both path forms with the flag', () => {
      const { api, getDatabase } = loadApi({
        reportApiEnabled: false, movementDetectionEnabled: true, aerodrome: { ICAO: 'LSZE', runways: [] }, movementDetection: {},
      });
      const layers = routeLayers(api).filter(layer => layer.route.path.some(path => path.includes('/app/movement-detections')));
      expect(layers.map(layer => [Object.keys(layer.route.methods), layer.route.path]).sort()).toEqual([
        [['get'], ['/app/movement-detections/days/:date', '/api/app/movement-detections/days/:date']],
        [['get'], ['/app/movement-detections/days/:date/version', '/api/app/movement-detections/days/:date/version']],
        [['get'], ['/app/movement-detections/days/:date/rows/:rowId', '/api/app/movement-detections/days/:date/rows/:rowId']],
        [['get'], ['/app/movement-detections/days/:date/link-candidates', '/api/app/movement-detections/days/:date/link-candidates']],
        [['get'], ['/app/movement-detections/pilot-hints', '/api/app/movement-detections/pilot-hints']],
      ].sort());
      // requestId, noStore, appAuth, requireAdmin, the handler; the row
      // route first takes the row id out of the path a failure logs.
      layers.forEach(layer => {
        const isRow = layer.route.path[0].includes('/rows/');
        expect(layer.route.stack.map(entry => entry.name)).toEqual([
          ...(isRow ? ['hideRowIdInPath'] : []),
          'requestId', 'noStore', expect.any(String), 'requireAdmin', expect.any(String),
        ]);
      });
      // Registering at module load reads nothing.
      expect(getDatabase).not.toHaveBeenCalled();
    });

    // Guards against a later {loginTokens} on these routes: an access token
    // of the central login must never reach the operator check, also where
    // the tenant sets centralLogin.
    it('never lets central login tokens into the operator check routes', async () => {
      const centralLogin = { issuer: 'https://login.example.com', jwksUri: 'https://login.example.com/jwks', audience: 'flightbox-test' };
      const { api, getAuth, getDatabase } = loadApi({
        reportApiEnabled: false, movementDetectionEnabled: true, aerodrome: { ICAO: 'LSZE', runways: [] }, movementDetection: {},
        centralLogin,
      });
      const verifyIdToken = jest.fn().mockRejectedValue(Object.assign(new Error('x'), { code: 'auth/argument-error' }));
      getAuth.mockReturnValue({ verifyIdToken });
      getDatabase.mockClear();
      const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
      const token = [
        part({ alg: 'RS256', typ: 'at+jwt', kid: 'k1' }),
        part({ iss: centralLogin.issuer, sub: 'acc-1', aud: centralLogin.audience, email: 'admin@example.com' }),
        'c2lnbmF0dXJl',
      ].join('.');

      const server = await listen(api);
      try {
        const paths = [
          '/app/movement-detections/days/2026-07-14',
          '/app/movement-detections/days/2026-07-14/version',
          '/app/movement-detections/days/2026-07-14/rows/d_x',
          '/app/movement-detections/days/2026-07-14/link-candidates',
          '/app/movement-detections/pilot-hints?registration=HBXYZ',
        ].flatMap(path => [path, `/api${path}`]);
        for (const path of paths) {
          verifyIdToken.mockClear();
          const response = await server.request(path, { headers: { Authorization: `Bearer ${token}` } });

          expect([path, response.status]).toEqual([path, 401]);
          expect(response.headers.get('www-authenticate')).toBe('Bearer');
          expect(response.headers.get('cache-control')).toBe('no-store');
          expect((await response.json()).error.code).toBe('unauthenticated');
          expect(verifyIdToken).toHaveBeenCalledWith(token, true);
        }
        expect(getDatabase).not.toHaveBeenCalled();
      } finally {
        await server.close();
      }
    });

    // The operator actions end to end: token -> fbAdminAuth (sets
    // req.fbUserId, checks /admins/<uid>) -> the operator check gate
    // (/logins/<uid>/movementDetectionVisible) -> the handler, with the
    // wiring of index.js and the Admin SDK database.
    describe('operator action route with the real admin check and gate', () => {
      const { createFakeRtdb } = require('../reports/airstat/testing/fakeRtdb');
      const PATH = '/api/v1/movement-detections/2026-07-14/actions';
      // An action the handler refuses as invalid before it reads or writes
      // anything: a 400 proves that the request got through both checks.
      const INVALID_ACTION = { action: 'bogus', detectionIds: ['adsb_icao_4b0001_T_29733840'] };
      const TOKENS = {
        'token-visible': { uid: 'visible' },
        'token-noflag': { uid: 'noflag' },
        'token-pilot': { uid: 'pilot' },
        'token-guest': { uid: 'guest' },
        'token-kiosk': { uid: 'kiosk' },
      };
      const SEED = {
        admins: { visible: true, noflag: true, guest: true, kiosk: true },
        logins: {
          visible: { admin: true, movementDetectionVisible: true },
          noflag: { admin: true },
          pilot: { movementDetectionVisible: true },
          guest: { movementDetectionVisible: true },
          kiosk: { movementDetectionVisible: true },
        },
        movementDetections: { days: { '2026-07-14': { match: { seq: 1, rows: {} } } } },
      };

      async function withActionRoute(run) {
        const { api, getAuth, getDatabase } = loadApi({
          reportApiEnabled: false, movementDetectionEnabled: true, aerodrome: { ICAO: 'LSZE', runways: [] },
          movementDetection: {},
        }, { realAdminAuth: true });
        getAuth.mockReturnValue({
          verifyIdToken: jest.fn(async token => {
            if (!TOKENS[token]) {
              throw Object.assign(new Error('x'), { code: 'auth/argument-error' });
            }
            return { ...TOKENS[token] };
          }),
        });
        const fake = createFakeRtdb(SEED);
        getDatabase.mockReturnValue(fake);
        // Cloud Functions parse a JSON body before the api sees the request.
        const express = require('express');
        const server = await listen(express().use(express.json(), api));
        const post = (uid, body = INVALID_ACTION) => server.request(PATH, {
          method: 'POST',
          headers: { Authorization: `Bearer token-${uid}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        try {
          await run({ post, reads: () => fake.calls.map(call => call.path) });
        } finally {
          await server.close();
        }
      }

      beforeEach(() => {
        ['log', 'info', 'error'].forEach(level => jest.spyOn(console, level).mockImplementation(() => {}));
      });

      afterEach(() => jest.restoreAllMocks());

      it('refuses an admin without the operator check, reading only the admin entry and the flag', async () => {
        await withActionRoute(async ({ post, reads }) => {
          const response = await post('noflag');

          expect(response.status).toBe(403);
          expect(response.headers.get('cache-control')).toBe('no-store');
          expect(await response.json()).toEqual({ error: 'forbidden', message: expect.any(String) });
          expect(reads()).toEqual(['/admins/noflag', '/logins/noflag/movementDetectionVisible']);
        });
      });

      it('lets an admin with the operator check through to the handler', async () => {
        await withActionRoute(async ({ post, reads }) => {
          const response = await post('visible');

          expect(response.status).toBe(400);
          expect(response.headers.get('cache-control')).toBe('no-store');
          expect(await response.json()).toEqual(expect.objectContaining({ error: 'invalid_request', field: 'action' }));
          expect(reads()).toEqual(['/admins/visible', '/logins/visible/movementDetectionVisible']);
        });
      });

      it.each([['guest'], ['kiosk']])('refuses the shared %s session listed in /admins', async uid => {
        await withActionRoute(async ({ post, reads }) => {
          const response = await post(uid);

          expect(response.status).toBe(403);
          expect(response.headers.get('cache-control')).toBe('no-store');
          expect(await response.json()).toEqual({ error: 'forbidden', message: expect.any(String) });
          expect(reads()).toEqual([`/admins/${uid}`]);
        });
      });

      it('refuses a pilot with the flag at the admin check', async () => {
        await withActionRoute(async ({ post, reads }) => {
          const response = await post('pilot');

          expect(response.status).toBe(403);
          expect(response.headers.get('cache-control')).toBe('no-store');
          expect(reads()).toEqual(['/admins/pilot']);
        });
      });

      it('refuses a request without a valid token, reading nothing', async () => {
        await withActionRoute(async ({ post, reads }) => {
          const response = await post('unknown');

          expect(response.status).toBe(401);
          expect(response.headers.get('cache-control')).toBe('no-store');
          expect(reads()).toEqual([]);
        });
      });
    });

    describe('ingest route service token', () => {
      const TOKEN = 'a'.repeat(20) + 'B'.repeat(20);
      const sha256 = value => require('crypto').createHash('sha256').update(value).digest('hex');
      const load = data => {
        const loaded = loadApi({
          reportApiEnabled: true, movementDetectionEnabled: true, aerodrome: { ICAO: 'LSZE', runways: [] }, movementDetection: {},
        });
        const db = createMemoryDb(data);
        loaded.getDatabase.mockReturnValue(db);
        const ingest = routeLayers(loaded.api).find(layer => layer.route.methods.put
          && layer.route.path.includes('/api/v1/movement-detections/:date/:source'));
        return { ...loaded, db, ingest };
      };
      const call = async (layer, token) => {
        const req = { headers: { authorization: `Bearer ${token}` }, query: {} };
        const res = { status: jest.fn().mockReturnThis(), send: jest.fn().mockReturnThis(), setHeader: jest.fn() };
        const next = jest.fn();
        await layer.route.stack[0].handle(req, res, next);
        return { req, res, next };
      };
      const stored = { serviceTokens: { movementDetection: { sha256: sha256(TOKEN) } } };

      it('lets the token whose hash is stored through', async () => {
        const { ingest, fbAdminAuth } = load(stored);
        const { req, next } = await call(ingest, TOKEN);
        expect(next).toHaveBeenCalled();
        expect(req.serviceCaller).toBe('movement-detection');
        expect(fbAdminAuth).not.toHaveBeenCalled();
      });

      it.each([
        ['another token', stored, 'b'.repeat(40)],
        ['no stored hash', {}, TOKEN],
        ['an API key', stored, `fbx_${'c'.repeat(40)}`],
      ])('rejects %s', async (_, data, token) => {
        const { ingest, fbAdminAuth } = load(data);
        const { res, next } = await call(ingest, token);
        expect(res.status).toHaveBeenCalledWith(401);
        expect(res.send).toHaveBeenCalledWith({ error: 'invalid_token' });
        expect(next).not.toHaveBeenCalled();
        expect(fbAdminAuth).not.toHaveBeenCalled();
      });

      it('has no API key routes when only movement detection is enabled', () => {
        const { api } = loadApi({
          reportApiEnabled: false, movementDetectionEnabled: true, aerodrome: { ICAO: 'LSZE', runways: [] }, movementDetection: {},
        });
        const paths = routeLayers(api).map(layer => layer.route.path).flat();
        expect(paths.filter(path => path.includes('api-keys') || path.includes('/v1/reports'))).toEqual([]);
      });
    });

    it('lets admins manage API keys when the tenant has an API feature', () => {
      const { api, fbAdminAuth } = loadApi({ reportApiEnabled: true, aerodrome: { ICAO: 'LSZE', runways: [] } });

      const list = routeLayers(api).find(layer =>
        layer.route.path.includes('/api/v1/api-keys') && layer.route.methods.get);
      const revoke = findRoute(api, '/api/v1/api-keys/:id');

      expect(list.route.stack[0].handle).toBe(fbAdminAuth);
      expect(revoke.route.methods).toEqual({ delete: true });
      expect(revoke.route.stack[0].handle).toBe(fbAdminAuth);
    });
  });
});
