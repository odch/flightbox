/** @jest-environment node */
jest.mock('firebase-functions/v2/https', () => ({
  onRequest: (options, app) => app,
}));
jest.mock('../projectConfig', () => ({
  loadProjectConfig: jest.fn(),
}));
jest.mock('./fbAuth', () => ({
  fbAuth: jest.fn(),
  fbAdminAuth: jest.fn((req, res, next) => next()),
  fbAuthExcludingShared: jest.fn(),
  fbAdminOrReadAccessAuth: jest.fn(),
}));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));
jest.mock('../ppr/enabled', () => ({
  isPprEnabled: jest.fn(),
  isPprGuestRequestsEnabled: jest.fn(),
}));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/app', () => ({ getApp: jest.fn() }));

const { createMemoryDb } = require('../apiKeys/testing/memoryDb');
const { listen } = require('./http/testing/listen');

const routeLayers = app => app.router.stack.filter(layer => layer.route);

function loadApi(projectConfig, { pprEnabled = false } = {}) {
  let loaded;
  jest.isolateModules(() => {
    require('../projectConfig').loadProjectConfig.mockReturnValue(projectConfig);
    require('../ppr/enabled').isPprEnabled.mockReturnValue(pprEnabled);
    loaded = {
      api: require('./index'),
      fbAdminAuth: require('./fbAuth').fbAdminAuth,
      fbAuthExcludingShared: require('./fbAuth').fbAuthExcludingShared,
      getDatabase: require('firebase-admin/database').getDatabase,
      getAuth: require('firebase-admin/auth').getAuth,
      pprRoutes: require('../ppr/routes'),
      publicPprRoutes: require('../ppr/publicRoutes'),
    };
  });
  return loaded;
}

const findRoute = (api, path) => routeLayers(api).find(layer => layer.route.path.includes(path));

const pprLayer = ({ api, pprRoutes }) => api.router.stack.find(layer => layer.handle === pprRoutes);
const publicPprIndex = ({ api, publicPprRoutes }) => api.router.stack.findIndex(layer => layer.handle === publicPprRoutes);
const corsIndex = ({ api }) => api.router.stack.findIndex(layer => layer.name === 'corsMiddleware');

describe('functions', () => {
  describe('api', () => {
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
        });

        expect(res.status).toHaveBeenCalledWith(503);
        expect(console.info).toHaveBeenCalledTimes(1);
      });
    });

    it('has no report or API key routes for tenants without an API feature', () => {
      const { api } = loadApi({ reportApiEnabled: false });
      const paths = routeLayers(api).map(layer => layer.route.path).flat();

      expect(paths).toContain('/api/aerodrome/status');
      expect(paths.filter(path => path.includes('reports') || path.includes('api-keys'))).toEqual([]);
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

    it('serves only one movement and its delete unless the tenant enables movementWritesViaApi or centralLogin', () => {
      [
        { reportApiEnabled: false, movementWritesViaApi: false },
        { reportApiEnabled: true, aerodrome: { ICAO: 'LSZE', runways: [] } },
      ].forEach(config => {
        const { api } = loadApi(config);
        const movementLayers = routeLayers(api).filter(layer =>
          [].concat(layer.route.path).some(path => path.includes('movements')));

        expect(movementLayers.map(layer => [Object.keys(layer.route.methods), layer.route.path])).toEqual([
          [['get'], ['/app/movements/:type/:key', '/api/app/movements/:type/:key']],
          [['delete'], ['/app/movements/:type/:key', '/api/app/movements/:type/:key']],
        ]);
        // GET: requestId, appAuth, requireScope, handler; DELETE: requestId,
        // appAuth, handler.
        expect(movementLayers.map(layer => layer.route.stack.length)).toEqual([4, 3]);
        expect(movementLayers[0].route.stack[0].name).toBe('requestId');
        expect(movementLayers[1].route.stack[0].name).toBe('requestId');
      });
    });

    it('serves movement writes to users when the tenant enables movementWritesViaApi', () => {
      const { api } = loadApi({ reportApiEnabled: false, movementWritesViaApi: true });
      const movementLayers = routeLayers(api).filter(layer =>
        [].concat(layer.route.path).some(path => path.startsWith('/api/app/movements')));
      const routes = movementLayers.map(layer => [Object.keys(layer.route.methods), layer.route.path]);

      expect(routes).toEqual([
        [['post'], ['/app/movements/:type', '/api/app/movements/:type']],
        [['patch'], ['/app/movements/:type/:key', '/api/app/movements/:type/:key']],
        [['get'], ['/app/movements', '/api/app/movements']],
        [['get'], ['/app/movements/:type/:key', '/api/app/movements/:type/:key']],
        [['delete'], ['/app/movements/:type/:key', '/api/app/movements/:type/:key']],
        [['get'], ['/app/movements/arrivals/:key/payment', '/api/app/movements/arrivals/:key/payment']],
        [['post'], ['/app/movements/arrivals/:key/payment', '/api/app/movements/arrivals/:key/payment']],
      ]);
      // Writes: requestId, appAuth, requireScope, JSON body, handler; the
      // list and one movement: requestId, appAuth, requireScope, handler;
      // its delete: requestId, appAuth, handler.
      // Payment: requestId, appAuth, requireScope, (JSON body,) handler.
      expect(movementLayers.map(layer => layer.route.stack.length)).toEqual([5, 5, 4, 4, 3, 4, 5]);
    });

    it('serves the movement API to central login clients when the tenant sets centralLogin', () => {
      const centralLogin = { issuer: 'https://login.example.com', jwksUri: 'https://login.example.com/jwks', audience: 'flightbox-test' };
      const { api } = loadApi({ reportApiEnabled: false, movementWritesViaApi: false, centralLogin });
      const paths = routeLayers(api).map(layer => layer.route.path).flat();

      expect(paths).toEqual(expect.arrayContaining([
        '/api/app/movements/:type', '/api/app/movements/:type/:key', '/api/app/movements',
        '/api/app/movements/arrivals/:key/payment',
      ]));
      const deletes = routeLayers(api).filter(layer => layer.route.methods.delete === true
        && [].concat(layer.route.path).includes('/api/app/movements/:type/:key'));
      expect(deletes).toHaveLength(1);
      expect(deletes[0].route.path).toEqual(['/app/movements/:type/:key', '/api/app/movements/:type/:key']);
    });

    it('serves the counterpart check to the pilot app only where the tenant sets centralLogin', () => {
      const centralLogin = { issuer: 'https://login.example.com', jwksUri: 'https://login.example.com/jwks', audience: 'flightbox-test' };
      const counterpartLayers = config => routeLayers(loadApi(config).api).filter(layer =>
        [].concat(layer.route.path).includes('/api/app/movements/counterpart'));

      const layers = counterpartLayers({ reportApiEnabled: false, movementWritesViaApi: true, centralLogin });
      expect(layers.map(layer => [Object.keys(layer.route.methods), layer.route.path])).toEqual([
        [['get'], ['/app/movements/counterpart', '/api/app/movements/counterpart']],
      ]);
      // requestId, appAuth, requireCentralLogin, requireScope, handler.
      expect(layers[0].route.stack.map(layer => layer.name)).toEqual(
        expect.arrayContaining(['requestId', 'requireCentralLogin']));
      expect(layers[0].route.stack).toHaveLength(5);

      expect(counterpartLayers({ reportApiEnabled: false, movementWritesViaApi: true })).toEqual([]);
    });

    it('serves the pilot app its configuration and the profile on every instance with a generated config', () => {
      const { api } = loadApi({ firebaseProjectId: 'lszo-prod', reportApiEnabled: false, movementWritesViaApi: false });
      const layers = routeLayers(api).filter(layer =>
        [].concat(layer.route.path).some(path => ['/api/app/config', '/api/app/profile'].includes(path)));

      expect(layers.map(layer => [Object.keys(layer.route.methods), layer.route.path])).toEqual([
        [['get'], ['/app/config', '/api/app/config']],
        [['get'], ['/app/profile', '/api/app/profile']],
        [['put'], ['/app/profile', '/api/app/profile']],
      ]);
      // Config: requestId, handler (no login); profile: requestId, appAuth,
      // requireScope, handler; its update also requireCentralLogin and
      // jsonBody.
      expect(layers.map(layer => layer.route.stack.length)).toEqual([2, 4, 6]);
    });

    it('serves the movement API and the pilot app routes to central login clients', () => {
      const centralLogin = { issuer: 'https://login.example.com', jwksUri: 'https://login.example.com/jwks', audience: 'flightbox-test' };
      const { api } = loadApi({ firebaseProjectId: 'lszm-test', reportApiEnabled: false, movementWritesViaApi: false, centralLogin });
      const paths = routeLayers(api).map(layer => layer.route.path).flat();

      expect(paths).toEqual(expect.arrayContaining(['/api/app/movements', '/api/app/config', '/api/app/profile']));
    });

    it('has no pilot app routes without a generated config', () => {
      const { api } = loadApi({ reportApiEnabled: false, movementWritesViaApi: false, movementDetectionEnabled: false });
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
      expect(actions.route.stack[0].handle).toBe(fbAdminAuth);

      // The ingest takes the job's service token; a Firebase ID token goes to
      // the admin check.
      const req = { headers: { authorization: 'Bearer eyJ.id.token' }, query: {} };
      const next = jest.fn();
      await ingest.route.stack[0].handle(req, {}, next);
      expect(fbAdminAuth).toHaveBeenCalledWith(req, {}, next);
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
        expect(paths.filter(path => path.includes('api-keys') || path.includes('reports'))).toEqual([]);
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
