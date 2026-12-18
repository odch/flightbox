/** @jest-environment node */
'use strict';

jest.mock('firebase-functions/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));
jest.mock('firebase-admin/app', () => ({ getApp: jest.fn() }));

const crypto = require('crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const logger = require('firebase-functions/logger');
const { registerMovementListRoutes } = require('./movementListRoutes');
const { registerMovementItemRoutes, registerMovementRoutes } = require('./movementRoutes');
const movementsModule = require('../index');
const { listen } = require('../../api/http/testing/listen');
const { createLoginTokenVerifier } = require('../../api/http/loginTokens');
const { createMemoryListStore } = require('../application/testing/memoryListStore');
const { LIST_LIMITS } = require('../domain/listQuery');
const { toFullView } = require('../domain/fullView');
const { toOrderKey } = require('../domain/orderKey');
const { loadVariant } = require('../domain/testing/projectPolicies');
const { consistentAt } = require('../domain/testing/readCases');

// Tokens are "token-<uid>"; these uids have an e-mail address, verified
// but for the one in UNVERIFIED.
const EMAILS = {
  'pilot-uid': 'pilot@example.com',
  'other-uid': 'other@example.com',
  'admin-uid': 'admin@example.com',
  'reader-uid': 'reader@example.com',
  'unverified-uid': 'unverified@example.com',
  'ui-admin-uid': 'uiadmin@example.com',
  // In /admins, without the admin flag of the UI
  'server-admin-uid': 'serveradmin@example.com',
  // Another account carrying the pilot's address unverified (e.g. one
  // registered with a password through the public API key)
  'impostor-uid': 'pilot@example.com',
};
const UNVERIFIED = ['unverified-uid', 'impostor-uid'];
const READ_ACCESS = ['reader-uid', 'unverified-uid'];
// What the database answers the routes: /admins decides who is an admin
// and which rows it lists; the flag of the UI (/logins/<uid>/admin) only
// gives full rows where access is shared (every login reads all there).
const STORED_FLAGS = {
  'admins/admin-uid': true,
  'admins/server-admin-uid': true,
  // Without e-mail, in /admins only
  'admins/static-server-admin-uid': true,
  'logins/admin-uid/admin': true,
  'logins/ui-admin-uid/admin': true,
  // A static login without e-mail flagged as admin of the UI only
  'logins/static-admin-uid/admin': true,
};

const PILOT = 'pilot@example.com';
const OTHER = 'other@example.com';

function fakeAuth() {
  return {
    verifyIdToken: jest.fn(async token => {
      if (!token.startsWith('token-')) {
        const error = new Error('bad token');
        error.code = 'auth/argument-error';
        throw error;
      }
      const uid = token.slice('token-'.length);
      return EMAILS[uid] ? { uid, email: EMAILS[uid], email_verified: !UNVERIFIED.includes(uid) } : { uid };
    }),
  };
}

function fakeDb() {
  return {
    ref: path => ({
      once: async () => ({ val: () => STORED_FLAGS[String(path).replace(/^\/+/, '')] ?? null }),
    }),
  };
}

const lsze = loadVariant('lsze');
const lspv = loadVariant('lspv');
// The generated config with the flags of the list view.
const LSZE_CONFIG = { ...lsze.serverConfig, maskContactInformation: false, memberManagement: false };
const LSPV_CONFIG = { ...lspv.serverConfig, maskContactInformation: true, memberManagement: true };

// What the stores answer; set per test.
let data = { departures: {}, arrivals: {} };
let associations = {};
let version = 7;
let limits = LIST_LIMITS;
let listStore;
let changeMarker;
let repository;

function freshPorts() {
  listStore = createMemoryListStore(data);
  changeMarker = { read: jest.fn(async () => version), bump: jest.fn(async () => undefined) };
  repository = {
    loadReaderFacts: jest.fn(async actor => ({
      appUid: actor.uid, admin: actor.isAdmin === true, onReadAccessList: READ_ACCESS.includes(actor.uid),
    })),
    loadLoginAdmin: jest.fn(async actor => STORED_FLAGS[`logins/${actor.uid}/admin`] === true),
    loadMovementAssociations: jest.fn(async refs => new Map(refs
      .filter(ref => Object.prototype.hasOwnProperty.call(associations, `${ref.type}/${ref.key}`))
      .map(ref => [`${ref.type}/${ref.key}`, associations[`${ref.type}/${ref.key}`]]))),
  };
}

// Each request uses the ports of the current test.
const proxy = get => new Proxy({}, {
  get: (_, name) => get()[name],
  has: (_, name) => name in get(),
  ownKeys: () => Reflect.ownKeys(get()),
  getOwnPropertyDescriptor: (_, name) => {
    const descriptor = Object.getOwnPropertyDescriptor(get(), name);
    return descriptor ? { ...descriptor, configurable: true } : undefined;
  },
});
const ports = () => ({
  auth: fakeAuth,
  db: fakeDb,
  repository: proxy(() => repository),
  listStore: proxy(() => listStore),
  changeMarker: proxy(() => changeMarker),
  limits: proxy(() => limits),
});

const movementAt = (type, iso, createdBy, overrides = {}) =>
  consistentAt(type, lsze.policy, iso, createdBy, {
    phone: '0790000000', email: 'test@example.com', privacyPolicyAcceptedAt: '2026-12-01T00:00:00.000Z', ...overrides,
  });

const msOf = iso => Date.parse(iso);

async function startServer(config) {
  const app = express();
  registerMovementListRoutes(app, config, ports());
  return listen(app);
}

describe('functions', () => {
  describe('movements/http/movementListRoutes', () => {
    let personal;
    let shared;

    beforeAll(async () => {
      personal = await startServer(LSZE_CONFIG);
      shared = await startServer(LSPV_CONFIG);
    });

    afterAll(() => Promise.all([personal.close(), shared.close()]));

    beforeEach(() => {
      jest.clearAllMocks();
      data = { departures: {}, arrivals: {} };
      associations = {};
      version = 7;
      limits = LIST_LIMITS;
      freshPorts();
    });

    // Sets the stored movements of the test.
    const store = ({ departures = {}, arrivals = {} }) => {
      data = { departures, arrivals };
      freshPorts();
    };

    const get = (server, path, uid = 'pilot-uid', headers = {}) => server.request(path, {
      headers: { ...(uid ? { Authorization: `Bearer token-${uid}` } : {}), ...headers },
    });

    const expectError = async (response, status, code, details) => {
      expect(response.status).toBe(status);
      expect(response.headers.get('x-request-id')).toBeTruthy();
      const { error } = await response.json();
      expect(error.code).toBe(code);
      if (details !== undefined) {
        expect(error.details).toEqual(details);
      }
      return error;
    };

    const logged = () => JSON.stringify([logger.info.mock.calls, logger.warn.mock.calls, logger.error.mock.calls]);

    describe('GET /api/app/movements/list on personal access', () => {
      const own = movementAt('departure', '2026-12-17T10:00:00.000Z', PILOT);
      const foreign = movementAt('arrival', '2026-12-17T09:00:00.000Z', OTHER, {
        email: 'erika@example.com', feeVat: 3.7,
      });

      it('gives a pilot the own movements in full, never another\'s', async () => {
        store({ departures: { d1: own }, arrivals: { a1: foreign } });

        const response = await get(personal, '/api/app/movements/list?limit=20');

        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(await response.json()).toEqual({
          version: 7,
          movements: [{ ...toFullView('departure', 'd1', own), associatedMovement: null }],
          next: null,
          truncated: false,
        });
      });

      it('is also served without /api', async () => {
        store({ departures: { d1: own } });

        const response = await get(personal, '/app/movements/list?limit=20');

        expect(response.status).toBe(200);
        expect((await response.json()).movements.map(m => m.key)).toEqual(['d1']);
      });

      it('gives an admin every movement in full', async () => {
        store({ departures: { d1: own }, arrivals: { a1: foreign } });

        const body = await (await get(personal, '/api/app/movements/list?limit=20', 'admin-uid')).json();

        expect(body.movements).toEqual([
          { ...toFullView('departure', 'd1', own), associatedMovement: null },
          { ...toFullView('arrival', 'a1', foreign), associatedMovement: null },
        ]);
      });

      it('gives a login with read access every movement, another\'s without createdBy and payment details', async () => {
        store({ departures: { d1: movementAt('departure', '2026-12-17T10:00:00.000Z', 'reader@example.com') }, arrivals: { a1: foreign } });

        const body = await (await get(personal, '/api/app/movements/list?limit=20', 'reader-uid')).json();

        expect(body.movements.map(m => m.key)).toEqual(['d1', 'a1']);
        expect(body.movements[0].createdBy).toBe('reader@example.com');
        expect(body.movements[1]).not.toHaveProperty('createdBy');
        expect(body.movements[1]).not.toHaveProperty('privacyPolicyAcceptedAt');
        expect(body.movements[1]).not.toHaveProperty('feeVat');
        expect(body.movements[1].email).toBe('erika@example.com');
        expect(JSON.stringify(body)).not.toContain(OTHER);
      });

      it('gives a login without e-mail an empty list without reading movements', async () => {
        store({ departures: { d1: movementAt('departure', '2026-12-17T10:00:00.000Z', null) } });

        const response = await get(personal, '/api/app/movements/list?limit=20', 'static-uid');

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ version: 7, movements: [], next: null, truncated: false });
        expect(listStore.calls).toEqual([]);
      });

      // An unverified address may be another pilot's: it owns nothing.
      it('gives a listed address that is not verified an empty list without reading movements', async () => {
        const unverifiedOwn = movementAt('departure', '2026-12-17T10:00:00.000Z', 'unverified@example.com');
        store({ departures: { d1: unverifiedOwn }, arrivals: { a1: foreign } });

        const body = await (await get(personal, '/api/app/movements/list?limit=20', 'unverified-uid')).json();

        expect(body).toEqual({ version: 7, movements: [], next: null, truncated: false });
        expect(listStore.calls).toEqual([]);
      });

      it.each([
        ['a page', '/api/app/movements/list?limit=100'],
        ['a span', '/api/app/movements/list?from=0'],
      ])('gives an unverified account with a pilot\'s address none of the pilot\'s movements in %s', async (_, path) => {
        store({ departures: { d1: own }, arrivals: { a1: movementAt('arrival', '2026-12-17T11:00:00.000Z', PILOT) } });

        const response = await get(personal, path, 'impostor-uid');

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ version: 7, movements: [], next: null, truncated: false });
        expect(listStore.calls).toEqual([]);
      });

      // The admin flag of the UI lives in /logins; the server takes admins
      // from /admins only, as the database rules do.
      it('gives a login with the admin flag of the UI but no /admins entry its own movements only', async () => {
        const uiAdminOwn = movementAt('departure', '2026-12-17T10:00:00.000Z', 'uiadmin@example.com');
        store({ departures: { d1: uiAdminOwn }, arrivals: { a1: foreign } });

        const body = await (await get(personal, '/api/app/movements/list?limit=20', 'ui-admin-uid')).json();

        expect(body.movements).toEqual([{ ...toFullView('departure', 'd1', uiAdminOwn), associatedMovement: null }]);
        expect(JSON.stringify(body)).not.toContain('erika@example.com');
      });

      // The app listed all movements by the UI's flag; an /admins admin
      // without it got the own query (an address) or the unbounded one.
      it('gives an /admins admin without the admin flag of the UI its own movements only, in full', async () => {
        const adminOwn = movementAt('departure', '2026-12-17T10:00:00.000Z', 'serveradmin@example.com');
        store({ departures: { d1: adminOwn }, arrivals: { a1: foreign } });

        const body = await (await get(personal, '/api/app/movements/list?limit=20', 'server-admin-uid')).json();

        expect(body.movements).toEqual([{ ...toFullView('departure', 'd1', adminOwn), associatedMovement: null }]);
        expect(repository.loadLoginAdmin).toHaveBeenCalledTimes(1);
      });

      it('gives an /admins admin without e-mail every movement, without reading the flag of the UI', async () => {
        store({ departures: { d1: own }, arrivals: { a1: foreign } });

        const body = await (await get(personal, '/api/app/movements/list?limit=20', 'static-server-admin-uid')).json();

        expect(body.movements).toEqual([
          { ...toFullView('departure', 'd1', own), associatedMovement: null },
          { ...toFullView('arrival', 'a1', foreign), associatedMovement: null },
        ]);
        expect(repository.loadLoginAdmin).not.toHaveBeenCalled();
      });

      it('reads no flag of the UI for a pilot or a login with read access', async () => {
        store({ departures: { d1: own }, arrivals: { a1: foreign } });

        await get(personal, '/api/app/movements/list?limit=20');
        await get(personal, '/api/app/movements/list?limit=20', 'reader-uid');

        expect(repository.loadLoginAdmin).not.toHaveBeenCalled();
      });

      it('gives a pilot the key of an own partner only', async () => {
        store({
          departures: {
            d1: own,
            d2: movementAt('departure', '2026-12-17T08:00:00.000Z', PILOT),
          },
          arrivals: {
            aOwn: movementAt('arrival', '2026-12-17T11:00:00.000Z', PILOT),
            aForeign: movementAt('arrival', '2026-12-17T12:00:00.000Z', OTHER),
          },
        });
        associations = {
          'departure/d1': { type: 'arrival', key: 'aOwn' },
          'departure/d2': { type: 'arrival', key: 'aForeign' },
          'arrival/aOwn': { type: 'departure', key: 'd1' },
        };

        const body = await (await get(personal, '/api/app/movements/list?limit=20')).json();

        expect(body.movements.map(m => [m.key, m.associatedMovement])).toEqual([
          ['aOwn', { type: 'departure', key: 'd1' }],
          ['d1', { type: 'arrival', key: 'aOwn' }],
          ['d2', { type: 'arrival' }],
        ]);
        expect(JSON.stringify(body)).not.toContain('aForeign');
      });

      it('pages by the cursor of the last answer', async () => {
        store({
          departures: Object.fromEntries([10, 9, 8, 7, 6].map(hour =>
            [`d${hour}`, movementAt('departure', `2026-12-17T${String(hour).padStart(2, '0')}:00:00.000Z`, PILOT)])),
        });

        const first = await (await get(personal, '/api/app/movements/list?limit=2')).json();
        const second = await (await get(personal, `/api/app/movements/list?limit=2&before=${first.next}`)).json();
        const third = await (await get(personal, `/api/app/movements/list?limit=2&before=${second.next}`)).json();

        expect([first.movements.map(m => m.key), first.next]).toEqual([['d10', 'd9'], msOf('2026-12-17T09:00:00.000Z')]);
        expect([second.movements.map(m => m.key), second.next]).toEqual([['d8', 'd7'], msOf('2026-12-17T07:00:00.000Z')]);
        expect([third.movements.map(m => m.key), third.next]).toEqual([['d6'], null]);
      });

      it('answers a span, cut at the window with truncated and the cut as next', async () => {
        limits = { ...LIST_LIMITS, MAX_WINDOW: 2 };
        store({
          departures: Object.fromEntries([10, 9, 8].map(hour =>
            [`d${hour}`, movementAt('departure', `2026-12-17T${String(hour).padStart(2, '0')}:00:00.000Z`, PILOT)])),
        });

        const body = await (await get(personal, `/api/app/movements/list?from=${msOf('2026-12-17T00:00:00.000Z')}`)).json();

        expect(body.movements.map(m => m.key)).toEqual(['d10', 'd9']);
        expect(body.next).toBe(msOf('2026-12-17T09:00:00.000Z'));
        expect(body.truncated).toBe(true);
        expect(listStore.calls[0].args).toEqual({
          owner: PILOT, fromMs: msOf('2026-12-17T00:00:00.000Z'), toMs: null, limit: 3,
        });
      });

      it('answers the version read before the movements', async () => {
        version = 42;
        store({ departures: { d1: own } });

        expect((await (await get(personal, '/api/app/movements/list?limit=1')).json()).version).toBe(42);
      });
    });

    describe('GET /api/app/movements/list on shared access', () => {
      const own = movementAt('departure', '2026-12-17T10:00:00.000Z', PILOT);
      const foreign = movementAt('arrival', '2026-12-17T09:00:00.000Z', OTHER, { phone: '0791234567' });

      it('gives an e-mail login its own movements only, in full', async () => {
        store({ departures: { d1: own }, arrivals: { a1: foreign } });

        const body = await (await get(shared, '/api/app/movements/list?limit=20')).json();

        expect(body.movements).toEqual([{ ...toFullView('departure', 'd1', own), associatedMovement: null }]);
      });

      // Every login reads every movement in full where access is shared:
      // the own scope only narrows the list, and needs no proof.
      it('gives an unverified address its own movements, in full, as everybody reads all', async () => {
        store({ departures: { d1: own }, arrivals: { a1: foreign } });

        const body = await (await get(shared, '/api/app/movements/list?limit=20', 'impostor-uid')).json();

        expect(body.movements).toEqual([{ ...toFullView('departure', 'd1', own), associatedMovement: null }]);
      });

      it('gives a login with read access its own movements only', async () => {
        store({ departures: { d1: movementAt('departure', '2026-12-17T10:00:00.000Z', 'reader@example.com') }, arrivals: { a1: foreign } });

        const body = await (await get(shared, '/api/app/movements/list?limit=20', 'reader-uid')).json();

        expect(body.movements.map(m => m.key)).toEqual(['d1']);
      });

      it('gives a static login without e-mail every movement, masked, with every partner key', async () => {
        store({ departures: { d1: own }, arrivals: { a1: foreign } });
        associations = { 'departure/d1': { type: 'arrival', key: 'aElsewhere' } };

        const body = await (await get(shared, '/api/app/movements/list?limit=20', 'static-uid')).json();

        expect(body.movements.map(m => m.key)).toEqual(['d1', 'a1']);
        body.movements.forEach(movement => {
          expect(movement).not.toHaveProperty('createdBy');
          expect(movement).not.toHaveProperty('privacyPolicyAcceptedAt');
          expect(movement.email).toBe('t**t@e*****e.com');
        });
        expect(body.movements[0].phone).toBe('********00');
        expect(body.movements[1].phone).toBe('********67');
        expect(body.movements[0].associatedMovement).toEqual({ type: 'arrival', key: 'aElsewhere' });
        expect(JSON.stringify(body)).not.toContain(PILOT);
        expect(JSON.stringify(body)).not.toContain(OTHER);
      });

      it('gives a static login with the admin flag of the UI every movement in full, unmasked', async () => {
        const paid = movementAt('arrival', '2026-12-17T09:30:00.000Z', OTHER, {
          paymentMethod: { method: 'invoice', invoiceRecipientName: 'Club' },
        });
        store({ departures: { d1: own }, arrivals: { a1: paid } });

        const body = await (await get(shared, '/api/app/movements/list?limit=20', 'static-admin-uid')).json();

        expect(body.movements).toEqual([
          { ...toFullView('departure', 'd1', own), associatedMovement: null },
          { ...toFullView('arrival', 'a1', paid), associatedMovement: null },
        ]);
        expect(body.movements[0].email).toBe('test@example.com');
        expect(body.movements[1].paymentMethod).toEqual({ method: 'invoice', invoiceRecipientName: 'Club' });
        expect(repository.loadLoginAdmin).toHaveBeenCalledTimes(1);
      });

      it('gives an e-mail login the key of every partner (everybody reads all)', async () => {
        store({ departures: { d1: own } });
        associations = { 'departure/d1': { type: 'arrival', key: 'aForeign' } };

        const body = await (await get(shared, '/api/app/movements/list?limit=20')).json();

        expect(body.movements[0].associatedMovement).toEqual({ type: 'arrival', key: 'aForeign' });
      });

      // The app listed every movement for the UI's flag, and every login
      // reads every movement in full where access is shared.
      it('gives an e-mail login with the admin flag of the UI but no /admins entry every movement in full', async () => {
        const uiAdminOwn = movementAt('departure', '2026-12-17T11:00:00.000Z', 'uiadmin@example.com');
        store({ departures: { d1: own, d2: uiAdminOwn }, arrivals: { a1: foreign } });

        const body = await (await get(shared, '/api/app/movements/list?limit=20', 'ui-admin-uid')).json();

        expect(body.movements).toEqual([
          { ...toFullView('departure', 'd2', uiAdminOwn), associatedMovement: null },
          { ...toFullView('departure', 'd1', own), associatedMovement: null },
          { ...toFullView('arrival', 'a1', foreign), associatedMovement: null },
        ]);
        expect(repository.loadLoginAdmin).toHaveBeenCalledTimes(1);
      });

      it('gives an /admins admin with e-mail but without the admin flag of the UI its own movements only', async () => {
        const adminOwn = movementAt('departure', '2026-12-17T11:00:00.000Z', 'serveradmin@example.com');
        store({ departures: { d1: own, d2: adminOwn }, arrivals: { a1: foreign } });

        const body = await (await get(shared, '/api/app/movements/list?limit=20', 'server-admin-uid')).json();

        expect(body.movements).toEqual([{ ...toFullView('departure', 'd2', adminOwn), associatedMovement: null }]);
      });

      it('gives an admin every movement in full', async () => {
        store({ departures: { d1: own }, arrivals: { a1: foreign } });

        const body = await (await get(shared, '/api/app/movements/list?limit=20', 'admin-uid')).json();

        expect(body.movements[1]).toEqual({ ...toFullView('arrival', 'a1', foreign), associatedMovement: null });
      });
    });

    describe('refusals', () => {
      const ROUTES = [
        ['list', '/api/app/movements/list?limit=20', 'Movement list refused'],
        ['version', '/api/app/movements/version', 'Movement version refused'],
        ['frequent aerodromes', '/api/app/movements/frequent-aerodromes', 'Frequent aerodromes refused'],
      ];

      describe.each(ROUTES)('%s', (_, path, message) => {
        it.each([
          ['guest on personal access', 'guest', true],
          ['kiosk on personal access', 'kiosk', true],
          ['guest on shared access', 'guest', false],
          ['kiosk on shared access', 'kiosk', false],
        ])('answers 403 shared-session to the %s, without reading', async (label, uid, onPersonal) => {
            store({ departures: { d1: movementAt('departure', '2026-12-17T10:00:00.000Z', null) } });

            const response = await get(onPersonal ? personal : shared, path, uid);

            expect(response.headers.get('cache-control')).toBe('no-store');
            const error = await expectError(response, 403, 'permission-denied', { reason: 'shared-session' });
            expect(error.message).toBe('Not available to shared sessions');
            expect(listStore.calls).toEqual([]);
            expect(changeMarker.read).not.toHaveBeenCalled();
            expect(repository.loadReaderFacts).not.toHaveBeenCalled();
            expect(repository.loadMovementAssociations).not.toHaveBeenCalled();
            expect(logger.info).toHaveBeenCalledWith(message, {
              requestId: response.headers.get('x-request-id'), uid, reason: 'shared-session',
            });
          });

        it('answers 401 without a token or with a bad one, without reading', async () => {
          await expectError(await get(personal, path, null), 401, 'unauthenticated');
          await expectError(await personal.request(path, { headers: { Authorization: 'Bearer nonsense' } }), 401, 'unauthenticated');
          expect(listStore.calls).toEqual([]);
          expect(changeMarker.read).not.toHaveBeenCalled();
        });
      });
    });

    describe('tokens of the central login', () => {
      const CENTRAL_LOGIN = {
        issuer: 'https://login.example.ch',
        jwksUri: 'https://login.example.ch/jwks',
        audience: 'flightbox-lsze-test',
      };
      const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const jwks = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'ES256', use: 'sig' }] };
      const loginToken = () => jwt.sign(
        { sub: 'acc-1', email: PILOT, email_verified: true, scope: 'movements:read movements:write profile:read' },
        privateKey,
        { algorithm: 'ES256', issuer: CENTRAL_LOGIN.issuer, audience: CENTRAL_LOGIN.audience, expiresIn: 300, header: { typ: 'at+jwt', kid: 'k1', alg: 'ES256' } }
      );

      it('get 401 on the three routes, also where the project takes them elsewhere', async () => {
        const app = express();
        registerMovementItemRoutes(app, { ...LSZE_CONFIG, centralLogin: CENTRAL_LOGIN }, {
          ...ports(),
          loginTokens: createLoginTokenVerifier(CENTRAL_LOGIN, { fetchImpl: jest.fn(async () => ({ ok: true, status: 200, json: async () => jwks })) }),
        });
        const server = await listen(app);
        try {
          store({ departures: { d1: movementAt('departure', '2026-12-17T10:00:00.000Z', PILOT) } });
          for (const path of ['/api/app/movements/list?limit=20', '/api/app/movements/version', '/api/app/movements/frequent-aerodromes']) {
            // eslint-disable-next-line no-await-in-loop
            const response = await server.request(path, { headers: { Authorization: `Bearer ${loginToken()}` } });
            expect([path, response.status]).toEqual([path, 401]);
            // eslint-disable-next-line no-await-in-loop
            expect((await response.json()).error.code).toBe('unauthenticated');
          }
          expect(listStore.calls).toEqual([]);
          expect(changeMarker.read).not.toHaveBeenCalled();
          expect(repository.loadReaderFacts).not.toHaveBeenCalled();
        } finally {
          await server.close();
        }
      });
    });

    describe('validation', () => {
      it.each([
        ['limit=', { field: 'limit', reason: 'invalid-format' }],
        ['', { field: 'limit', reason: 'required' }],
        ['limit=abc', { field: 'limit', reason: 'invalid-format' }],
        ['limit=1&limit=2', { field: 'limit', reason: 'invalid-format' }],
        ['limit=101', { field: 'limit', reason: 'out-of-range' }],
        ['limit=20&before=9000000000000', { field: 'before', reason: 'out-of-range' }],
        ['from=1&limit=20', { field: 'limit', reason: 'not-allowed' }],
        ['limit=20&to=5', { field: 'to', reason: 'not-allowed' }],
        ['from=5&to=4', { field: 'to', reason: 'before-from' }],
        ['limit=20&mine=true', { field: 'query', reason: 'unknown-parameter' }],
      ])('answers 400 for ?%s with no-store, without reading', async (query, validationError) => {
        const response = await get(personal, `/api/app/movements/list?${query}`);

        expect(response.headers.get('cache-control')).toBe('no-store');
        await expectError(response, 400, 'invalid-argument', { reason: 'validation-failed', validationErrors: [validationError] });
        expect(listStore.calls).toEqual([]);
        expect(changeMarker.read).not.toHaveBeenCalled();
      });

      it('does not echo the name of an unknown parameter', async () => {
        const response = await get(personal, '/api/app/movements/list?limit=20&secretParameter=1');

        expect(JSON.stringify(await response.json())).not.toContain('secretParameter');
      });

      it.each([
        ['/api/app/movements/version?limit=1'],
        ['/api/app/movements/frequent-aerodromes?x=1'],
      ])('answers 400 for any parameter of %s', async (path) => {
        const response = await get(personal, path);

        expect(response.headers.get('cache-control')).toBe('no-store');
        await expectError(response, 400, 'invalid-argument', {
          reason: 'validation-failed', validationErrors: [{ field: 'query', reason: 'unknown-parameter' }],
        });
        expect(changeMarker.read).not.toHaveBeenCalled();
        expect(listStore.calls).toEqual([]);
      });
    });

    describe('logging', () => {
      it('logs a read with ids and counts, never the e-mail address or movement values', async () => {
        store({ departures: { d1: movementAt('departure', '2026-12-17T10:00:00.000Z', PILOT, { lastname: 'Secretname' }) } });

        const response = await get(personal, '/api/app/movements/list?limit=20');

        expect(response.status).toBe(200);
        expect(logger.info).toHaveBeenCalledTimes(1);
        expect(logger.info).toHaveBeenCalledWith('Movement list read', {
          requestId: response.headers.get('x-request-id'), uid: 'pilot-uid', mode: 'page', count: 1, next: null, truncated: false,
        });
        expect(logger.warn).not.toHaveBeenCalled();
        expect(logged()).not.toContain(PILOT);
        expect(logged()).not.toContain('Secretname');
        expect(logged()).not.toContain('token-');
      });

      it('logs a span read with its mode', async () => {
        const response = await get(personal, '/api/app/movements/list?from=0', 'admin-uid');

        expect(logger.info).toHaveBeenCalledWith('Movement list read', {
          requestId: response.headers.get('x-request-id'), uid: 'admin-uid', mode: 'span', count: 0, next: null, truncated: false,
        });
      });

      it('logs the keys of stored movements it does not list', async () => {
        store({
          departures: {
            good: movementAt('departure', '2026-12-17T10:00:00.000Z', null),
            float: movementAt('departure', '2026-12-17T11:00:00.000Z', null, { negativeTimestamp: -msOf('2026-12-17T11:00:00.000Z') - 0.5 }),
            noDate: movementAt('departure', '2026-12-17T12:00:00.000Z', null, { dateTime: undefined, lastname: 'Secretname' }),
          },
        });

        const response = await get(personal, '/api/app/movements/list?limit=20', 'admin-uid');

        expect((await response.json()).movements.map(m => m.key)).toEqual(['good']);
        expect(logger.warn).toHaveBeenCalledTimes(1);
        const [message, context] = logger.warn.mock.calls[0];
        expect(message).toBe('Movement list skipped stored movements');
        expect({ ...context, keys: [...context.keys].sort() }).toEqual({
          requestId: response.headers.get('x-request-id'), count: 2, keys: ['float', 'noDate'],
        });
        expect(logged()).not.toContain('Secretname');
      });

      it('logs a tie group cut at the limit', async () => {
        limits = { ...LIST_LIMITS, MAX_TIE: 2 };
        const at = '2026-12-17T10:00:00.000Z';
        store({ departures: Object.fromEntries(['t1', 't2', 't3', 't4'].map(key => [key, movementAt('departure', at, null)])) });

        const response = await get(personal, '/api/app/movements/list?limit=1', 'admin-uid');

        const body = await response.json();
        expect(body.truncated).toBe(true);
        expect(logger.warn).toHaveBeenCalledWith('Movement list tie truncated', {
          requestId: response.headers.get('x-request-id'), type: 'departure', ms: msOf(at),
        });
      });

      it('logs nothing for a version or frequent aerodromes answer', async () => {
        await get(personal, '/api/app/movements/version');
        await get(personal, '/api/app/movements/frequent-aerodromes');

        expect(logger.info).not.toHaveBeenCalled();
        expect(logger.warn).not.toHaveBeenCalled();
        expect(logger.error).not.toHaveBeenCalled();
      });
    });

    describe('compression', () => {
      it('compresses a large answer for a caller that accepts gzip', async () => {
        store({
          departures: Object.fromEntries(Array.from({ length: 20 }, (_, i) =>
            [`d${String(i).padStart(2, '0')}`, movementAt('departure', new Date(msOf('2026-12-17T10:00:00.000Z') - i * 60000).toISOString(), PILOT)])),
        });

        const response = await get(personal, '/api/app/movements/list?limit=20', 'pilot-uid', { 'Accept-Encoding': 'gzip' });

        expect(response.status).toBe(200);
        expect(response.headers.get('content-encoding')).toBe('gzip');
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect((await response.json()).movements).toHaveLength(20);
      });
    });

    describe('GET /api/app/movements/version', () => {
      it('answers the version to any signed-in user but guest and kiosk', async () => {
        version = 42;
        for (const uid of ['pilot-uid', 'admin-uid', 'static-uid', 'reader-uid']) {
          // eslint-disable-next-line no-await-in-loop
          const response = await get(personal, '/api/app/movements/version', uid);
          expect([uid, response.status]).toEqual([uid, 200]);
          expect(response.headers.get('cache-control')).toBe('no-store');
          // eslint-disable-next-line no-await-in-loop
          expect(await response.json()).toEqual({ version: 42 });
        }
        expect(listStore.calls).toEqual([]);
      });

      it('is also served without /api', async () => {
        const response = await get(shared, '/app/movements/version');

        expect(await response.json()).toEqual({ version: 7 });
      });

      it('answers 500 when the marker cannot be read', async () => {
        changeMarker.read.mockRejectedValue(new Error('unavailable'));

        const response = await get(personal, '/api/app/movements/version');

        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({ error: { code: 'internal', message: 'Internal error' } });
      });
    });

    describe('GET /api/app/movements/frequent-aerodromes', () => {
      it('answers the caller\'s own most frequent aerodromes', async () => {
        store({
          departures: {
            d1: movementAt('departure', '2026-12-17T10:00:00.000Z', PILOT, { location: 'LSZR' }),
            d2: movementAt('departure', '2026-12-17T11:00:00.000Z', PILOT, { location: 'lszr' }),
            d3: movementAt('departure', '2026-12-17T12:00:00.000Z', PILOT, { location: 'LSZE' }),
            d4: movementAt('departure', '2026-12-17T13:00:00.000Z', OTHER, { location: 'LSGG' }),
          },
          arrivals: { a1: movementAt('arrival', '2026-12-17T09:00:00.000Z', PILOT, { location: 'LSZB' }) },
        });

        const response = await get(personal, '/api/app/movements/frequent-aerodromes');

        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(await response.json()).toEqual({ aerodromes: ['LSZR', 'LSZB'] });
        expect(listStore.calls.map(call => call.args.owner)).toEqual([PILOT, PILOT]);
      });

      it('is also served without /api', async () => {
        expect(await (await get(personal, '/app/movements/frequent-aerodromes')).json()).toEqual({ aerodromes: [] });
      });

      it('answers none to an unverified account with a pilot\'s address, without reading', async () => {
        store({ departures: { d1: movementAt('departure', '2026-12-17T10:00:00.000Z', PILOT, { location: 'LSZR' }) } });

        const response = await get(personal, '/api/app/movements/frequent-aerodromes', 'impostor-uid');

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ aerodromes: [] });
        expect(listStore.calls).toEqual([]);
      });

      it('answers an unverified address its own frequent aerodromes where access is shared', async () => {
        store({ departures: { d1: movementAt('departure', '2026-12-17T10:00:00.000Z', PILOT, { location: 'LSZR' }) } });

        const response = await get(shared, '/api/app/movements/frequent-aerodromes', 'impostor-uid');

        expect(await response.json()).toEqual({ aerodromes: ['LSZR'] });
      });

      it('answers none to a login without e-mail, without reading', async () => {
        const response = await get(shared, '/api/app/movements/frequent-aerodromes', 'static-uid');

        expect(await response.json()).toEqual({ aerodromes: [] });
        expect(listStore.calls).toEqual([]);
      });

      it('answers 500 when the read fails', async () => {
        listStore = createMemoryListStore({}, { failQueries: new Error('unavailable') });

        const response = await get(personal, '/api/app/movements/frequent-aerodromes');

        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({ error: { code: 'internal', message: 'Internal error' } });
      });
    });

    describe('a config without the list flags', () => {
      it.each([
        ['maskContactInformation'], ['memberManagement'], ['loginForm'],
      ])('answers 500 on the list when %s is missing, and logs it', async (field) => {
        const config = { ...LSZE_CONFIG };
        delete config[field];
        const server = await startServer(config);
        try {
          const response = await get(server, '/api/app/movements/list?limit=20');

          expect(response.status).toBe(500);
          expect(response.headers.get('cache-control')).toBe('no-store');
          expect(await response.json()).toEqual({ error: { code: 'internal', message: 'Internal error' } });
          expect(logger.error).toHaveBeenCalledWith('API request failed', expect.anything());
        } finally {
          await server.close();
        }
      });
    });

    // The view of others' rows is built from the generated config of the
    // project: member numbers with memberManagement, the customs fields
    // where access is shared, masking with maskContactInformation.
    describe('the fields of others\' rows follow the project\'s config', () => {
      const BOTH = [
        'dateTime', 'immatriculation', 'aircraftType', 'aircraftCategory', 'mtow', 'lastname', 'firstname', 'email',
        'phone', 'passengerCount', 'location', 'locationName', 'locationCountry', 'flightType', 'runway', 'remarks',
        'anonymized',
      ];
      const ARRIVAL_SHOWN = [...BOTH, 'landingCount', 'goAroundCount', 'arrivalRoute', 'landingFeeTotal',
        'goAroundFeeTotal', 'feeTotalGross', 'paymentMethod'];
      const foreignArrival = paymentMethod => movementAt('arrival', '2026-12-17T09:00:00.000Z', OTHER, {
        memberNr: '4711',
        customsFormId: 'form-1',
        customsFormUrl: 'https://customs.example.com/f/1',
        landingFeeSingle: 20,
        landingFeeCode: 'L1',
        feeVat: 3.7,
        feeTotalNet: 46.3,
        locationTimezone: 'Europe/Zurich',
        paymentMethod,
        unknownChild: 'secret@hidden.example',
      });

      it('gives a login with read access on personal access the shown fields only, no member number or customs', async () => {
        store({ arrivals: { a1: foreignArrival({ method: 'invoice', invoiceRecipientName: 'Secret Club' }) } });

        const body = await (await get(personal, '/api/app/movements/list?limit=20', 'reader-uid')).json();

        const [row] = body.movements;
        expect(row.key).toBe('a1');
        expect(Object.keys(row).filter(field => ![...ARRIVAL_SHOWN, 'type', 'key', 'associatedMovement'].includes(field)))
          .toEqual([]);
        expect(row.paymentMethod).toEqual({});
        expect(row.email).toBe('test@example.com');
        const json = JSON.stringify(body);
        ['Secret Club', 'invoice', '4711', 'form-1', 'customs.example.com', 'Europe/Zurich', 'secret@hidden.example', OTHER]
          .forEach(value => expect(json).not.toContain(value));
      });

      it('gives a static login on shared access the member number and the customs fields, masked, the payment state only', async () => {
        store({ arrivals: { a1: foreignArrival({ method: 'card', status: 'pending', invoiceRecipientName: 'Secret Club' }) } });

        const body = await (await get(shared, '/api/app/movements/list?limit=20', 'static-uid')).json();

        const [row] = body.movements;
        expect(row).toMatchObject({
          key: 'a1', memberNr: '4711', customsFormId: 'form-1', customsFormUrl: 'https://customs.example.com/f/1',
          email: 't**t@e*****e.com', phone: '********00',
        });
        expect(row.paymentMethod).toEqual({ status: 'pending' });
        expect(Object.keys(row).filter(field => ![...ARRIVAL_SHOWN, 'memberNr', 'customsFormId', 'customsFormUrl', 'type',
          'key', 'associatedMovement'].includes(field))).toEqual([]);
        const json = JSON.stringify(body);
        ['Secret Club', 'card', 'Europe/Zurich', 'secret@hidden.example', OTHER, '0790000000']
          .forEach(value => expect(json).not.toContain(value));
      });
    });

    describe('answers never carry createdBy of others', () => {
      it.each([
        ['a pilot', true, 'pilot-uid'],
        ['a login with read access', true, 'reader-uid'],
        ['an e-mail login on shared access', false, 'pilot-uid'],
        ['a static login on shared access', false, 'static-uid'],
      ])('for %s', async (_, onPersonal, uid) => {
        store({
          departures: { d1: movementAt('departure', '2026-12-17T10:00:00.000Z', OTHER) },
          arrivals: {
            a1: movementAt('arrival', '2026-12-17T09:00:00.000Z', 'third@example.com', {
              createdBy_orderKey: toOrderKey(PILOT, -msOf('2026-12-17T09:00:00.000Z')),
            }),
          },
        });

        const body = await (await get(onPersonal ? personal : shared, '/api/app/movements/list?limit=20', uid)).json();

        expect(JSON.stringify(body)).not.toContain(OTHER);
        expect(JSON.stringify(body)).not.toContain('third@example.com');
      });
    });

    describe('registration', () => {
      const routesOf = app => app.router.stack
        .filter(layer => layer.route)
        .map(layer => [Object.keys(layer.route.methods).sort(), layer.route.path, layer.route.stack.length]);

      it('registers the three GET routes, with and without /api, behind requestId and appAuth', () => {
        const app = express();
        registerMovementListRoutes(app, LSZE_CONFIG, ports());

        expect(routesOf(app)).toEqual([
          [['get'], ['/app/movements/list', '/api/app/movements/list'], 3],
          [['get'], ['/app/movements/version', '/api/app/movements/version'], 3],
          [['get'], ['/app/movements/frequent-aerodromes', '/api/app/movements/frequent-aerodromes'], 3],
        ]);
        app.router.stack.filter(layer => layer.route).forEach(layer => {
          expect(layer.route.stack[0].handle.name).toBe('requestId');
        });
      });

      it('is registered at the end of the item routes, so on every project', () => {
        const app = express();
        registerMovementItemRoutes(app, LSZE_CONFIG, ports());

        expect(routesOf(app).map(([methods, paths]) => [methods, paths[0]])).toEqual([
          [['get'], '/app/movements/:type/:key'],
          [['delete'], '/app/movements/:type/:key'],
          [['get'], '/app/movements/list'],
          [['get'], '/app/movements/version'],
          [['get'], '/app/movements/frequent-aerodromes'],
        ]);
      });

      it('is part of the movement routes once', () => {
        const app = express();
        registerMovementRoutes(app, LSZE_CONFIG, ports());

        const paths = routesOf(app).map(([, routePaths]) => routePaths[0]);
        expect(paths.filter(path => path === '/app/movements/list')).toHaveLength(1);
        expect(paths.filter(path => path === '/app/movements/version')).toHaveLength(1);
        expect(paths.filter(path => path === '/app/movements/frequent-aerodromes')).toHaveLength(1);
      });

      it('is exported by the movements module', () => {
        expect(movementsModule.registerMovementListRoutes).toBe(registerMovementListRoutes);
      });
    });
  });
});
