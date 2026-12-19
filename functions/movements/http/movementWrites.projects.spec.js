/** @jest-environment node */
'use strict';

// The movement writes over HTTP with each deployed project's own generated
// config: the web app saves every movement through these routes on every
// project, so every login that may write today must still be able to, and
// every login that may not must still be refused, as the database rules
// decide where the app wrote directly.

jest.mock('firebase-functions/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));
jest.mock('firebase-admin/app', () => ({ getApp: jest.fn() }));

const express = require('express');
const { registerMovementRoutes } = require('./movementRoutes');
const { createLoginTokenVerifier } = require('../../api/http/loginTokens');
const { listen } = require('../../api/http/testing/listen');
const { buildMovementPolicy } = require('../domain/policy');
const { buildServerConfigFor } = require('../../../tasks/generateServerConfig');
const { getAirstatType } = require('../../reports/airstat/tables');
const { DEPLOYED_PROJECTS } = require('../domain/testing/deployedProjects');
const {
  departureInput, arrivalInput, stored, LOCK_DATE, LOCK_DATE_ISO, BEFORE_LOCK,
} = require('../domain/testing/movementCases');

const KEY = '-Nabc123_XYZ-def4567';

// Tokens are "token-<uid>"; these uids have an e-mail address. Only
// unverified-uid has not proven it (email_verified false).
const EMAILS = {
  'pilot-uid': 'pilot@example.com',
  'other-uid': 'other@example.com',
  'admin-uid': 'admin@example.com',
  'unverified-uid': 'pilot@example.com',
};
const UNVERIFIED = new Set(['unverified-uid']);
const ADMINS = { 'admin-uid': true };
const REVOKED_TOKEN = 'token-revoked-uid';

function fakeAuth() {
  return {
    verifyIdToken: jest.fn(async (token, checkRevoked) => {
      if (token === REVOKED_TOKEN && checkRevoked === true) {
        const error = new Error('revoked');
        error.code = 'auth/id-token-revoked';
        throw error;
      }
      if (!token.startsWith('token-')) {
        const error = new Error('bad token');
        error.code = 'auth/argument-error';
        throw error;
      }
      const uid = token.slice('token-'.length);
      return EMAILS[uid] ? { uid, email: EMAILS[uid], email_verified: !UNVERIFIED.has(uid) } : { uid };
    }),
  };
}

function fakeDb() {
  return {
    ref: path => ({
      once: async () => ({ val: () => ADMINS[path.replace('/admins/', '')] ?? null }),
    }),
  };
}

// In-memory repository: `movements` maps "<type>/<key>" to the movement.
function fakeRepository({ movements = {}, settings = {} } = {}) {
  return {
    movements,
    findMovement: jest.fn(async (type, key) => movements[`${type}/${key}`] ?? null),
    loadWriteSettings: jest.fn(async () => ({ lockDate: null, lockDateIso: null, customsBaseUrl: null, ...settings })),
    createMovement: jest.fn(async () => 'new-key'),
    updateMovement: jest.fn(async () => undefined),
    loadReaderFacts: jest.fn(async actor => ({
      appUid: actor.uid, admin: actor.isAdmin === true, onReadAccessList: actor.uid === 'other-uid',
    })),
    listMovements: jest.fn(async () => []),
    loadMovementAssociations: jest.fn(async () => new Map()),
    loadBasedAircraft: jest.fn(async () => new Set()),
    findMovementOwners: jest.fn(async () => new Map()),
    findMovementTimes: jest.fn(async () => new Map()),
  };
}

// A token of the central login as appAuth tells it apart from an ID token
// (three base64url parts).
const LOGIN_TOKEN = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJwaWxvdC1zdWIifQ.c2lnbmF0dXJl';
// A verifier that accepts LOGIN_TOKEN, with the identity loginTokens.js
// gives appAuth.
const acceptingVerifier = () => ({
  isLoginToken: () => true,
  verify: async () => ({ sub: 'pilot-sub', email: 'pilot@example.com', scopes: ['movements:write'] }),
});

describe('functions', () => {
  describe('movements/http movement writes on every deployed project', () => {
    describe.each(DEPLOYED_PROJECTS)('%s (%s)', (project, env) => {
      const config = buildServerConfigFor(project, env);
      const policy = buildMovementPolicy(config);
      const personal = policy.personalAccess;
      const category = policy.aircraftCategories.find(name =>
        config.enabledFlightTypes.some(type => getAirstatType(type, name) !== undefined));
      const wizard = {
        aircraftCategory: category,
        flightType: config.enabledFlightTypes.find(type => getAirstatType(type, category) !== undefined),
      };
      const departure = overrides => departureInput(policy, { ...wizard, ...overrides });
      const arrival = overrides => arrivalInput(policy, { ...wizard, ...overrides });
      const storeDeparture = (key, overrides = {}) => {
        repository.movements[`departure/${key}`] = stored('departure', policy, { ...wizard, ...overrides });
      };

      let server;
      let repository;

      beforeAll(async () => {
        const app = express();
        registerMovementRoutes(app, config, {
          auth: fakeAuth,
          db: fakeDb,
          repository: new Proxy({}, { get: (_, method) => repository[method] }),
          loginTokens: null,
        });
        server = await listen(app);
      });

      afterAll(() => server.close());

      beforeEach(() => {
        jest.clearAllMocks();
        repository = fakeRepository();
      });

      const send = (method, path, { uid = 'pilot-uid', token, body, target = server } = {}) => {
        const bearer = token !== undefined ? token : (uid ? `token-${uid}` : null);
        return target.request(path, {
          method,
          headers: {
            'Content-Type': 'application/json',
            ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
          },
          body: JSON.stringify(body),
        });
      };
      const create = (uid, body = departure()) => send('POST', '/api/app/movements/departures', { uid, body });
      const edit = (uid, key, body = { remarks: 'changed' }) =>
        send('PATCH', `/api/app/movements/departures/${key}`, { uid, body });

      const notOwner = {
        error: {
          code: 'permission-denied',
          message: 'Not allowed to write this movement',
          details: { reason: 'not-owner' },
        },
      };

      it('lets a pilot create and edit their own movement', async () => {
        const created = await create('pilot-uid');
        storeDeparture(KEY, { createdBy: 'pilot@example.com' });
        const edited = await edit('pilot-uid', KEY, departure({ remarks: 'changed' }));

        expect(created.status).toBe(201);
        expect(await created.json()).toEqual({ key: 'new-key' });
        expect(edited.status).toBe(200);
        expect(await edited.json()).toEqual({ key: KEY });
        expect(repository.createMovement).toHaveBeenCalledWith('departure',
          expect.objectContaining({ createdBy: 'pilot@example.com' }), expect.objectContaining({ uid: 'pilot-uid' }));
      });

      it('lets an admin edit another pilot\'s movement and keeps its owner', async () => {
        storeDeparture(KEY, { createdBy: 'other@example.com' });

        const response = await edit('admin-uid', KEY, departure({ remarks: 'checked' }));

        expect(response.status).toBe(200);
        const [, key, patch, writer] = repository.updateMovement.mock.calls[0];
        expect(key).toBe(KEY);
        expect(patch).not.toHaveProperty('createdBy');
        expect(writer).toEqual(expect.objectContaining({ uid: 'admin-uid', isAdmin: true }));
      });

      it('refuses another pilot\'s movement to a login with read access', async () => {
        storeDeparture(KEY, { createdBy: 'pilot@example.com' });

        const response = await edit('other-uid', KEY);

        if (personal) {
          expect(response.status).toBe(403);
          expect(await response.json()).toEqual(notOwner);
          expect(repository.updateMovement).not.toHaveBeenCalled();
        } else {
          expect(response.status).toBe(200);
          expect(repository.updateMovement).toHaveBeenCalledTimes(1);
        }
      });

      it('refuses an account whose e-mail address is not verified', async () => {
        const response = await create('unverified-uid');

        if (personal) {
          expect(response.status).toBe(403);
          expect(await response.json()).toEqual(notOwner);
          expect(repository.createMovement).not.toHaveBeenCalled();
        } else {
          expect(response.status).toBe(201);
          expect(repository.createMovement).toHaveBeenCalledTimes(1);
        }
      });

      it.each(['guest', 'kiosk'])('lets %s create and edit movements without owner, not owned ones', async uid => {
        storeDeparture(KEY);
        storeDeparture('owned', { createdBy: 'pilot@example.com' });

        const created = await create(uid);
        const ownerless = await edit(uid, KEY);
        const owned = await edit(uid, 'owned');

        expect(created.status).toBe(201);
        const [, movement] = repository.createMovement.mock.calls[0];
        expect(movement).not.toHaveProperty('createdBy');
        expect(ownerless.status).toBe(200);
        if (personal) {
          expect(owned.status).toBe(403);
          expect(await owned.json()).toEqual(notOwner);
          expect(repository.updateMovement).toHaveBeenCalledTimes(1);
        } else {
          expect(owned.status).toBe(200);
          expect(repository.updateMovement).toHaveBeenCalledTimes(2);
        }
      });

      it('refuses a write without a valid token', async () => {
        storeDeparture(KEY, { createdBy: 'pilot@example.com' });
        const unauthenticated = (message) => ({ error: { code: 'unauthenticated', message } });

        const none = await send('POST', '/api/app/movements/departures', { uid: null, body: departure() });
        const bad = await send('POST', '/api/app/movements/departures', { token: 'x', body: departure() });
        const revoked = await send('PATCH', `/api/app/movements/departures/${KEY}`, { token: REVOKED_TOKEN, body: { remarks: 'x' } });

        expect([none.status, bad.status, revoked.status]).toEqual([401, 401, 401]);
        expect(await none.json()).toEqual(unauthenticated('Authentication required'));
        expect(await bad.json()).toEqual(unauthenticated('Invalid or expired ID token'));
        expect(await revoked.json()).toEqual(unauthenticated('Invalid or expired ID token'));
        expect(repository.createMovement).not.toHaveBeenCalled();
        expect(repository.updateMovement).not.toHaveBeenCalled();
      });

      (config.centralLogin ? it.skip : it)(
        'refuses an access token of the central login where the project does not set centralLogin', async () => {
          // Built as functions/api/index.js builds it.
          const loginTokens = createLoginTokenVerifier(config.centralLogin);
          expect(loginTokens).toBeNull();
          const app = express();
          registerMovementRoutes(app, config, { auth: fakeAuth, db: fakeDb, repository, loginTokens });
          const routes = await listen(app);
          // Control: the same request where a verifier accepts the token.
          const controlApp = express();
          registerMovementRoutes(controlApp, config, {
            auth: fakeAuth, db: fakeDb, repository, loginTokens: acceptingVerifier(),
          });
          const control = await listen(controlApp);
          try {
            const refused = await send('POST', '/api/app/movements/departures', { token: LOGIN_TOKEN, body: departure(), target: routes });
            const accepted = await send('POST', '/api/app/movements/departures', { token: LOGIN_TOKEN, body: departure(), target: control });

            expect(refused.status).toBe(401);
            expect(accepted.status).not.toBe(401);
            expect(repository.createMovement).toHaveBeenCalledTimes(1);
          } finally {
            await Promise.all([routes.close(), control.close()]);
          }
        });

      it('lets a pilot create and edit an arrival, on both paths', async () => {
        const created = await send('POST', '/app/movements/arrivals', { body: arrival() });
        repository.movements[`arrival/${KEY}`] = stored('arrival', policy, { ...wizard, createdBy: 'pilot@example.com' });
        const edited = await send('PATCH', `/api/app/movements/arrivals/${KEY}`, { body: arrival({ remarks: 'changed' }) });

        expect([created.status, edited.status]).toEqual([201, 200]);
        expect(await created.json()).toEqual({ key: 'new-key' });
        expect(await edited.json()).toEqual({ key: KEY });
        expect(repository.createMovement).toHaveBeenCalledWith('arrival',
          expect.objectContaining({ createdBy: 'pilot@example.com' }), expect.objectContaining({ uid: 'pilot-uid' }));
        expect(repository.updateMovement).toHaveBeenCalledWith('arrival', KEY,
          expect.not.objectContaining({ paymentMethod: expect.anything() }), expect.objectContaining({ uid: 'pilot-uid' }));
      });

      it('records an admin\'s own movement under the admin\'s e-mail address', async () => {
        const response = await create('admin-uid');

        expect(response.status).toBe(201);
        const [, movement] = repository.createMovement.mock.calls[0];
        expect(movement.createdBy).toBe('admin@example.com');
        expect(movement.createdBy_orderKey.startsWith('admin@example.com_')).toBe(true);
      });

      it('takes the owner from the token, never from the body', async () => {
        const response = await create('pilot-uid', departure({ createdBy: 'other@example.com' }));

        // The body's createdBy is ignored (the server derives it), so the
        // write is the caller's own and not someone else's.
        expect(response.status).toBe(201);
        const [, movement] = repository.createMovement.mock.calls[0];
        expect(movement.createdBy).toBe('pilot@example.com');
      });

      (personal ? it.skip : it)('lets a static shared login without e-mail create and edit any movement', async () => {
        storeDeparture('owned', { createdBy: 'pilot@example.com' });

        const created = await create('foo');
        const owned = await edit('foo', 'owned');

        expect([created.status, owned.status]).toEqual([201, 200]);
        const [, movement] = repository.createMovement.mock.calls[0];
        expect(movement).not.toHaveProperty('createdBy');
        expect(movement).not.toHaveProperty('createdBy_orderKey');
        const [, , patch] = repository.updateMovement.mock.calls[0];
        expect(patch).not.toHaveProperty('createdBy');
      });

      it('answers 404 to an edit of a movement that no longer exists, for admins too', async () => {
        for (const uid of ['pilot-uid', 'admin-uid']) {
          const response = await edit(uid, 'deleted-key', departure({ remarks: 'late edit' }));

          expect([uid, response.status]).toEqual([uid, 404]);
          expect(await response.json()).toEqual({
            error: { code: 'not-found', message: 'Movement not found', details: { reason: 'not-found' } },
          });
        }
        expect(repository.updateMovement).not.toHaveBeenCalled();
        expect(repository.createMovement).not.toHaveBeenCalled();
      });

      it('refuses what the wizard never sends: a payment method, an unknown field and a server-owned order key', async () => {
        const payment = await send('POST', '/api/app/movements/arrivals', {
          body: arrival({ paymentMethod: { method: 'cash' } }),
        });
        const unknown = await create('pilot-uid', departure({ hacked: true }));

        expect([payment.status, unknown.status]).toEqual([400, 400]);
        expect((await payment.json()).error.details.validationErrors)
          .toEqual(expect.arrayContaining([expect.objectContaining({ field: 'paymentMethod' })]));
        expect((await unknown.json()).error.details.validationErrors)
          .toEqual([{ field: 'hacked', reason: 'unknown-field' }]);
        expect(repository.createMovement).not.toHaveBeenCalled();
      });

      (config.centralLogin ? it : it.skip)(
        'keeps the central login\'s access where the project sets centralLogin', async () => {
          const tokenWith = scopes => ({
            isLoginToken: () => true,
            verify: async () => ({ sub: 'pilot-sub', email: 'pilot@example.com', scopes }),
          });
          const serve = async loginTokens => {
            const app = express();
            registerMovementRoutes(app, config, { auth: fakeAuth, db: fakeDb, repository, loginTokens });
            return listen(app);
          };
          const writer = await serve(tokenWith(['movements:write']));
          const reader = await serve(tokenWith(['movements:read']));
          try {
            storeDeparture('own', { createdBy: 'pilot@example.com' });
            storeDeparture('foreign', { createdBy: 'other@example.com' });

            const created = await send('POST', '/api/app/movements/departures',
              { token: LOGIN_TOKEN, body: departure(), target: writer });
            const own = await send('PATCH', '/api/app/movements/departures/own',
              { token: LOGIN_TOKEN, body: { remarks: 'x' }, target: writer });
            const foreign = await send('PATCH', '/api/app/movements/departures/foreign',
              { token: LOGIN_TOKEN, body: { remarks: 'x' }, target: writer });
            const withoutScope = await send('POST', '/api/app/movements/departures',
              { token: LOGIN_TOKEN, body: departure(), target: reader });

            expect([created.status, own.status, withoutScope.status]).toEqual([201, 200, 403]);
            expect(foreign.status).toBe(personal ? 403 : 200);
            expect((await withoutScope.json()).error.details).toEqual({ reason: 'insufficient-scope' });
            expect(repository.createMovement).toHaveBeenCalledTimes(1);
            expect(repository.createMovement).toHaveBeenCalledWith('departure',
              expect.objectContaining({ createdBy: 'pilot@example.com' }), expect.objectContaining({ uid: 'login:pilot-sub' }));
          } finally {
            await Promise.all([writer.close(), reader.close()]);
          }
        });

      it('answers a locked movement with 409 also for admins', async () => {
        repository = fakeRepository({ settings: { lockDate: LOCK_DATE, lockDateIso: LOCK_DATE_ISO } });
        storeDeparture(KEY, {
          createdBy: 'pilot@example.com', dateTime: BEFORE_LOCK, negativeTimestamp: -Date.parse(BEFORE_LOCK),
        });
        const locked = {
          error: { code: 'failed-precondition', message: 'Movement is locked', details: { reason: 'movement-locked' } },
        };

        for (const uid of ['pilot-uid', 'admin-uid']) {
          const created = await create(uid, departure({ dateTime: BEFORE_LOCK }));
          const edited = await edit(uid, KEY);

          expect([uid, created.status, edited.status]).toEqual([uid, 409, 409]);
          expect(await created.json()).toEqual(locked);
          expect(await edited.json()).toEqual(locked);
        }
        expect(repository.createMovement).not.toHaveBeenCalled();
        expect(repository.updateMovement).not.toHaveBeenCalled();
      });

      it('sends Cache-Control: no-store on saved and refused writes', async () => {
        const saved = await create('pilot-uid');
        const invalid = await create('pilot-uid', departure({ mtow: 0 }));
        const unauthenticated = await create(null);

        expect([saved.status, invalid.status, unauthenticated.status]).toEqual([201, 400, 401]);
        [saved, invalid, unauthenticated].forEach(response =>
          expect(response.headers.get('cache-control')).toBe('no-store'));
      });

      it('refuses guest and kiosk on the period list, with no-store', async () => {
        const query = new URLSearchParams({ from: '2026-11-20T00:00:00.000Z', to: '2026-11-20T23:59:59.999Z' });

        for (const uid of ['guest', 'kiosk']) {
          const response = await send('GET', `/api/app/movements?${query}`, { uid });

          expect([uid, response.status]).toEqual([uid, 403]);
          expect(response.headers.get('cache-control')).toBe('no-store');
          expect(await response.json()).toEqual({
            error: {
              code: 'permission-denied',
              message: 'Not available to shared sessions',
              details: { reason: 'shared-session' },
            },
          });
        }
        expect(repository.loadReaderFacts).not.toHaveBeenCalled();
        expect(repository.listMovements).not.toHaveBeenCalled();

        const pilot = await send('GET', `/api/app/movements?${query}`, { uid: 'pilot-uid' });

        expect(pilot.status).toBe(200);
        expect(repository.listMovements).toHaveBeenCalledWith('departure',
          expect.objectContaining({ owner: personal ? 'pilot@example.com' : null }),
          { uid: 'pilot-uid', email: 'pilot@example.com', emailVerified: true });
      });
    });
  });
});
