/** @jest-environment node */
'use strict';

jest.mock('firebase-functions/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));
jest.mock('firebase-admin/app', () => ({ getApp: jest.fn() }));

const express = require('express');
const logger = require('firebase-functions/logger');
const { registerMovementRoutes, registerMovementItemRoutes, MOVEMENT_PATHS } = require('./movementRoutes');
const movementsModule = require('../index');
const { LOGIN_UID_PREFIX } = require('../../api/http/appAuth');
const { CENTRAL_LOGIN_UID_PREFIX } = require('../domain/fullView');
const { movementWriteStore } = require('../application/testing/movementWriteStore');
const { listen } = require('../../api/http/testing/listen');
const { loadVariant } = require('../domain/testing/projectPolicies');
const {
  departureInput, arrivalInput, stored, DATE_TIME, LOCK_DATE, LOCK_DATE_ISO, BEFORE_LOCK,
} = require('../domain/testing/movementCases');
const { toOrderKey } = require('../domain/orderKey');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { createLoginTokenVerifier } = require('../../api/http/loginTokens');

const KEY = '-Nabc123_XYZ-def4567';
const NEGATIVE_TIMESTAMP = -Date.parse(DATE_TIME);

// Tokens are "token-<uid>"; these uids have an e-mail address, verified
// (signed in with an e-mail code).
const EMAILS = {
  'pilot-uid': 'pilot@example.com',
  'other-uid': 'other@example.com',
  'admin-uid': 'admin@example.com',
};
const ADMINS = { 'admin-uid': true };

function fakeAuth() {
  return {
    verifyIdToken: jest.fn(async token => {
      if (!token.startsWith('token-')) {
        const error = new Error('bad token');
        error.code = 'auth/argument-error';
        throw error;
      }
      const uid = token.slice('token-'.length);
      return EMAILS[uid] ? { uid, email: EMAILS[uid], email_verified: true } : { uid };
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
// The movement writes as the Admin SDK adapter makes them
// (application/testing/movementWriteStore.js: `updates` holds the patches
// written, `created` the movements pushed).
function fakeRepository({ movements = {}, settings = {} } = {}) {
  return {
    ...movementWriteStore({ movements, keys: ['new-key'] }),
    findMovement: jest.fn(async (type, key) => movements[`${type}/${key}`] ?? null),
    readMovement: jest.fn(async (type, key) => movements[`${type}/${key}`] ?? null),
    loadWriteSettings: jest.fn(async () => ({
      lockDate: null, lockDateIso: null, customsBaseUrl: null, ...settings,
    })),
    loadReaderFacts: jest.fn(async actor => ({
      appUid: actor.uid, admin: actor.isAdmin === true, onReadAccessList: actor.uid === 'other-uid',
    })),
    listMovements: jest.fn(async () => listed),
    loadMovementAssociations: jest.fn(async () => associations),
    loadBasedAircraft: jest.fn(async () => new Set()),
    findMovementOwners: jest.fn(async () => new Map()),
    findMovementTimes: jest.fn(async () => new Map()),
    loadPaymentFacts: jest.fn(async () => ({ invoiceRecipientNames: [], isHomeBase: false })),
    // As the adapter: decides on the stored arrival, records the payment
    // method iff allowed.
    recordPaymentMethodIf: jest.fn(async (key, decide) => {
      const current = movements[`arrival/${key}`] ?? null;
      let decision = decide(null);
      if (current !== null) {
        decision = decide(current);
      }
      if (!decision.ok) {
        return decision;
      }
      movements[`arrival/${key}`] = { ...current, paymentMethod: decision.paymentMethod };
      return { ...decision, arrival: movements[`arrival/${key}`] };
    }),
    loadMovementsOfPeriod: jest.fn(async () => period),
    // As the adapter: decides on the stored value, removes it iff allowed.
    deleteMovementIf: jest.fn(async (type, key, decide) => {
      const current = movements[`${type}/${key}`] ?? null;
      const decision = decide(current);
      if (decision.ok && current) {
        delete movements[`${type}/${key}`];
      }
      return decision;
    }),
  };
}

// What repository.loadMovementsOfPeriod answers.
let period = [];

// The limiter of the counterpart check: allows everything unless told
// otherwise.
function fakeCounterpartLimiter() {
  return {
    acquire: jest.fn(async () => true),
    retryAfterMs: jest.fn(async () => 17 * 60 * 1000 + 1),
  };
}
let counterpartLimiter = fakeCounterpartLimiter();

// What repository.listMovements answers (per type).
let listed = [];
// What repository.loadMovementAssociations answers.
let associations = new Map();

// {a: {a: ... 1}}, `depth` levels deep.
function nested(depth) {
  let value = 1;
  for (let i = 0; i < depth; i += 1) {
    value = { a: value };
  }
  return value;
}

const actor = (uid, isAdmin = false) => ({
  uid,
  email: EMAILS[uid] || null,
  emailVerified: Boolean(EMAILS[uid]),
  isAdmin,
  isGuest: uid === 'guest',
  isKiosk: uid === 'kiosk',
});

describe('functions', () => {
  describe('movements/http/movementRoutes', () => {
    const { serverConfig, policy } = loadVariant('lsze');
    let server;
    let repository;

    beforeAll(async () => {
      const app = express();
      // Each request uses the current repository.
      registerMovementRoutes(app, serverConfig, {
        auth: fakeAuth,
        db: fakeDb,
        repository: new Proxy({}, { get: (_, method) => repository[method] }),
      });
      server = await listen(app);
    });

    afterAll(() => server.close());

    beforeEach(() => {
      jest.clearAllMocks();
      repository = fakeRepository();
    });

    const send = (method, path, { uid = 'pilot-uid', body, raw } = {}) =>
      server.request(path, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(uid ? { Authorization: `Bearer token-${uid}` } : {}),
        },
        body: raw !== undefined ? raw : JSON.stringify(body),
      });

    const expectError = async (response, status, error) => {
      expect(response.status).toBe(status);
      expect(response.headers.get('x-request-id')).toBeTruthy();
      expect(await response.json()).toEqual({ error });
    };

    const storeDeparture = (key, overrides) => {
      repository.movements[`departure/${key}`] = stored('departure', policy, overrides);
    };
    const storeArrival = (key, overrides) => {
      repository.movements[`arrival/${key}`] = stored('arrival', policy, overrides);
    };

    describe('POST /api/app/movements/:type', () => {
      it('creates a departure owned by the pilot', async () => {
        const response = await send('POST', '/api/app/movements/departures', { body: departureInput(policy) });

        expect(response.status).toBe(201);
        expect(response.headers.get('x-request-id')).toBeTruthy();
        expect(await response.json()).toEqual({ key: 'new-key' });
        expect(repository.createMovement).toHaveBeenCalledWith('departure', {
          ...departureInput(policy),
          createdBy: 'pilot@example.com',
          negativeTimestamp: NEGATIVE_TIMESTAMP,
          createdBy_orderKey: toOrderKey('pilot@example.com', NEGATIVE_TIMESTAMP),
        });
        expect(repository.findMovement).not.toHaveBeenCalled();
      });

      it('creates an arrival on the path without /api', async () => {
        const response = await send('POST', '/app/movements/arrivals', { body: arrivalInput(policy) });

        expect(response.status).toBe(201);
        expect(repository.createMovement).toHaveBeenCalledWith(
          'arrival', expect.objectContaining({ createdBy: 'pilot@example.com' }));
      });

      it('ignores client values of server-owned fields', async () => {
        const body = {
          ...departureInput(policy),
          createdBy: 'other@example.com',
          createdBy_orderKey: 'other@example.com_1',
          negativeTimestamp: -1,
        };

        expect((await send('POST', '/api/app/movements/departures', { body })).status).toBe(201);
        expect(repository.createMovement.mock.calls[0][1]).toEqual(expect.objectContaining({
          createdBy: 'pilot@example.com',
          negativeTimestamp: NEGATIVE_TIMESTAMP,
        }));
      });

      it.each(['guest', 'kiosk'])('creates an ownerless movement for the %s session', async uid => {
        const response = await send('POST', '/api/app/movements/departures', { uid, body: departureInput(policy) });

        expect(response.status).toBe(201);
        expect(repository.createMovement.mock.calls[0]).toHaveLength(2);
        const [, movement] = repository.createMovement.mock.calls[0];
        expect(movement).not.toHaveProperty('createdBy');
        expect(movement).not.toHaveProperty('createdBy_orderKey');
      });

      it('answers 400 with the validation errors', async () => {
        const body = departureInput(policy, { runway: '99', mtow: 0, departureRoute: undefined });

        await expectError(await send('POST', '/api/app/movements/departures', { body }), 400, {
          code: 'invalid-argument',
          message: 'Validation failed',
          details: {
            reason: 'validation-failed',
            validationErrors: [
              { field: 'departureRoute', reason: 'required' },
              { field: 'mtow', reason: 'must-be-positive' },
              { field: 'runway', reason: 'not-allowed' },
            ],
          },
        });
        expect(repository.createMovement).not.toHaveBeenCalled();
      });

      it('answers 400 for a movement the app would not record', async () => {
        const body = departureInput(policy, { runway: undefined, aircraftCategory: 'Segelflugzeug', flightType: 'private' });

        await expectError(await send('POST', '/api/app/movements/departures', { body }), 400, {
          code: 'invalid-argument',
          message: 'Validation failed',
          details: {
            reason: 'validation-failed',
            validationErrors: [
              { field: 'runway', reason: 'required' },
              { field: 'flightType', reason: 'not-for-aircraft-category' },
            ],
          },
        });
        expect(repository.createMovement).not.toHaveBeenCalled();
      });

      it('reports validation errors before the lock', async () => {
        repository = fakeRepository({ settings: { lockDate: Date.parse('2026-12-01T00:00:00.000Z') } });
        const body = departureInput(policy, { dateTime: undefined });

        const response = await send('POST', '/api/app/movements/departures', { body });

        expect(response.status).toBe(400);
        expect((await response.json()).error.details.validationErrors).toEqual(
          expect.arrayContaining([{ field: 'dateTime', reason: 'required' }]));
      });

      it('checks the customs form URL against the configured base URL', async () => {
        repository = fakeRepository({ settings: { customsBaseUrl: 'https://customs.example.com/' } });
        const body = departureInput(policy, { customsFormUrl: 'https://evil.example.com/form' });

        const response = await send('POST', '/api/app/movements/departures', { body });

        expect(response.status).toBe(400);
        expect((await response.json()).error.details.validationErrors).toEqual([
          { field: 'customsFormUrl', reason: 'invalid-prefix' },
        ]);
      });

      it('answers 409 for a movement in a locked period', async () => {
        repository = fakeRepository({ settings: { lockDate: Date.parse('2026-06-30T00:00:00.000Z') } });

        await expectError(
          await send('POST', '/api/app/movements/departures', { body: departureInput(policy) }),
          409,
          { code: 'failed-precondition', message: 'Movement is locked', details: { reason: 'movement-locked' } }
        );
        expect(repository.createMovement).not.toHaveBeenCalled();
      });

      it('answers 403 for a user without e-mail who is no shared session', async () => {
        await expectError(
          await send('POST', '/api/app/movements/departures', { uid: 'phone-uid', body: departureInput(policy) }),
          403,
          { code: 'permission-denied', message: 'Not allowed to write this movement', details: { reason: 'not-owner' } }
        );
      });

      it('answers 401 without a token', async () => {
        await expectError(
          await send('POST', '/api/app/movements/departures', { uid: null, body: departureInput(policy) }),
          401,
          { code: 'unauthenticated', message: 'Authentication required' }
        );
        expect(repository.loadWriteSettings).not.toHaveBeenCalled();
      });

      it('answers 401 for a rejected token', async () => {
        const response = await server.request('/api/app/movements/departures', {
          method: 'POST',
          headers: { Authorization: 'Bearer forged', 'Content-Type': 'application/json' },
          body: JSON.stringify(departureInput(policy)),
        });

        await expectError(response, 401, { code: 'unauthenticated', message: 'Invalid or expired ID token' });
      });

      it('answers 404 for an unknown movement type', async () => {
        await expectError(
          await send('POST', '/api/app/movements/landings', { body: departureInput(policy) }),
          404,
          { code: 'not-found', message: 'Unknown movement type', details: { reason: 'unknown-movement-type' } }
        );
      });

      it('answers 400 for an array as body', async () => {
        await expectError(await send('POST', '/api/app/movements/departures', { raw: '[]' }), 400, {
          code: 'invalid-argument',
          message: 'The body must be a JSON object',
          details: { reason: 'invalid-body' },
        });
      });

      // The JSON parser is strict: only objects and arrays at the top.
      it.each([
        ['malformed JSON', '{"a":'],
        ['a string', '"departure"'],
        ['null', 'null'],
      ])('answers 400 for %s as body', async (_, raw) => {
        await expectError(await send('POST', '/api/app/movements/departures', { raw }), 400, {
          code: 'invalid-argument',
          message: 'Malformed request body',
          details: { reason: 'malformed-body' },
        });
      });

      it('answers 400 for a body that is not JSON', async () => {
        const response = await server.request('/api/app/movements/departures', {
          method: 'POST',
          headers: { Authorization: 'Bearer token-pilot-uid', 'Content-Type': 'text/plain' },
          body: 'aircraftType=C172',
        });

        expect(response.status).toBe(400);
        expect((await response.json()).error.details).toEqual({ reason: 'invalid-body' });
      });

      it('answers 400 for a body of another content type', async () => {
        const response = await server.request('/api/app/movements/departures', {
          method: 'POST',
          headers: { Authorization: 'Bearer token-pilot-uid', 'Content-Type': 'application/octet-stream' },
          body: JSON.stringify(departureInput(policy)),
        });

        await expectError(response, 400, {
          code: 'invalid-argument',
          message: 'The body must be a JSON object',
          details: { reason: 'invalid-body' },
        });
        expect(repository.createMovement).not.toHaveBeenCalled();
      });

      it('answers 400 without logging an error for a deeply nested body', async () => {
        const body = { ...departureInput(policy), remarks: nested(4000) };

        await expectError(await send('POST', '/api/app/movements/departures', { body }), 400, {
          code: 'invalid-argument',
          message: 'The body is nested too deeply',
          details: { reason: 'invalid-body' },
        });
        expect(logger.error).not.toHaveBeenCalled();
        expect(repository.createMovement).not.toHaveBeenCalled();
      });

      it('answers 400 for a body with too many fields', async () => {
        const body = departureInput(policy);
        for (let i = 0; i < 100; i += 1) {
          body[`field${i}`] = 1;
        }

        await expectError(await send('POST', '/api/app/movements/departures', { body }), 400, {
          code: 'invalid-argument',
          message: 'The body has too many fields',
          details: { reason: 'invalid-body' },
        });
      });

      it('answers 400 for a body over 64 KB', async () => {
        const body = { ...departureInput(policy), remarks: 'x'.repeat(64 * 1024) };

        await expectError(await send('POST', '/api/app/movements/departures', { body }), 400, {
          code: 'invalid-argument',
          message: 'Malformed request body',
          details: { reason: 'body-too-large' },
        });
      });
    });

    describe('PATCH /api/app/movements/:type/:key', () => {
      it('merges the fields into the pilot\'s movement', async () => {
        storeDeparture(KEY, { createdBy: 'pilot@example.com', remarks: 'old' });

        const response = await send('PATCH', `/api/app/movements/departures/${KEY}`, {
          body: { remarks: 'new', phone: null },
        });

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ key: KEY });
        expect(repository.updateMovementIf).toHaveBeenCalledWith('departure', KEY, expect.any(Function));
        expect(repository.updates).toEqual([['departure', KEY, {
          remarks: 'new',
          phone: null,
          negativeTimestamp: NEGATIVE_TIMESTAMP,
          createdBy_orderKey: toOrderKey('pilot@example.com', NEGATIVE_TIMESTAMP),
        }]]);
        expect(repository.movements[`departure/${KEY}`]).not.toHaveProperty('phone');
        expect(repository.movements[`departure/${KEY}`].remarks).toBe('new');
      });

      it('derives negativeTimestamp from a changed dateTime', async () => {
        storeDeparture(KEY, { createdBy: 'pilot@example.com' });
        const dateTime = '2026-07-01T08:00:00.000Z';

        expect((await send('PATCH', `/app/movements/departures/${KEY}`, { body: { dateTime } })).status).toBe(200);
        expect(repository.updates[0][2]).toEqual({
          dateTime,
          negativeTimestamp: -Date.parse(dateTime),
          createdBy_orderKey: toOrderKey('pilot@example.com', -Date.parse(dateTime)),
        });
      });

      it('refuses setting the payment method of an arrival (the payment API records it)', async () => {
        storeArrival(KEY, { createdBy: 'pilot@example.com' });
        const paymentMethod = { method: 'invoice', invoiceRecipientName: 'Motorfluggruppe' };

        const response = await send('PATCH', `/api/app/movements/arrivals/${KEY}`, { body: { paymentMethod } });

        expect(response.status).toBe(400);
        expect((await response.json()).error.details.validationErrors).toEqual([
          { field: 'paymentMethod', reason: 'not-allowed' },
        ]);
        expect(repository.updates).toEqual([]);
      });

      it('refuses marking the own payment completed', async () => {
        storeArrival(KEY, { createdBy: 'pilot@example.com', paymentMethod: { method: 'checkout', status: 'pending' } });

        const response = await send('PATCH', `/api/app/movements/arrivals/${KEY}`, {
          body: { paymentMethod: { method: 'checkout', status: 'completed' } },
        });

        expect(response.status).toBe(400);
        expect((await response.json()).error.details.validationErrors).toEqual([
          { field: 'paymentMethod', reason: 'not-allowed' },
        ]);
        expect(repository.updates).toEqual([]);
      });

      it('rewrites the stored payment method unchanged next to another field', async () => {
        const paymentMethod = { method: 'checkout', status: 'pending' };
        storeArrival(KEY, { createdBy: 'pilot@example.com', paymentMethod });

        const response = await send('PATCH', `/api/app/movements/arrivals/${KEY}`, { body: { remarks: 'x', paymentMethod } });

        expect(response.status).toBe(200);
        expect(repository.updates).toEqual([['arrival', KEY, expect.objectContaining({ remarks: 'x' })]]);
      });

      it('rejects an unknown payment method', async () => {
        storeArrival(KEY, { createdBy: 'pilot@example.com' });

        const response = await send('PATCH', `/api/app/movements/arrivals/${KEY}`, {
          body: { paymentMethod: { method: 'bitcoin' } },
        });

        expect(response.status).toBe(400);
        expect((await response.json()).error.details.validationErrors).toEqual([
          { field: 'paymentMethod.method', reason: 'not-allowed' },
        ]);
        expect(repository.updates).toEqual([]);
      });

      it('answers 403 for another pilot\'s movement', async () => {
        storeDeparture(KEY, { createdBy: 'other@example.com' });

        await expectError(
          await send('PATCH', `/api/app/movements/departures/${KEY}`, { body: { remarks: 'mine now' } }),
          403,
          { code: 'permission-denied', message: 'Not allowed to write this movement', details: { reason: 'not-owner' } }
        );
        expect(repository.updates).toEqual([]);
      });

      it('answers 403 rather than the validation errors of another pilot\'s movement', async () => {
        storeDeparture(KEY, { createdBy: 'other@example.com' });

        const response = await send('PATCH', `/api/app/movements/departures/${KEY}`, {
          body: { mtow: -1, runway: '99' },
        });

        expect(response.status).toBe(403);
        expect((await response.json()).error).not.toHaveProperty('details.validationErrors');
      });

      it('answers 409 for a locked movement', async () => {
        storeDeparture(KEY, { createdBy: 'pilot@example.com' });
        repository.loadWriteSettings.mockResolvedValue({
          lockDate: Date.parse('2026-06-30T00:00:00.000Z'), lockDateIso: null, customsBaseUrl: null,
        });

        await expectError(
          await send('PATCH', `/api/app/movements/departures/${KEY}`, { body: { remarks: 'late' } }),
          409,
          { code: 'failed-precondition', message: 'Movement is locked', details: { reason: 'movement-locked' } }
        );
      });

      it('lets an admin edit any movement', async () => {
        storeDeparture(KEY, { createdBy: 'other@example.com' });

        const response = await send('PATCH', `/api/app/movements/departures/${KEY}`, {
          uid: 'admin-uid',
          body: { remarks: 'checked' },
        });

        expect(response.status).toBe(200);
        const [[, , patch]] = repository.updates;
        expect(patch.createdBy_orderKey).toBe(toOrderKey('other@example.com', NEGATIVE_TIMESTAMP));
        expect(repository.movements[`departure/${KEY}`].createdBy).toBe('other@example.com');
      });

      it.each(['guest', 'kiosk'])('lets the %s session edit ownerless movements only', async uid => {
        storeDeparture(KEY);
        storeDeparture('owned', { createdBy: 'pilot@example.com' });

        const ownerless = await send('PATCH', `/api/app/movements/departures/${KEY}`, { uid, body: { remarks: 'x' } });
        const owned = await send('PATCH', '/api/app/movements/departures/owned', { uid, body: { remarks: 'x' } });

        expect(ownerless.status).toBe(200);
        expect(owned.status).toBe(403);
        expect(repository.updates).toEqual([
          ['departure', KEY, { remarks: 'x', negativeTimestamp: NEGATIVE_TIMESTAMP, createdBy_orderKey: null }],
        ]);
      });

      it('answers 404 for an unknown key', async () => {
        await expectError(
          await send('PATCH', `/api/app/movements/departures/${KEY}`, { body: { remarks: 'x' } }),
          404,
          { code: 'not-found', message: 'Movement not found', details: { reason: 'not-found' } }
        );
        expect(repository.updates).toEqual([]);
      });

      it('does not look up a key outside the push-key characters', async () => {
        const response = await send('PATCH', '/api/app/movements/departures/a%2Eb', { body: { remarks: 'x' } });

        await expectError(response, 404, {
          code: 'not-found', message: 'Movement not found', details: { reason: 'not-found' },
        });
        expect(repository.findMovement).not.toHaveBeenCalled();
        expect(repository.updateMovementIf).not.toHaveBeenCalled();
      });

      it('answers 404 for an unknown movement type', async () => {
        const response = await send('PATCH', `/api/app/movements/movements/${KEY}`, { body: { remarks: 'x' } });

        expect(response.status).toBe(404);
        expect((await response.json()).error.details).toEqual({ reason: 'unknown-movement-type' });
      });

      it('does not find a departure key among the arrivals', async () => {
        storeDeparture(KEY, { createdBy: 'pilot@example.com' });

        const response = await send('PATCH', `/api/app/movements/arrivals/${KEY}`, { body: { remarks: 'x' } });

        expect(response.status).toBe(404);
        // Read early or only in the transaction: whatever looks the key up
        // looks among the arrivals.
        const lookups = [...repository.findMovement.mock.calls, ...repository.updateMovementIf.mock.calls];
        expect(lookups.length).toBeGreaterThan(0);
        lookups.forEach(([type, key]) => expect([type, key]).toEqual(['arrival', KEY]));
        expect(repository.updates).toEqual([]);
      });

      it('answers 401 without a token', async () => {
        const response = await send('PATCH', `/api/app/movements/departures/${KEY}`, { uid: null, body: {} });

        expect(response.status).toBe(401);
        expect(repository.findMovement).not.toHaveBeenCalled();
        expect(repository.updateMovementIf).not.toHaveBeenCalled();
      });
    });

    describe('GET /api/app/movements', () => {
      const FROM = '2026-11-20T00:00:00.000Z';
      const TO = '2026-11-20T23:59:59.999Z';
      const list = (query, uid = 'pilot-uid') => send('GET', `/api/app/movements?${new URLSearchParams(query)}`, { uid });

      beforeEach(() => {
        listed = [];
        associations = new Map();
      });

      it('lists the pilot\'s own movements of the period', async () => {
        listed = [['k1', { dateTime: '2026-11-20T09:00:00.000Z', negativeTimestamp: -Date.parse('2026-11-20T09:00:00.000Z'), createdBy: 'pilot@example.com', firstname: 'Hans' }]];

        const response = await list({ from: FROM, to: TO, type: 'departure' });

        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(await response.json()).toEqual({
          from: FROM,
          to: TO,
          truncated: false,
          movements: [{
            type: 'departure', key: 'k1', own: true, dateTime: '2026-11-20T09:00:00.000Z', createdBy: 'pilot@example.com', firstname: 'Hans',
            homeBase: false,
          }],
        });
        expect(repository.listMovements).toHaveBeenCalledTimes(1);
        expect(repository.listMovements).toHaveBeenCalledWith('departure', {
          fromMs: Date.parse(FROM), toMs: Date.parse(TO), owner: 'pilot@example.com', limit: 201,
        });
      });

      it('lists all movements of the period to a login with read access', async () => {
        listed = [['k1', { dateTime: '2026-11-20T09:00:00.000Z', negativeTimestamp: -Date.parse('2026-11-20T09:00:00.000Z'), createdBy: 'pilot@example.com', firstname: 'Hans' }]];

        const response = await list({ from: FROM, to: TO, type: 'departure' }, 'other-uid');

        expect(response.status).toBe(200);
        expect((await response.json()).movements).toEqual([
          { type: 'departure', key: 'k1', own: false, dateTime: '2026-11-20T09:00:00.000Z', homeBase: false },
        ]);
        expect(repository.loadReaderFacts).toHaveBeenCalledWith(actor('other-uid'));
        expect(repository.listMovements).toHaveBeenCalledWith('departure', expect.objectContaining({ owner: null }));
      });

      it('lists only the own movements to a login with read access with mine=true', async () => {
        listed = [['k1', { dateTime: '2026-11-20T09:00:00.000Z', negativeTimestamp: -Date.parse('2026-11-20T09:00:00.000Z'), createdBy: 'other@example.com' }]];

        const response = await list({ from: FROM, to: TO, type: 'departure', mine: 'true' }, 'other-uid');

        expect(response.status).toBe(200);
        expect(repository.listMovements).toHaveBeenCalledWith('departure', expect.objectContaining({ owner: 'other@example.com' }));
      });

      it('gives a pilot the associated movement, its key only when it is their own', async () => {
        const at = '2026-11-20T09:00:00.000Z';
        const own = { dateTime: at, negativeTimestamp: -Date.parse(at), createdBy: 'pilot@example.com' };
        listed = [['d1', own], ['d2', own], ['d3', own], ['d4', own]];
        associations = new Map([
          ['departure/d1', { key: 'a-own', type: 'arrival' }],
          ['departure/d2', { key: 'a-other', type: 'arrival' }],
          ['departure/d3', { type: 'none' }],
        ]);
        repository.findMovementOwners.mockResolvedValue(new Map([['arrival/a-own', 'pilot@example.com']]));

        const { movements } = await (await list({ from: FROM, to: TO, type: 'departure' })).json();

        expect(movements.map(m => [m.key, m.associatedMovement])).toEqual([
          ['d1', { type: 'arrival', key: 'a-own' }],
          ['d2', { type: 'arrival' }],
          ['d3', { type: 'none' }],
          ['d4', undefined],
        ]);
        expect(movements[3]).not.toHaveProperty('associatedMovement');
        expect(JSON.stringify(movements)).not.toContain('a-other');
        expect(repository.findMovementOwners).toHaveBeenCalledWith(
          [{ type: 'arrival', key: 'a-own' }, { type: 'arrival', key: 'a-other' }]);
        // The server reads the associations itself, not as the caller.
        expect(repository.loadMovementAssociations).toHaveBeenCalledTimes(1);
        expect(repository.loadMovementAssociations.mock.calls[0]).toEqual([
          ['d1', 'd2', 'd3', 'd4'].map(key => ({ type: 'departure', key })),
        ]);
      });

      it('names every associated movement to a login with read access, without owner reads', async () => {
        const at = '2026-11-20T09:00:00.000Z';
        listed = [['d1', { dateTime: at, negativeTimestamp: -Date.parse(at), createdBy: 'pilot@example.com' }]];
        associations = new Map([['departure/d1', { key: 'a1', type: 'arrival' }]]);

        const { movements } = await (await list({ from: FROM, to: TO, type: 'departure' }, 'other-uid')).json();

        expect(movements[0].associatedMovement).toEqual({ type: 'arrival', key: 'a1' });
        expect(repository.findMovementOwners).not.toHaveBeenCalled();
      });

      it('answers 400 for a missing, malformed or too long period', async () => {
        const cases = [
          [{ to: TO }, [{ field: 'from', reason: 'required' }]],
          [{ from: '2026-11-20', to: TO }, [{ field: 'from', reason: 'invalid-format' }]],
          [{ from: TO, to: FROM }, [{ field: 'to', reason: 'before-from' }]],
          [{ from: '2026-10-01T00:00:00Z', to: TO }, [{ field: 'to', reason: 'range-too-long' }]],
          [{ from: FROM, to: TO, type: 'all' }, [{ field: 'type', reason: 'not-allowed' }]],
          [{ from: FROM, to: TO, mine: '1' }, [{ field: 'mine', reason: 'not-allowed' }]],
        ];
        for (const [query, validationErrors] of cases) {
          await expectError(await list(query), 400, {
            code: 'invalid-argument', message: 'Invalid query', details: { reason: 'validation-failed', validationErrors },
          });
        }
        expect(repository.listMovements).not.toHaveBeenCalled();
      });

      it('answers 401 without a token', async () => {
        expect((await list({ from: FROM, to: TO }, null)).status).toBe(401);
      });

      // The server reads the list (Admin SDK): the database rules deny it
      // nothing, so a failing read is an internal error like any other.
      // The read's error here carries no address, so the last check only
      // shows that the handler and the use case add none of their own to
      // the log; that the owner query's error loses the address is the
      // adapter's (rtdbMovementRepository.spec.js).
      it('answers 500 without details when a list read fails, adding no address to the log', async () => {
        repository.listMovements.mockRejectedValue(new Error('database down'));

        const response = await list({ from: FROM, to: TO });

        expect(response.status).toBe(500);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(await response.json()).toEqual({ error: { code: 'internal', message: 'Internal error' } });
        expect(logger.error).toHaveBeenCalledWith('API request failed', expect.objectContaining({
          requestId: response.headers.get('x-request-id'),
        }));
        expect(JSON.stringify(logger.error.mock.calls)).not.toContain('pilot@example.com');
      });

      it.each(['guest', 'kiosk'])('refuses %s on the period list', async uid => {
        listed = [['k1', { dateTime: '2026-11-20T09:00:00.000Z', negativeTimestamp: -Date.parse('2026-11-20T09:00:00.000Z') }]];

        const response = await send('GET', `/api/app/movements?${new URLSearchParams({ from: FROM, to: TO })}`, { uid });

        await expectError(response, 403, {
          code: 'permission-denied',
          message: 'Not available to shared sessions',
          details: { reason: 'shared-session' },
        });
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(repository.loadReaderFacts).not.toHaveBeenCalled();
        expect(repository.listMovements).not.toHaveBeenCalled();
      });
    });

    describe('GET /api/app/movements/:type/:key (Firebase ID tokens)', () => {
      const get = (path, uid = 'pilot-uid') => send('GET', path, { uid });
      const NOT_FOUND = { code: 'not-found', message: 'Movement not found', details: { reason: 'not-found' } };
      const hasOwn = (object, field) => Object.prototype.hasOwnProperty.call(object, field);

      beforeEach(() => {
        associations = new Map();
      });

      it('gives the pilot their own movement in full, read with the Admin SDK', async () => {
        storeDeparture(KEY, {
          createdBy: 'pilot@example.com', firstname: 'Hans', phone: '+41 79 000 00 00', remarks: 'note',
          own: true, associatedMovement: { type: 'arrival', key: 'a-own' }, homeBase: true, landingFeePayable: false,
        });
        associations = new Map([[`departure/${KEY}`, { key: 'a-own', type: 'arrival' }]]);

        const response = await get(`/api/app/movements/departures/${KEY}`);

        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(response.headers.get('x-request-id')).toBeTruthy();
        const body = await response.json();
        expect(Object.keys(body)).toEqual(['movement']);
        expect(body.movement).toEqual({
          type: 'departure',
          key: KEY,
          ...departureInput(policy),
          firstname: 'Hans',
          phone: '+41 79 000 00 00',
          remarks: 'note',
          createdBy: 'pilot@example.com',
        });
        ['negativeTimestamp', 'createdBy_orderKey', 'own', 'associatedMovement', 'homeBase', 'landingFeePayable']
          .forEach(field => expect([field, hasOwn(body.movement, field)]).toEqual([field, false]));
        expect(repository.findMovement).toHaveBeenCalledWith('departure', KEY);
        expect(repository.loadReaderFacts).toHaveBeenCalledWith(actor('pilot-uid'));
        expect(repository.readMovement).not.toHaveBeenCalled();
        expect(repository.loadMovementAssociations).not.toHaveBeenCalled();
        expect(repository.findMovementOwners).not.toHaveBeenCalled();
      });

      it('serves arrivals, also on the path without /api', async () => {
        storeArrival(KEY, { createdBy: 'pilot@example.com', paymentMethod: { method: 'card', status: 'completed' } });

        const response = await get(`/app/movements/arrivals/${KEY}`);

        expect(response.status).toBe(200);
        const { movement } = await response.json();
        expect(movement).toEqual({
          type: 'arrival', key: KEY, ...arrivalInput(policy), createdBy: 'pilot@example.com',
          paymentMethod: { method: 'card', status: 'completed' },
        });
        expect(repository.findMovement).toHaveBeenCalledWith('arrival', KEY);
      });

      it('gives a login with read access another\'s movement in full', async () => {
        storeArrival(KEY, { createdBy: 'pilot@example.com', firstname: 'Hans' });

        const response = await get(`/app/movements/arrivals/${KEY}`, 'other-uid');

        expect(response.status).toBe(200);
        const { movement } = await response.json();
        expect(movement).toMatchObject({
          type: 'arrival', key: KEY, dateTime: DATE_TIME, firstname: 'Hans', createdBy: 'pilot@example.com',
        });
        expect(hasOwn(movement, 'own')).toBe(false);
        expect(repository.readMovement).not.toHaveBeenCalled();
      });

      it('gives an admin another\'s movement in full', async () => {
        storeDeparture(KEY, { createdBy: 'pilot@example.com', firstname: 'Hans', email: 'hans@example.com' });

        const response = await get(`/api/app/movements/departures/${KEY}`, 'admin-uid');

        expect(response.status).toBe(200);
        expect((await response.json()).movement).toMatchObject({
          firstname: 'Hans', email: 'hans@example.com', createdBy: 'pilot@example.com',
        });
        expect(repository.loadReaderFacts).toHaveBeenCalledWith(actor('admin-uid', true));
      });

      it('answers 404 alike for another pilot\'s movement, for none and for createdBy in other letter case', async () => {
        storeArrival(KEY, { createdBy: 'admin@example.com' });
        storeDeparture(KEY, { createdBy: 'Pilot@example.com' });

        await expectError(await get(`/api/app/movements/arrivals/${KEY}`), 404, NOT_FOUND);
        await expectError(await get('/api/app/movements/arrivals/-Nnone'), 404, NOT_FOUND);
        await expectError(await get(`/api/app/movements/departures/${KEY}`), 404, NOT_FOUND);
        expect(repository.findMovement).toHaveBeenCalledTimes(3);
        expect(repository.readMovement).not.toHaveBeenCalled();
      });

      it('answers 404 for an unknown type or a malformed key, without reading', async () => {
        const unknownType = await get(`/api/app/movements/landings/${KEY}`);
        expect(unknownType.headers.get('cache-control')).toBe('no-store');
        await expectError(unknownType, 404,
          { code: 'not-found', message: 'Unknown movement type', details: { reason: 'unknown-movement-type' } });

        for (const key of ['a.b', 'a$b', 'k'.repeat(129)]) {
          const response = await get(`/api/app/movements/departures/${key}`);
          expect(response.headers.get('cache-control')).toBe('no-store');
          await expectError(response, 404, NOT_FOUND);
        }
        expect(repository.findMovement).not.toHaveBeenCalled();
        expect(repository.readMovement).not.toHaveBeenCalled();
      });

      it.each(['guest', 'kiosk'])('gives the %s session none on personal access', async uid => {
        storeDeparture(KEY, {});

        await expectError(await get(`/api/app/movements/departures/${KEY}`, uid), 404, NOT_FOUND);
        expect(repository.readMovement).not.toHaveBeenCalled();
      });

      it('gives a user without e-mail none, not even an ownerless movement', async () => {
        storeDeparture(KEY, {});

        await expectError(await get(`/api/app/movements/departures/${KEY}`, 'phone-uid'), 404, NOT_FOUND);
      });

      it('delivers the anonymized flag, never a stored field the rules do not know', async () => {
        storeDeparture(KEY, { anonymized: true, somethingElse: 'x', associatedMovement: { type: 'arrival', key: 'a1' } });

        const response = await get(`/api/app/movements/departures/${KEY}`, 'admin-uid');

        expect(response.status).toBe(200);
        const { movement } = await response.json();
        expect(movement.anonymized).toBe(true);
        expect(hasOwn(movement, 'somethingElse')).toBe(false);
        expect(hasOwn(movement, 'associatedMovement')).toBe(false);
      });

      it('answers 401 without a token or with a bad one, without reading', async () => {
        const response = await get(`/api/app/movements/departures/${KEY}`, null);
        expect(response.status).toBe(401);
        expect((await response.json()).error.code).toBe('unauthenticated');

        const bad = await server.request(`/api/app/movements/departures/${KEY}`, { headers: { Authorization: 'Bearer nope' } });
        expect(bad.status).toBe(401);
        expect(repository.findMovement).not.toHaveBeenCalled();
      });

      it('answers 500 when the read fails', async () => {
        repository.findMovement.mockRejectedValue(new Error('database down'));

        const response = await get(`/api/app/movements/departures/${KEY}`);

        expect(response.status).toBe(500);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(await response.json()).toEqual({ error: { code: 'internal', message: 'Internal error' } });
      });

      it('answers with Cache-Control: no-store whatever it finds', async () => {
        storeDeparture(KEY, { createdBy: 'pilot@example.com' });
        storeArrival(KEY, { createdBy: 'admin@example.com' });

        for (const [label, path, uid, status] of [
          ['own', `/api/app/movements/departures/${KEY}`, 'pilot-uid', 200],
          ['another\'s', `/api/app/movements/arrivals/${KEY}`, 'pilot-uid', 404],
          ['none', '/api/app/movements/arrivals/-Nnone', 'admin-uid', 404],
          ['a guest\'s read', `/api/app/movements/departures/${KEY}`, 'guest', 404],
        ]) {
          const response = await get(path, uid);
          expect([label, response.status, response.headers.get('cache-control')]).toEqual([label, status, 'no-store']);
        }
      });

      // Never log tokens or personal data; no log line on success.
      it('logs nothing for a read and neither personal data nor tokens for a refusal', async () => {
        const personal = { firstname: 'Hans', phone: '+41 79 000 00 00', email: 'hans@example.com' };
        storeDeparture(KEY, { createdBy: 'pilot@example.com', ...personal });
        storeArrival(KEY, { createdBy: 'admin@example.com', ...personal });

        expect((await get(`/api/app/movements/departures/${KEY}`)).status).toBe(200);
        expect((await get(`/app/movements/arrivals/${KEY}`, 'admin-uid')).status).toBe(200);
        expect(logger.info).not.toHaveBeenCalled();
        expect(logger.warn).not.toHaveBeenCalled();
        expect(logger.error).not.toHaveBeenCalled();

        expect((await get(`/api/app/movements/arrivals/${KEY}`)).status).toBe(404);
        expect((await get('/api/app/movements/arrivals/-Nnone')).status).toBe(404);
        expect((await get(`/api/app/movements/departures/${KEY}`, 'guest')).status).toBe(404);
        expect((await get(`/api/app/movements/departures/${KEY}`, 'phone-uid')).status).toBe(404);
        const logged = JSON.stringify([logger.info.mock.calls, logger.warn.mock.calls, logger.error.mock.calls]);
        ['@', 'Hans', '+41', 'token-', 'Bearer'].forEach(text =>
          expect([text, logged.includes(text)]).toEqual([text, false]));
      });

      // Express decodes the path parameter: an encoded slash or dot is
      // checked as what it decodes to, never read or deleted.
      it('answers 404 for percent-encoded keys that leave the key charset, reading and deleting nothing', async () => {
        storeDeparture(KEY, { createdBy: 'pilot@example.com' });
        // (%2E%2E alone is a dot segment the client's URL parser resolves.)
        for (const encoded of ['a%2Fb', '%2E%2Ex', '-x%2F..%2Fadmins', `${KEY}%00`, `${KEY}%20`, `${KEY}%2E`]) {
          for (const method of ['GET', 'DELETE']) {
            const response = await send(method, `/api/app/movements/departures/${encoded}`, { uid: 'admin-uid' });
            expect([encoded, method, response.status]).toEqual([encoded, method, 404]);
            expect((await response.json()).error.details).toEqual({ reason: 'not-found' });
          }
        }
        expect(repository.findMovement).not.toHaveBeenCalled();
        expect(repository.deleteMovementIf).not.toHaveBeenCalled();
        expect(repository.movements[`departure/${KEY}`]).toBeDefined();
      });

      it('reads a key of 128 characters (the longest one)', async () => {
        const longest = `-${'A'.repeat(126)}_`;
        storeDeparture(longest, { createdBy: 'pilot@example.com' });

        const response = await get(`/api/app/movements/departures/${longest}`);

        expect(response.status).toBe(200);
        expect((await response.json()).movement.key).toBe(longest);
        expect(repository.findMovement).toHaveBeenCalledWith('departure', longest);
      });
    });

    describe('DELETE /api/app/movements/:type/:key', () => {
      const remove = (path, uid = 'pilot-uid') => send('DELETE', path, { uid });
      const NOT_FOUND = { code: 'not-found', message: 'Movement not found', details: { reason: 'not-found' } };
      const NOT_OWNER = {
        code: 'permission-denied', message: 'Not allowed to delete this movement', details: { reason: 'not-owner' },
      };
      const SHARED_SESSION = {
        code: 'permission-denied', message: 'Not available to shared sessions', details: { reason: 'shared-session' },
      };
      const LOCKED = { code: 'failed-precondition', message: 'Movement is locked', details: { reason: 'movement-locked' } };
      const LOCK = { lockDate: LOCK_DATE, lockDateIso: LOCK_DATE_ISO };
      const isStored = (type, key = KEY) => Object.prototype.hasOwnProperty.call(repository.movements, `${type}/${key}`);
      const lockedAt = (createdBy, dateTime = BEFORE_LOCK) => ({ createdBy, dateTime, negativeTimestamp: -Date.parse(dateTime) });

      it('lets a pilot delete their own movement', async () => {
        storeDeparture(KEY, { createdBy: 'pilot@example.com', firstname: 'Hans' });

        const response = await remove(`/api/app/movements/departures/${KEY}`);

        expect(response.status).toBe(204);
        expect(await response.text()).toBe('');
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(response.headers.get('x-request-id')).toBeTruthy();
        expect(isStored('departure')).toBe(false);
        expect(repository.deleteMovementIf).toHaveBeenCalledTimes(1);
        expect(repository.deleteMovementIf).toHaveBeenCalledWith('departure', KEY, expect.any(Function));
        expect(repository.loadReaderFacts).toHaveBeenCalledWith(actor('pilot-uid'));
        expect(logger.info).toHaveBeenCalledWith('Movement deleted', {
          requestId: response.headers.get('x-request-id'), uid: 'pilot-uid', type: 'departure', key: KEY,
        });
        const logged = JSON.stringify([logger.info.mock.calls, logger.warn.mock.calls, logger.error.mock.calls]);
        expect(logged).not.toContain('@');
        expect(logged).not.toContain('Hans');
      });

      it('deletes an arrival on the path without /api', async () => {
        storeArrival(KEY, { createdBy: 'pilot@example.com' });

        expect((await remove(`/app/movements/arrivals/${KEY}`)).status).toBe(204);
        expect(isStored('arrival')).toBe(false);
        expect(repository.deleteMovementIf).toHaveBeenCalledWith('arrival', KEY, expect.any(Function));
      });

      it('answers 404 for another pilot\'s movement and keeps it', async () => {
        storeDeparture(KEY, { createdBy: 'admin@example.com' });

        const response = await remove(`/api/app/movements/departures/${KEY}`);

        expect(response.headers.get('cache-control')).toBe('no-store');
        await expectError(response, 404, NOT_FOUND);
        expect(isStored('departure')).toBe(true);
        expect(logger.info).toHaveBeenCalledWith('Movement delete refused', {
          requestId: response.headers.get('x-request-id'), uid: 'pilot-uid', type: 'departure', key: KEY, reason: 'not-found',
        });
        expect(logger.info).not.toHaveBeenCalledWith('Movement deleted', expect.anything());
      });

      it('answers 404 for none and for createdBy in other letter case', async () => {
        await expectError(await remove(`/api/app/movements/departures/${KEY}`), 404, NOT_FOUND);

        storeArrival(KEY, { createdBy: 'PILOT@example.com' });
        await expectError(await remove(`/api/app/movements/arrivals/${KEY}`), 404, NOT_FOUND);
        expect(isStored('arrival')).toBe(true);
      });

      it('answers 403 not-owner to a login with read access for another\'s movement', async () => {
        storeDeparture(KEY, { createdBy: 'pilot@example.com' });

        const response = await remove(`/api/app/movements/departures/${KEY}`, 'other-uid');

        await expectError(response, 403, NOT_OWNER);
        expect(isStored('departure')).toBe(true);
        expect(logger.info).toHaveBeenCalledWith('Movement delete refused', expect.objectContaining({
          uid: 'other-uid', reason: 'not-owner',
        }));
      });

      it('lets an admin delete another\'s movement', async () => {
        storeDeparture(KEY, { createdBy: 'pilot@example.com' });

        expect((await remove(`/api/app/movements/departures/${KEY}`, 'admin-uid')).status).toBe(204);
        expect(isStored('departure')).toBe(false);
      });

      it('answers 409 for a locked movement, also to an admin', async () => {
        repository = fakeRepository({ settings: LOCK });
        storeDeparture(KEY, lockedAt('pilot@example.com'));
        storeArrival(KEY, lockedAt('pilot@example.com'));

        await expectError(await remove(`/api/app/movements/departures/${KEY}`, 'admin-uid'), 409, LOCKED);
        await expectError(await remove(`/api/app/movements/arrivals/${KEY}`), 409, LOCKED);
        expect(isStored('departure')).toBe(true);
        expect(isStored('arrival')).toBe(true);
        expect(logger.info).toHaveBeenCalledWith('Movement delete refused', expect.objectContaining({
          uid: 'admin-uid', reason: 'movement-locked',
        }));
      });

      it('answers 409 for an anonymized movement, also to an admin', async () => {
        repository.movements[`departure/${KEY}`] = { dateTime: DATE_TIME, negativeTimestamp: NEGATIVE_TIMESTAMP, anonymized: true };

        await expectError(await remove(`/api/app/movements/departures/${KEY}`, 'admin-uid'), 409, LOCKED);
        expect(isStored('departure')).toBe(true);
      });

      it('answers 409 for a backdated movement with a recent negativeTimestamp', async () => {
        repository = fakeRepository({ settings: { lockDate: LOCK_DATE } });
        storeDeparture(KEY, { createdBy: 'pilot@example.com', dateTime: BEFORE_LOCK, negativeTimestamp: NEGATIVE_TIMESTAMP });

        await expectError(await remove(`/api/app/movements/departures/${KEY}`), 409, LOCKED);
        expect(isStored('departure')).toBe(true);
      });

      it('lets a pilot delete their own paid arrival', async () => {
        storeArrival(KEY, { createdBy: 'pilot@example.com', paymentMethod: { method: 'card', status: 'completed' } });

        expect((await remove(`/api/app/movements/arrivals/${KEY}`)).status).toBe(204);
        expect(isStored('arrival')).toBe(false);
      });

      it.each(['guest', 'kiosk'])('answers 403 shared-session to the %s session, without reading', async uid => {
        storeDeparture(KEY, {});

        const response = await remove(`/api/app/movements/departures/${KEY}`, uid);

        expect(response.headers.get('cache-control')).toBe('no-store');
        await expectError(response, 403, SHARED_SESSION);
        expect(isStored('departure')).toBe(true);
        expect(repository.loadReaderFacts).not.toHaveBeenCalled();
        expect(repository.loadWriteSettings).not.toHaveBeenCalled();
        expect(repository.deleteMovementIf).not.toHaveBeenCalled();
        expect(logger.info).toHaveBeenCalledWith('Movement delete refused', {
          requestId: response.headers.get('x-request-id'), uid, type: 'departure', key: KEY, reason: 'shared-session',
        });
      });

      it('answers 404 for an unknown type or a malformed key, without deleting', async () => {
        const unknownType = await remove(`/api/app/movements/landings/${KEY}`);
        expect(unknownType.headers.get('cache-control')).toBe('no-store');
        await expectError(unknownType, 404,
          { code: 'not-found', message: 'Unknown movement type', details: { reason: 'unknown-movement-type' } });

        for (const key of ['a.b', 'a$b', 'k'.repeat(129)]) {
          await expectError(await remove(`/api/app/movements/departures/${key}`), 404, NOT_FOUND);
        }
        expect(repository.deleteMovementIf).not.toHaveBeenCalled();
        expect(repository.loadReaderFacts).not.toHaveBeenCalled();
      });

      it('answers 401 without a token and with a bad one', async () => {
        storeDeparture(KEY, { createdBy: 'pilot@example.com' });

        const none = await remove(`/api/app/movements/departures/${KEY}`, null);
        expect(none.status).toBe(401);
        expect((await none.json()).error.code).toBe('unauthenticated');

        const bad = await server.request(`/api/app/movements/departures/${KEY}`, {
          method: 'DELETE', headers: { Authorization: 'Bearer nope' },
        });
        expect(bad.status).toBe(401);
        expect(repository.deleteMovementIf).not.toHaveBeenCalled();
        expect(isStored('departure')).toBe(true);
      });

      it('ignores a body', async () => {
        storeDeparture(KEY, { createdBy: 'pilot@example.com' });

        const response = await send('DELETE', `/api/app/movements/departures/${KEY}`, { raw: '{"createdBy": "x"' });

        expect(response.status).toBe(204);
      });

      it('answers 500 when the transaction fails, without movement values in the log', async () => {
        storeDeparture(KEY, { createdBy: 'pilot@example.com', firstname: 'Hans' });
        repository.deleteMovementIf.mockRejectedValue(new Error('transaction failed'));

        const response = await remove(`/api/app/movements/departures/${KEY}`);

        expect(response.status).toBe(500);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(await response.json()).toEqual({ error: { code: 'internal', message: 'Internal error' } });
        expect(logger.error).toHaveBeenCalledWith('API request failed', expect.objectContaining({
          requestId: response.headers.get('x-request-id'),
        }));
        const logged = JSON.stringify([logger.info.mock.calls, logger.error.mock.calls]);
        expect(logged).not.toContain('Hans');
        expect(logged).not.toContain('pilot@example.com');
        expect(logger.info).not.toHaveBeenCalledWith('Movement deleted', expect.anything());
      });

      it.each([
        ['an unknown code', { ok: false, code: 'internal', reason: 'not-owner' }],
        ['an unknown reason', { ok: false, code: 'permission-denied', reason: 'something' }],
        ['a not-found code with another reason', { ok: false, code: 'failed-precondition', reason: 'not-found' }],
      ])('answers 500 for a decision with %s', async (label, decision) => {
        repository.deleteMovementIf.mockResolvedValue(decision);

        const response = await remove(`/api/app/movements/departures/${KEY}`);

        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({ error: { code: 'internal', message: 'Internal error' } });
      });

      it('answers 404, never 403, for none, also to a login with read access and to an admin', async () => {
        await expectError(await remove(`/api/app/movements/departures/${KEY}`, 'other-uid'), 404, NOT_FOUND);
        await expectError(await remove(`/app/movements/arrivals/${KEY}`, 'admin-uid'), 404, NOT_FOUND);
      });

      it('deletes a key of 128 characters (the longest one)', async () => {
        const longest = `-${'A'.repeat(126)}_`;
        storeDeparture(longest, { createdBy: 'pilot@example.com' });

        expect((await remove(`/api/app/movements/departures/${longest}`)).status).toBe(204);
        expect(isStored('departure', longest)).toBe(false);
        expect(repository.deleteMovementIf).toHaveBeenCalledWith('departure', longest, expect.any(Function));
      });

      // On every answer of the handler: no caching, and the log carries
      // requestId, uid, type, key (and the reason) only: never personal
      // data, movement values or tokens.
      it('answers with Cache-Control: no-store and logs no personal data or tokens, whatever the outcome', async () => {
        const personal = { firstname: 'Hans', phone: '+41 79 000 00 00', email: 'hans@example.com' };
        repository = fakeRepository({ settings: LOCK });
        storeDeparture(KEY, { createdBy: 'admin@example.com', ...personal });
        storeDeparture('-Nown', { createdBy: 'pilot@example.com', ...personal });
        storeArrival(KEY, { ...lockedAt('pilot@example.com'), ...personal });

        const outcomes = [
          ['another pilot\'s', `/api/app/movements/departures/${KEY}`, 'pilot-uid', 404],
          ['read access, another\'s', `/api/app/movements/departures/${KEY}`, 'other-uid', 403],
          ['guest', `/api/app/movements/departures/${KEY}`, 'guest', 403],
          ['kiosk', `/api/app/movements/departures/${KEY}`, 'kiosk', 403],
          ['none', '/api/app/movements/arrivals/-Nnone', 'admin-uid', 404],
          ['locked', `/api/app/movements/arrivals/${KEY}`, 'admin-uid', 409],
          ['own', '/api/app/movements/departures/-Nown', 'pilot-uid', 204],
        ];
        for (const [label, path, uid, status] of outcomes) {
          const response = await remove(path, uid);
          expect([label, response.status, response.headers.get('cache-control')]).toEqual([label, status, 'no-store']);
        }

        const logged = JSON.stringify([logger.info.mock.calls, logger.warn.mock.calls, logger.error.mock.calls]);
        ['@', 'Hans', '+41', 'token-', 'Bearer', 'HBABC'].forEach(text =>
          expect([text, logged.includes(text)]).toEqual([text, false]));
        expect(logger.warn).not.toHaveBeenCalled();
        expect(logger.error).not.toHaveBeenCalled();
        expect(logger.info).toHaveBeenCalledTimes(outcomes.length);
        logger.info.mock.calls.forEach(([message, context]) => {
          const fields = message === 'Movement deleted'
            ? ['key', 'requestId', 'type', 'uid']
            : ['key', 'reason', 'requestId', 'type', 'uid'];
          expect([message, Object.keys(context).sort()]).toEqual([message, fields]);
          expect(['Movement deleted', 'Movement delete refused']).toContain(message);
        });
      });
    });

    describe('one movement on shared access (lspv)', () => {
      const shared = loadVariant('lspv');
      let sharedServer;

      beforeAll(async () => {
        const app = express();
        registerMovementItemRoutes(app, shared.serverConfig, {
          auth: fakeAuth,
          db: fakeDb,
          repository: new Proxy({}, { get: (_, method) => repository[method] }),
        });
        sharedServer = await listen(app);
      });

      afterAll(() => sharedServer.close());

      const request = (method, path, uid) => sharedServer.request(path, {
        method, headers: uid ? { Authorization: `Bearer token-${uid}` } : {},
      });
      const storeShared = () => {
        repository.movements[`departure/${KEY}`] = stored('departure', shared.policy, {
          createdBy: 'pilot@example.com', firstname: 'Hans',
        });
      };

      it.each(['static-uid', 'guest', 'kiosk'])('gives %s any movement in full', async uid => {
        storeShared();

        const response = await request('GET', `/api/app/movements/departures/${KEY}`, uid);

        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect((await response.json()).movement).toEqual({
          type: 'departure', key: KEY, ...departureInput(shared.policy), firstname: 'Hans', createdBy: 'pilot@example.com',
        });
      });

      it('lets a static login without e-mail delete any movement', async () => {
        storeShared();

        const response = await request('DELETE', `/api/app/movements/departures/${KEY}`, 'static-uid');

        expect(response.status).toBe(204);
        expect(repository.movements[`departure/${KEY}`]).toBeUndefined();
      });

      it.each(['guest', 'kiosk'])('answers 403 shared-session to the %s session', async uid => {
        storeShared();

        const response = await request('DELETE', `/api/app/movements/departures/${KEY}`, uid);

        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({
          error: { code: 'permission-denied', message: 'Not available to shared sessions', details: { reason: 'shared-session' } },
        });
        expect(repository.movements[`departure/${KEY}`]).toBeDefined();
        expect(repository.deleteMovementIf).not.toHaveBeenCalled();
      });

      it('answers 404 for none', async () => {
        const response = await request('DELETE', `/api/app/movements/departures/${KEY}`, 'static-uid');

        expect(response.status).toBe(404);
        expect((await response.json()).error.details).toEqual({ reason: 'not-found' });
      });

      it('serves no other movement route', async () => {
        const create = await sharedServer.request('/api/app/movements/departures', {
          method: 'POST',
          headers: { Authorization: 'Bearer token-static-uid', 'Content-Type': 'application/json' },
          body: JSON.stringify(departureInput(shared.policy)),
        });
        expect(create.status).toBe(404);
        const update = await sharedServer.request(`/api/app/movements/departures/${KEY}`, {
          method: 'PATCH',
          headers: { Authorization: 'Bearer token-static-uid', 'Content-Type': 'application/json' },
          body: JSON.stringify({ remarks: 'x' }),
        });
        expect(update.status).toBe(404);
        expect(repository.createMovement).not.toHaveBeenCalled();
        expect(repository.updates).toEqual([]);
      });
    });

    describe('failures', () => {
      // The API writes as the server (Admin SDK): the database rules are
      // no longer asked, so no write fails as a rules denial any more. A
      // failing write is a plain internal error (no reason), even one whose
      // error looks like the REST client's former RulesRejectedError.
      it('answers a failing create with a plain 500, never with reason rules-rejected', async () => {
        const failure = new Error('Database rules rejected the write of departures');
        failure.name = 'RulesRejectedError';
        repository.createMovement.mockRejectedValue(failure);

        const response = await send('POST', '/api/app/movements/departures', { body: departureInput(policy) });

        await expectError(response, 500, { code: 'internal', message: 'Internal error' });
        expect(logger.error).toHaveBeenCalledWith('API request failed', expect.anything());
        expect(logger.error).not.toHaveBeenCalledWith(
          'Movement write rejected by database rules after the domain accepted it', expect.anything());
      });

      it('answers a failing update transaction with a plain 500', async () => {
        storeDeparture(KEY, { createdBy: 'pilot@example.com' });
        repository.updateMovementIf.mockRejectedValue(new Error('Movement update was not committed'));

        const response = await send('PATCH', `/api/app/movements/departures/${KEY}`, { body: { remarks: 'x' } });

        await expectError(response, 500, { code: 'internal', message: 'Internal error' });
        expect(logger.error).toHaveBeenCalledWith('API request failed', expect.anything());
      });

      it('answers 404 when the movement is gone by the time of the transaction, and re-creates nothing', async () => {
        storeDeparture(KEY, { createdBy: 'pilot@example.com' });
        const gone = jest.fn(async (type, key, decide) => decide(null));
        repository.updateMovementIf.mockImplementation(gone);

        await expectError(
          await send('PATCH', `/api/app/movements/departures/${KEY}`, { body: { remarks: 'x' } }),
          404,
          { code: 'not-found', message: 'Movement not found', details: { reason: 'not-found' } }
        );
        expect(repository.createMovement).not.toHaveBeenCalled();
      });

      it('answers 500 when the repository fails', async () => {
        storeDeparture(KEY, { createdBy: 'pilot@example.com' });
        repository.updateMovementIf.mockRejectedValue(new Error('socket hang up'));

        const response = await send('PATCH', `/api/app/movements/departures/${KEY}`, { body: { remarks: 'x' } });

        await expectError(response, 500, { code: 'internal', message: 'Internal error' });
        expect(logger.error).toHaveBeenCalledWith('API request failed', expect.anything());
        expect(logger.error).not.toHaveBeenCalledWith(
          'Movement write rejected by database rules after the domain accepted it', expect.anything());
      });

      it('answers 500 when the settings cannot be read', async () => {
        repository.loadWriteSettings.mockRejectedValue(new Error('permission denied'));

        const response = await send('POST', '/api/app/movements/departures', { body: departureInput(policy) });

        await expectError(response, 500, { code: 'internal', message: 'Internal error' });
      });
    });

    describe('Cache-Control of the writes and the period list', () => {
      const FROM = '2026-11-20T00:00:00.000Z';
      const TO = '2026-11-20T23:59:59.999Z';

      it('sends Cache-Control: no-store on every write answer', async () => {
        storeDeparture(KEY, { createdBy: 'pilot@example.com' });
        storeDeparture('other', { createdBy: 'other@example.com' });
        const answers = [];
        const record = async (label, response) => answers.push([label, response.status, response.headers.get('cache-control')]);

        await record('created', await send('POST', '/api/app/movements/departures', { body: departureInput(policy) }));
        await record('updated', await send('PATCH', `/api/app/movements/departures/${KEY}`, { body: { remarks: 'x' } }));
        await record('invalid', await send('POST', '/api/app/movements/departures', { body: departureInput(policy, { mtow: 0 }) }));
        await record('no token', await send('POST', '/api/app/movements/departures', { uid: null, body: departureInput(policy) }));
        await record('not owner', await send('PATCH', '/api/app/movements/departures/other', { body: { remarks: 'x' } }));
        await record('unknown key', await send('PATCH', '/api/app/movements/departures/missing', { body: { remarks: 'x' } }));
        repository.loadWriteSettings.mockResolvedValue({
          lockDate: Date.parse('2026-06-30T00:00:00.000Z'), lockDateIso: null, customsBaseUrl: null,
        });
        await record('locked', await send('PATCH', `/api/app/movements/departures/${KEY}`, { body: { remarks: 'x' } }));
        repository.loadWriteSettings.mockResolvedValue({ lockDate: null, lockDateIso: null, customsBaseUrl: null });
        repository.createMovement.mockRejectedValue(new Error('socket hang up'));
        await record('failed', await send('POST', '/app/movements/departures', { body: departureInput(policy) }));

        expect(answers).toEqual([
          ['created', 201, 'no-store'],
          ['updated', 200, 'no-store'],
          ['invalid', 400, 'no-store'],
          ['no token', 401, 'no-store'],
          ['not owner', 403, 'no-store'],
          ['unknown key', 404, 'no-store'],
          ['locked', 409, 'no-store'],
          ['failed', 500, 'no-store'],
        ]);
      });

      it('sends Cache-Control: no-store on every answer of the period list', async () => {
        listed = [];
        associations = new Map();
        const ok = await send('GET', `/api/app/movements?${new URLSearchParams({ from: FROM, to: TO })}`);
        const bad = await send('GET', `/api/app/movements?${new URLSearchParams({ from: 'yesterday', to: TO })}`);
        const unauthenticated = await send('GET', `/app/movements?${new URLSearchParams({ from: FROM, to: TO })}`, { uid: null });

        expect([ok, bad, unauthenticated].map(response => [response.status, response.headers.get('cache-control')]))
          .toEqual([[200, 'no-store'], [400, 'no-store'], [401, 'no-store']]);
      });
    });

    describe('logging of the writes', () => {
      // Every argument the logger got, as one string.
      const loggedText = () => JSON.stringify([logger.info, logger.warn, logger.error].map(fn => fn.mock.calls));
      const PERSONAL = { email: 'contact.hidden@example.org', lastname: 'Wolkenschieber', phone: '+41 79 123 45 67' };

      it('logs a saved movement without its values', async () => {
        const body = departureInput(policy, PERSONAL);

        const response = await send('POST', '/api/app/movements/departures', { body });

        expect(response.status).toBe(201);
        expect(logger.info).toHaveBeenCalledWith('Movement saved', {
          requestId: response.headers.get('x-request-id'),
          uid: 'pilot-uid',
          type: 'departure',
          key: 'new-key',
          created: true,
        });
        [...Object.values(PERSONAL), 'pilot@example.com', 'token-pilot-uid'].forEach(value =>
          expect(loggedText()).not.toContain(value));
      });

      it('logs a saved edit as not created', async () => {
        storeArrival(KEY, { createdBy: 'pilot@example.com' });

        const response = await send('PATCH', `/api/app/movements/arrivals/${KEY}`, { body: { remarks: 'Wolkenschieber' } });

        expect(response.status).toBe(200);
        expect(logger.info).toHaveBeenCalledWith('Movement saved', {
          requestId: response.headers.get('x-request-id'), uid: 'pilot-uid', type: 'arrival', key: KEY, created: false,
        });
        expect(loggedText()).not.toContain('Wolkenschieber');
      });

      it('logs a refused write with its fields and reasons, without values', async () => {
        storeDeparture(KEY, { createdBy: 'other@example.com' });

        const invalid = await send('POST', '/api/app/movements/departures', {
          body: departureInput(policy, { ...PERSONAL, runway: '99' }),
        });
        const notOwner = await send('PATCH', `/api/app/movements/departures/${KEY}`, { body: { remarks: 'Wolkenschieber' } });

        expect([invalid.status, notOwner.status]).toEqual([400, 403]);
        expect(logger.info).toHaveBeenCalledWith('Movement write refused', {
          requestId: invalid.headers.get('x-request-id'),
          uid: 'pilot-uid',
          type: 'departure',
          key: null,
          code: 'invalid-argument',
          reason: null,
          fields: [{ field: 'runway', reason: 'not-allowed' }],
          unknownFieldCount: 0,
        });
        expect(logger.info).toHaveBeenCalledWith('Movement write refused', {
          requestId: notOwner.headers.get('x-request-id'),
          uid: 'pilot-uid',
          type: 'departure',
          key: KEY,
          code: 'permission-denied',
          reason: 'not-owner',
          fields: [],
          unknownFieldCount: 0,
        });
        expect(logger.info).not.toHaveBeenCalledWith('Movement saved', expect.anything());
        [...Object.values(PERSONAL), 'pilot@example.com', 'other@example.com', '"99"'].forEach(value =>
          expect(loggedText()).not.toContain(value));
      });

      it('logs the lock and a missing movement with their reasons', async () => {
        repository = fakeRepository({ settings: { lockDate: Date.parse('2026-06-30T00:00:00.000Z') } });

        const locked = await send('POST', '/api/app/movements/departures', { body: departureInput(policy) });
        const missing = await send('PATCH', `/api/app/movements/arrivals/${KEY}`, { body: { remarks: 'x' } });

        expect([locked.status, missing.status]).toEqual([409, 404]);
        expect(logger.info).toHaveBeenCalledWith('Movement write refused', expect.objectContaining({
          key: null, code: 'failed-precondition', reason: 'movement-locked', fields: [], unknownFieldCount: 0,
        }));
        expect(logger.info).toHaveBeenCalledWith('Movement write refused', expect.objectContaining({
          type: 'arrival', key: KEY, code: 'not-found', reason: 'not-found', fields: [], unknownFieldCount: 0,
        }));
      });

      it('logs the nested fields of the payment method by their known names', async () => {
        storeArrival(KEY, { createdBy: 'pilot@example.com' });

        const response = await send('PATCH', `/api/app/movements/arrivals/${KEY}`, {
          body: { paymentMethod: { method: 'bitcoin' } },
        });

        expect(response.status).toBe(400);
        expect(logger.info).toHaveBeenCalledWith('Movement write refused', expect.objectContaining({
          code: 'invalid-argument',
          fields: [{ field: 'paymentMethod.method', reason: 'not-allowed' }],
          unknownFieldCount: 0,
        }));
        expect(loggedText()).not.toContain('bitcoin');
      });

      it('logs no field name the caller made up', async () => {
        const forged = 'x'.repeat(300) + '<forged log line>';
        const body = { ...departureInput(policy), [forged]: 1 };

        const response = await send('POST', '/api/app/movements/departures', { body });

        expect(response.status).toBe(400);
        expect((await response.json()).error.details.validationErrors).toEqual([{ field: forged, reason: 'unknown-field' }]);
        expect(logger.info).toHaveBeenCalledWith('Movement write refused', expect.objectContaining({
          code: 'invalid-argument', reason: null, fields: [], unknownFieldCount: 1,
        }));
        expect(loggedText()).not.toContain('<forged log line>');
        expect(loggedText()).not.toContain('x'.repeat(300));
      });

      it('logs a failing write without the movement\'s values or made-up keys', async () => {
        const odd = 'y'.repeat(300) + '<odd>';
        const input = departureInput(policy, PERSONAL);
        const body = { ...input, [odd]: null };
        storeDeparture(KEY, { createdBy: 'pilot@example.com', ...PERSONAL });
        repository.createMovement.mockRejectedValue(new Error('write failed'));
        repository.updateMovementIf.mockRejectedValue(new Error('transaction failed'));

        const created = await send('POST', '/api/app/movements/departures', { body });
        const updated = await send('PATCH', `/api/app/movements/departures/${KEY}`, { body: { ...PERSONAL, [odd]: null } });

        await expectError(created, 500, { code: 'internal', message: 'Internal error' });
        await expectError(updated, 500, { code: 'internal', message: 'Internal error' });
        expect(loggedText()).not.toContain('<odd>');
        Object.values(PERSONAL).forEach(value => expect(loggedText()).not.toContain(value));
      });
    });

    // What @google-cloud/functions-framework mounts before any route: every
    // content type parsed, up to 1 GB, the bytes kept in req.rawBody.
    function useFunctionsFrameworkParsers(app) {
      const options = { limit: '1024mb', verify: (req, res, buffer) => { req.rawBody = buffer; } };
      app.use(express.json(options));
      app.use(express.text(options));
      app.use(express.urlencoded({ ...options, extended: true }));
      app.use(express.raw({ ...options, type: '*/*' }));
    }

    describe('behind the Cloud Functions body parsers', () => {
      let framework;

      beforeAll(async () => {
        const app = express();
        useFunctionsFrameworkParsers(app);
        registerMovementRoutes(app, serverConfig, {
          auth: fakeAuth,
          db: fakeDb,
          repository: new Proxy({}, { get: (_, method) => repository[method] }),
        });
        framework = await listen(app);
      });

      afterAll(() => framework.close());

      const post = (contentType, body) => framework.request('/api/app/movements/departures', {
        method: 'POST',
        headers: { Authorization: 'Bearer token-guest', 'Content-Type': contentType },
        body,
      });

      const invalidBody = message => ({
        code: 'invalid-argument', message, details: { reason: 'invalid-body' },
      });

      it('creates a movement from a JSON body', async () => {
        const response = await post('application/json', JSON.stringify(departureInput(policy)));

        expect(response.status).toBe(201);
        expect(repository.createMovement).toHaveBeenCalledTimes(1);
      });

      it('answers 400 for a binary body instead of checking it byte by byte', async () => {
        const response = await post('application/octet-stream', Buffer.alloc(200000, 65));

        await expectError(response, 400, invalidBody('The body must be a JSON object'));
        expect(repository.createMovement).not.toHaveBeenCalled();
      });

      it('answers 400 for a URL-encoded body', async () => {
        const response = await post('application/x-www-form-urlencoded', 'immatriculation=HBABC&runway[a]=1');

        await expectError(response, 400, invalidBody('The body must be a JSON object'));
      });

      it('answers 400 for a JSON body over 64 KB', async () => {
        const body = { ...departureInput(policy), remarks: 'x'.repeat(64 * 1024) };

        await expectError(await post('application/json', JSON.stringify(body)), 400, {
          code: 'invalid-argument',
          message: 'Malformed request body',
          details: { reason: 'body-too-large' },
        });
        expect(repository.createMovement).not.toHaveBeenCalled();
      });

      it('answers 400 for a deeply nested JSON body', async () => {
        const body = { ...departureInput(policy), remarks: nested(4000) };

        await expectError(await post('application/json', JSON.stringify(body)), 400,
          invalidBody('The body is nested too deeply'));
        expect(logger.error).not.toHaveBeenCalled();
      });
    });

    describe('with tokens of the central login (centralLogin)', () => {
      const CENTRAL_LOGIN = {
        issuer: 'https://login.example.ch',
        jwksUri: 'https://login.example.ch/jwks',
        audience: 'flightbox-lsze-test',
      };
      const SUB = '7f3c1a52-0d7e-4c43-9a55-2a1f1a0e8b11';
      const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const jwks = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'ES256', use: 'sig' }] };
      let login;
      let withoutConfig;

      // What the login issues to the hub by token exchange.
      const loginToken = (claims = {}, audience = CENTRAL_LOGIN.audience) => jwt.sign(
        { sub: SUB, email: 'pilot@example.com', email_verified: true, scope: 'movements:write', ...claims },
        privateKey,
        { algorithm: 'ES256', issuer: CENTRAL_LOGIN.issuer, audience, expiresIn: 300, header: { typ: 'at+jwt', kid: 'k1', alg: 'ES256' } }
      );

      const loginActorOf = (email = 'pilot@example.com', scopes = ['movements:write']) => ({
        uid: `login:${SUB}`, email, emailVerified: true, isAdmin: false, isGuest: false, isKiosk: false, scopes,
      });

      beforeAll(async () => {
        const fetchImpl = jest.fn(async () => ({ ok: true, status: 200, json: async () => jwks }));
        const repositoryProxy = new Proxy({}, { get: (_, method) => repository[method] });
        const app = express();
        registerMovementRoutes(app, { ...serverConfig, centralLogin: CENTRAL_LOGIN }, {
          auth: fakeAuth,
          db: fakeDb,
          repository: repositoryProxy,
          loginTokens: createLoginTokenVerifier(CENTRAL_LOGIN, { fetchImpl }),
          counterpartLimiter: new Proxy({}, { get: (_, method) => counterpartLimiter[method] }),
        });
        login = await listen(app);

        const plain = express();
        registerMovementRoutes(plain, serverConfig, { auth: fakeAuth, db: fakeDb, repository: repositoryProxy });
        withoutConfig = await listen(plain);
      });

      afterAll(() => Promise.all([login.close(), withoutConfig.close()]));

      const sendWith = (target, method, path, token, body) => target.request(path, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });

      it('creates a departure owned by the pilot of the token', async () => {
        const response = await sendWith(login, 'POST', '/api/app/movements/departures', loginToken(), departureInput(policy));

        expect(response.status).toBe(201);
        expect(repository.createMovement).toHaveBeenCalledWith('departure', {
          ...departureInput(policy),
          createdBy: 'pilot@example.com',
          negativeTimestamp: NEGATIVE_TIMESTAMP,
          createdBy_orderKey: toOrderKey('pilot@example.com', NEGATIVE_TIMESTAMP),
        });
      });

      it('creates a movement with the address the pilot signs in with, also under .swiss', async () => {
        const email = 'pilot@verein.swiss';
        const response = await sendWith(login, 'POST', '/api/app/movements/departures',
          loginToken({ email }), departureInput(policy, { email }));

        expect(response.status).toBe(201);
        expect(repository.createMovement).toHaveBeenCalledWith(
          'departure', expect.objectContaining({ email, createdBy: email }));
      });

      it('updates the pilot\'s own movement, also one recorded in the app', async () => {
        storeArrival(KEY, { createdBy: 'pilot@example.com' });

        const response = await sendWith(login, 'PATCH', `/api/app/movements/arrivals/${KEY}`, loginToken(), { landingCount: 2 });

        expect(response.status).toBe(200);
        expect(repository.updates).toEqual([['arrival', KEY, expect.objectContaining({ landingCount: 2 })]]);
      });

      it('answers 403 for a movement of another pilot', async () => {
        storeArrival(KEY, { createdBy: 'other@example.com' });

        const response = await sendWith(login, 'PATCH', `/api/app/movements/arrivals/${KEY}`, loginToken(), { landingCount: 2 });

        expect(response.status).toBe(403);
        expect(repository.updates).toEqual([]);
      });

      it('answers 401 for a token of another instance or without the scope', async () => {
        for (const token of [loginToken({}, 'flightbox-lszt-prod'), loginToken({ scope: 'openid' }), loginToken({ email_verified: false })]) {
          const response = await sendWith(login, 'POST', '/api/app/movements/departures', token, departureInput(policy));
          expect(response.status).toBe(401);
        }
        expect(repository.createMovement).not.toHaveBeenCalled();
      });

      it('needs movements:write to write and movements:read to list', async () => {
        const readOnly = loginToken({ scope: 'movements:read' });
        const writeOnly = loginToken({ scope: 'movements:write' });
        const query = '/api/app/movements?from=2026-11-20T00:00:00.000Z&to=2026-11-20T23:59:59.999Z';

        const write = await sendWith(login, 'POST', '/api/app/movements/departures', readOnly, departureInput(policy));
        expect(write.status).toBe(403);
        expect((await write.json()).error.details).toEqual({ reason: 'insufficient-scope' });
        expect(repository.createMovement).not.toHaveBeenCalled();

        const readWithoutScope = await login.request(query, { headers: { Authorization: `Bearer ${writeOnly}` } });
        expect(readWithoutScope.status).toBe(403);

        const read = await login.request(query, { headers: { Authorization: `Bearer ${readOnly}` } });
        expect(read.status).toBe(200);
        expect(repository.loadReaderFacts).toHaveBeenCalledWith(loginActorOf('pilot@example.com', ['movements:read']));

        storeDeparture(KEY, { createdBy: 'pilot@example.com' });
        const one = `/api/app/movements/departures/${KEY}`;
        expect((await login.request(one, { headers: { Authorization: `Bearer ${writeOnly}` } })).status).toBe(403);
        expect((await login.request(one, { headers: { Authorization: `Bearer ${readOnly}` } })).status).toBe(200);
      });

      it('lets a token with profile:read only reach no movement route', async () => {
        const profileOnly = loginToken({ scope: 'profile:read' });
        storeArrival(KEY, { createdBy: 'pilot@example.com' });
        const requests = [
          ['POST', '/api/app/movements/departures', departureInput(policy)],
          ['PATCH', `/api/app/movements/arrivals/${KEY}`, { landingCount: 2 }],
          ['GET', '/api/app/movements?from=2026-11-20T00:00:00.000Z&to=2026-11-20T23:59:59.999Z'],
          ['GET', `/api/app/movements/arrivals/${KEY}`],
          ['GET', `/api/app/movements/arrivals/${KEY}/payment`],
          ['POST', `/api/app/movements/arrivals/${KEY}/payment`, { method: 'invoice' }],
          ['POST', '/app/movements/arrivals', arrivalInput(policy)],
        ];

        for (const [method, path, body] of requests) {
          const response = await login.request(path, {
            method,
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${profileOnly}` },
            body: body === undefined ? undefined : JSON.stringify(body),
          });
          expect([method, path, response.status]).toEqual([method, path, 403]);
          expect((await response.json()).error.details).toEqual({ reason: 'insufficient-scope' });
        }
        Object.values(repository)
          .filter(member => typeof member === 'function' && jest.isMockFunction(member))
          .forEach(mock => expect(mock).not.toHaveBeenCalled());

        // The delete takes no token of the central login at all.
        const deletion = await login.request(`/api/app/movements/arrivals/${KEY}`, {
          method: 'DELETE', headers: { Authorization: `Bearer ${profileOnly}` },
        });
        expect(deletion.status).toBe(401);
        expect((await deletion.json()).error.code).toBe('unauthenticated');
        expect(repository.deleteMovementIf).not.toHaveBeenCalled();

        // Nor the status and the cancel of a card payment (the web app's).
        for (const [method, path] of [
          ['GET', `/api/app/movements/arrivals/${KEY}/payment/-Npay1aaaaaaaaaaaaaa`],
          ['POST', `/api/app/movements/arrivals/${KEY}/payment/-Npay1aaaaaaaaaaaaaa/cancel`],
        ]) {
          const response = await login.request(path, { method, headers: { Authorization: `Bearer ${loginToken()}` } });
          expect([method, path, response.status]).toEqual([method, path, 401]);
        }
        expect(repository.movements[`arrival/${KEY}`]).toBeDefined();
      });

      describe('GET /api/app/movements/:type/:key', () => {
        const readToken = (claims = {}) => loginToken({ scope: 'movements:read', ...claims });
        const getOne = (path, token = readToken()) => login.request(path, { headers: { Authorization: `Bearer ${token}` } });

        beforeEach(() => {
          associations = new Map();
        });

        it('gives the pilot their own movement as GET /app/movements lists it', async () => {
          storeDeparture(KEY, { createdBy: 'pilot@example.com', firstname: 'Hans' });
          associations = new Map([[`departure/${KEY}`, { key: 'a-own', type: 'arrival' }]]);
          repository.findMovementOwners.mockResolvedValue(new Map([['arrival/a-own', 'pilot@example.com']]));

          const response = await getOne(`/api/app/movements/departures/${KEY}`);

          expect(response.status).toBe(200);
          expect(response.headers.get('cache-control')).toBe('no-store');
          const { movement } = await response.json();
          expect(movement).toMatchObject({
            type: 'departure', key: KEY, own: true, dateTime: DATE_TIME, firstname: 'Hans',
            associatedMovement: { type: 'arrival', key: 'a-own' },
          });
          expect(movement).not.toHaveProperty('negativeTimestamp');
          expect(repository.readMovement).toHaveBeenCalledWith('departure', KEY);
          expect(repository.findMovement).not.toHaveBeenCalled();
        });

        it('gives a caller with read access another\'s movement without personal data', async () => {
          storeArrival(KEY, { createdBy: 'other@example.com', firstname: 'Hans' });
          repository.loadReaderFacts.mockResolvedValue({ appUid: null, admin: false, onReadAccessList: true });

          const response = await getOne(`/app/movements/arrivals/${KEY}`);

          expect(response.status).toBe(200);
          const { movement } = await response.json();
          expect(movement).toMatchObject({ type: 'arrival', key: KEY, own: false, dateTime: DATE_TIME });
          expect(movement).not.toHaveProperty('firstname');
          expect(movement).not.toHaveProperty('createdBy');
          expect(repository.findMovement).not.toHaveBeenCalled();
        });

        it('answers 404 for another pilot\'s movement', async () => {
          storeArrival(KEY, { createdBy: 'other@example.com', firstname: 'Hans' });

          const response = await getOne(`/api/app/movements/arrivals/${KEY}`);

          expect(response.status).toBe(404);
          expect(await response.json()).toEqual({
            error: { code: 'not-found', message: 'Movement not found', details: { reason: 'not-found' } },
          });
          expect(repository.findMovement).not.toHaveBeenCalled();
        });

        // The repository reads the movement whoever created it (Admin SDK):
        // the use case decides, by the exact address.
        it('answers 404 alike for a movement of the address in other letter case and for none', async () => {
          storeArrival(KEY, { createdBy: 'PILOT@example.com', firstname: 'Hans' });

          const variant = await getOne(`/api/app/movements/arrivals/${KEY}`);
          const none = await getOne('/api/app/movements/arrivals/-Nnone');

          expect([variant.status, none.status]).toEqual([404, 404]);
          expect(await variant.json()).toEqual(await none.json());
        });

        it('gives Firebase ID tokens the full view on the same app', async () => {
          storeDeparture(KEY, { createdBy: 'pilot@example.com', firstname: 'Hans' });

          const response = await login.request(`/api/app/movements/departures/${KEY}`, {
            headers: { Authorization: 'Bearer token-pilot-uid' },
          });

          expect(response.status).toBe(200);
          const { movement } = await response.json();
          expect(movement).not.toHaveProperty('own');
          expect(movement).toMatchObject({ firstname: 'Hans', createdBy: 'pilot@example.com' });
          expect(repository.findMovement).toHaveBeenCalledWith('departure', KEY);
          expect(repository.readMovement).not.toHaveBeenCalled();
        });
      });

      describe('DELETE /api/app/movements/:type/:key', () => {
        it('answers 401 to a token of the central login, whatever its scopes', async () => {
          storeDeparture(KEY, { createdBy: 'pilot@example.com' });
          for (const scope of ['movements:write', 'movements:read', 'movements:write movements:read profile:read']) {
            const response = await login.request(`/api/app/movements/departures/${KEY}`, {
              method: 'DELETE', headers: { Authorization: `Bearer ${loginToken({ scope })}` },
            });
            expect([scope, response.status]).toEqual([scope, 401]);
            expect((await response.json()).error.code).toBe('unauthenticated');
          }
          expect(repository.deleteMovementIf).not.toHaveBeenCalled();
          expect(repository.loadReaderFacts).not.toHaveBeenCalled();
          expect(repository.movements[`departure/${KEY}`]).toBeDefined();
        });

        it('lets Firebase ID tokens delete on the same app', async () => {
          storeDeparture(KEY, { createdBy: 'pilot@example.com' });

          const response = await login.request(`/api/app/movements/departures/${KEY}`, {
            method: 'DELETE', headers: { Authorization: 'Bearer token-pilot-uid' },
          });

          expect(response.status).toBe(204);
          expect(repository.movements[`departure/${KEY}`]).toBeUndefined();
        });
      });

      it('lets a token with the movement scopes and profile:read write and list', async () => {
        const all = loginToken({ scope: 'movements:write movements:read profile:read' });
        const query = '/api/app/movements?from=2026-11-20T00:00:00.000Z&to=2026-11-20T23:59:59.999Z';

        expect((await sendWith(login, 'POST', '/api/app/movements/departures', all, departureInput(policy))).status).toBe(201);
        expect((await login.request(query, { headers: { Authorization: `Bearer ${all}` } })).status).toBe(200);
      });

      it('rejects login tokens where centralLogin is not configured', async () => {
        const response = await sendWith(withoutConfig, 'POST', '/api/app/movements/departures', loginToken(), departureInput(policy));

        expect(response.status).toBe(401);
        expect(repository.createMovement).not.toHaveBeenCalled();
      });

      // The item routes exist on every project; where the project has no
      // centralLogin they take Firebase ID tokens only, so a central-login
      // token gets nothing there it could not get before.
      it('takes no login token on the item routes of a project without centralLogin', async () => {
        const app = express();
        registerMovementItemRoutes(app, loadVariant('lspv').serverConfig, {
          auth: fakeAuth, db: fakeDb, repository: new Proxy({}, { get: (_, method) => repository[method] }),
        });
        const itemsOnly = await listen(app);
        try {
          storeDeparture(KEY, { createdBy: 'pilot@example.com' });
          const token = loginToken({ scope: 'movements:read movements:write profile:read' });
          for (const method of ['GET', 'DELETE']) {
            const response = await itemsOnly.request(`/api/app/movements/departures/${KEY}`, {
              method, headers: { Authorization: `Bearer ${token}` },
            });
            expect([method, response.status]).toEqual([method, 401]);
            expect((await response.json()).error.code).toBe('unauthenticated');
          }
          ['findMovement', 'readMovement', 'loadReaderFacts', 'deleteMovementIf'].forEach(method =>
            expect([method, repository[method].mock.calls.length]).toEqual([method, 0]));
          expect(repository.movements[`departure/${KEY}`]).toBeDefined();
        } finally {
          await itemsOnly.close();
        }
      });

      describe('GET /api/app/movements/counterpart', () => {
        const HOUR = 60 * 60 * 1000;
        const DAY = 24 * HOUR;
        const iso = ms => new Date(ms).toISOString();
        // A period of today, relative to the clock: the use case checks the
        // window against the current time.
        const base = Math.floor(Date.now() / 1000) * 1000;
        const FROM = iso(base - 6 * HOUR);
        const TO = iso(base - 2 * HOUR);
        const QUERY = Object.freeze({ type: 'arrival', immatriculation: 'HB-KLA', location: 'lszh', from: FROM, to: TO });
        // The arrival from LSZH, recorded by staff, with everything an
        // arrival holds.
        const STAFF_ARRIVAL = stored('arrival', policy, {
          createdBy: 'staff@example.com',
          dateTime: iso(base - 4 * HOUR),
          negativeTimestamp: -(base - 4 * HOUR),
          immatriculation: 'HBKLA',
          location: 'LSZH',
          firstname: 'Erika',
          email: 'erika@example.com',
        });
        const readToken = (claims = {}) => loginToken({ scope: 'movements:read', ...claims });

        const ask = (query = QUERY, token = readToken(), target = login) => target.request(
          `/api/app/movements/counterpart?${new URLSearchParams(query)}`,
          { headers: token === null ? {} : { Authorization: `Bearer ${token}` } });

        beforeEach(() => {
          period = [];
          counterpartLimiter = fakeCounterpartLimiter();
        });

        const expectNothingChecked = () => {
          expect(counterpartLimiter.acquire).not.toHaveBeenCalled();
          expect(repository.loadMovementsOfPeriod).not.toHaveBeenCalled();
        };

        it('answers found: true for a counterpart recorded by someone else, and nothing else', async () => {
          period = [['-Nstaff1', STAFF_ARRIVAL]];

          const response = await ask();

          expect(response.status).toBe(200);
          expect(response.headers.get('cache-control')).toBe('no-store');
          expect(response.headers.get('x-request-id')).toBeTruthy();
          expect(await response.text()).toBe('{"found":true}');
          expect(repository.loadMovementsOfPeriod).toHaveBeenCalledWith('arrival', {
            fromMs: Date.parse(FROM), toMs: Date.parse(TO),
          });
          expect(counterpartLimiter.acquire).toHaveBeenCalledWith(`login:${SUB}`);
        });

        it('answers found: false when nothing matches', async () => {
          period = [['-Nstaff1', { ...STAFF_ARRIVAL, location: 'LSZB' }], ['-Nstaff2', { ...STAFF_ARRIVAL, immatriculation: 'HBKLB' }]];

          const response = await ask();

          expect(response.status).toBe(200);
          expect(response.headers.get('cache-control')).toBe('no-store');
          expect(await response.json()).toEqual({ found: false });
        });

        it('checks departures with the type departure', async () => {
          period = [['-Nd1', { ...STAFF_ARRIVAL, arrivalRoute: undefined, departureRoute: 'N' }]];

          const response = await ask({ ...QUERY, type: 'departure' });

          expect(await response.json()).toEqual({ found: true });
          expect(repository.loadMovementsOfPeriod).toHaveBeenCalledWith('departure', expect.anything());
        });

        it('logs each check without token or e-mail', async () => {
          period = [['-Nstaff1', STAFF_ARRIVAL]];
          const token = readToken();

          const response = await ask(QUERY, token);

          expect(logger.info).toHaveBeenCalledWith('Movement counterpart check', {
            requestId: response.headers.get('x-request-id'),
            uid: `login:${SUB}`,
            type: 'arrival',
            immatriculation: 'HBKLA',
            location: 'LSZH',
            from: FROM,
            to: TO,
            found: true,
          });
          const logged = JSON.stringify([logger.info.mock.calls, logger.warn.mock.calls, logger.error.mock.calls]);
          expect(logged).not.toContain('pilot@example.com');
          expect(logged).not.toContain(token);
        });

        it('answers 401 without a token', async () => {
          const response = await ask(QUERY, null);

          expect(response.status).toBe(401);
          expect(response.headers.get('www-authenticate')).toBe('Bearer');
          expect((await response.json()).error.code).toBe('unauthenticated');
          expectNothingChecked();
        });

        it('answers 403 insufficient-scope to a token without movements:read', async () => {
          for (const scope of ['movements:write', 'profile:read', 'movements:write profile:read']) {
            const response = await ask(QUERY, readToken({ scope }));

            expect(response.status).toBe(403);
            expect(await response.json()).toEqual({
              error: { code: 'permission-denied', message: 'The token does not allow movements:read', details: { reason: 'insufficient-scope' } },
            });
          }
          expectNothingChecked();
        });

        it('answers 403 central-login-required to Firebase ID tokens, also of admins and shared sessions', async () => {
          for (const uid of ['pilot-uid', 'admin-uid', 'guest', 'kiosk']) {
            const response = await ask(QUERY, `token-${uid}`);

            expect(response.status).toBe(403);
            expect(await response.json()).toEqual({
              error: { code: 'permission-denied', message: 'Only for the pilot app', details: { reason: 'central-login-required' } },
            });
          }
          expectNothingChecked();
        });

        it('answers 429 resource-exhausted beyond the limit, without reading', async () => {
          counterpartLimiter.acquire.mockResolvedValue(false);
          period = [['-Nstaff1', STAFF_ARRIVAL]];

          const response = await ask();

          expect(response.status).toBe(429);
          expect(response.headers.get('retry-after')).toBe(String(17 * 60 + 1));
          expect(response.headers.get('cache-control')).toBe('no-store');
          expect(await response.json()).toEqual({
            error: { code: 'resource-exhausted', message: 'Too many counterpart checks', details: { reason: 'rate-limited' } },
          });
          expect(repository.loadMovementsOfPeriod).not.toHaveBeenCalled();
          expect(logger.warn).toHaveBeenCalledWith('Movement counterpart check refused: rate limit', {
            requestId: response.headers.get('x-request-id'), uid: `login:${SUB}`,
          });
          expect(logger.info).not.toHaveBeenCalledWith('Movement counterpart check', expect.anything());
        });

        it('answers 400 for missing or invalid parameters', async () => {
          const required = ['type', 'immatriculation', 'location', 'from', 'to'].map(field => ({ field, reason: 'required' }));
          const cases = [
            [{}, required],
            [{ ...QUERY, type: 'arrivals' }, [{ field: 'type', reason: 'not-allowed' }]],
            [{ ...QUERY, immatriculation: '--' }, [{ field: 'immatriculation', reason: 'invalid-format' }]],
            [{ ...QUERY, immatriculation: 'X'.repeat(21) }, [{ field: 'immatriculation', reason: 'invalid-format' }]],
            [{ ...QUERY, location: 'LSZ' }, [{ field: 'location', reason: 'invalid-format' }]],
            [{ ...QUERY, location: 'Wiese bei Chur' }, [{ field: 'location', reason: 'invalid-format' }]],
            [{ ...QUERY, from: '2026-11-20' }, [{ field: 'from', reason: 'invalid-format' }]],
            [{ ...QUERY, to: '2026-11-20T10:00:00+01:00' }, [{ field: 'to', reason: 'invalid-format' }]],
            [{ ...QUERY, from: TO, to: FROM }, [{ field: 'to', reason: 'before-from' }]],
            [{ ...QUERY, from: iso(base - DAY - 2 * HOUR - 1) }, [{ field: 'to', reason: 'range-too-long' }]],
            [{ ...QUERY, from: iso(base - 33 * DAY), to: iso(base - 33 * DAY + HOUR) }, [{ field: 'from', reason: 'too-old' }]],
          ];
          for (const [query, validationErrors] of cases) {
            const response = await ask(query);
            expect(response.status).toBe(400);
            expect(response.headers.get('cache-control')).toBe('no-store');
            expect(await response.json()).toEqual({
              error: { code: 'invalid-argument', message: 'Invalid query', details: { reason: 'validation-failed', validationErrors } },
            });
          }
          expectNothingChecked();
        });

        it('rejects repeated parameters', async () => {
          const response = await login.request(
            `/api/app/movements/counterpart?${new URLSearchParams(QUERY)}&type=departure&location=LSZB`,
            { headers: { Authorization: `Bearer ${readToken()}` } });

          expect(response.status).toBe(400);
          expect((await response.json()).error.details.validationErrors).toEqual([
            { field: 'type', reason: 'not-allowed' }, { field: 'location', reason: 'invalid-format' },
          ]);
        });

        it('answers 500 without detail when the read fails', async () => {
          repository.loadMovementsOfPeriod.mockRejectedValue(new Error('permission denied'));

          const response = await ask();

          expect(response.status).toBe(500);
          expect(await response.json()).toEqual({ error: { code: 'internal', message: 'Internal error' } });
        });

        it('is also served without /api, and not at all where centralLogin is not set', async () => {
          const response = await login.request(
            `/app/movements/counterpart?${new URLSearchParams(QUERY)}`, { headers: { Authorization: `Bearer ${readToken()}` } });
          expect(response.status).toBe(200);

          const app = express();
          registerMovementRoutes(app, { ...serverConfig, centralLogin: undefined }, {
            auth: fakeAuth, db: fakeDb, repository: fakeRepository(),
          });
          const plain = await listen(app);
          try {
            expect((await ask(QUERY, 'token-pilot-uid', plain)).status).toBe(404);
          } finally {
            await plain.close();
          }
        });
      });
    });

    it('answers 500 when the config lacks the policy fields', async () => {
      const app = express();
      const brokenRepository = fakeRepository();
      brokenRepository.movements[`departure/${KEY}`] = stored('departure', policy, { createdBy: 'pilot@example.com' });
      registerMovementRoutes(app, {}, {
        auth: fakeAuth, db: fakeDb, repository: brokenRepository,
      });
      const broken = await listen(app);
      try {
        const response = await broken.request('/api/app/movements/departures', {
          method: 'POST',
          headers: { Authorization: 'Bearer token-pilot-uid', 'Content-Type': 'application/json' },
          body: JSON.stringify(departureInput(policy)),
        });

        expect(response.status).toBe(500);
        expect(logger.error).toHaveBeenCalledWith('API request failed', expect.objectContaining({
          error: expect.stringContaining('Invalid movement policy config'),
        }));

        for (const method of ['GET', 'DELETE']) {
          logger.error.mockClear();
          const one = await broken.request(`/api/app/movements/departures/${KEY}`, {
            method, headers: { Authorization: 'Bearer token-pilot-uid' },
          });
          expect([method, one.status]).toEqual([method, 500]);
          expect(one.headers.get('cache-control')).toBe('no-store');
          expect(await one.json()).toEqual({ error: { code: 'internal', message: 'Internal error' } });
          expect(logger.error).toHaveBeenCalledWith('API request failed', expect.objectContaining({
            error: expect.stringContaining('Invalid movement policy config'),
          }));
        }
        expect(brokenRepository.movements[`departure/${KEY}`]).toBeDefined();
        expect(brokenRepository.deleteMovementIf).not.toHaveBeenCalled();
      } finally {
        await broken.close();
      }
    });

    it('answers 500 on the item routes alone when the config lacks the policy fields', async () => {
      const app = express();
      const brokenRepository = fakeRepository();
      registerMovementItemRoutes(app, {}, { auth: fakeAuth, db: fakeDb, repository: brokenRepository });
      const broken = await listen(app);
      try {
        for (const method of ['GET', 'DELETE']) {
          const one = await broken.request(`/app/movements/arrivals/${KEY}`, {
            method, headers: { Authorization: 'Bearer token-pilot-uid' },
          });
          expect([method, one.status]).toEqual([method, 500]);
        }
        expect(brokenRepository.findMovement).not.toHaveBeenCalled();
        expect(brokenRepository.deleteMovementIf).not.toHaveBeenCalled();
      } finally {
        await broken.close();
      }
    });

    it('gives the central login the uid prefix the full view refuses', () => {
      expect(LOGIN_UID_PREFIX).toBe('login:');
      expect(CENTRAL_LOGIN_UID_PREFIX).toBe(LOGIN_UID_PREFIX);
    });

    describe('registerMovementItemRoutes', () => {
      const routesOf = app => app.router.stack
        .filter(layer => layer.route)
        .map(layer => [Object.keys(layer.route.methods).sort(), layer.route.path, layer.route.stack.length]);

      it('registers GET and DELETE of one movement, then the list, version and frequent aerodromes', () => {
        const app = express();
        registerMovementItemRoutes(app, serverConfig, { auth: fakeAuth, db: fakeDb, repository: fakeRepository() });

        expect(MOVEMENT_PATHS).toEqual(['/app/movements/:type/:key', '/api/app/movements/:type/:key']);
        expect(routesOf(app)).toEqual([
          [['get'], MOVEMENT_PATHS, 4],
          [['delete'], MOVEMENT_PATHS, 3],
          [['get'], ['/app/movements/list', '/api/app/movements/list'], 3],
          [['get'], ['/app/movements/version', '/api/app/movements/version'], 3],
          [['get'], ['/app/movements/frequent-aerodromes', '/api/app/movements/frequent-aerodromes'], 3],
        ]);
      });

      it('is part of registerMovementRoutes, after the list and before the payment routes', () => {
        const app = express();
        registerMovementRoutes(app, serverConfig, { auth: fakeAuth, db: fakeDb, repository: fakeRepository() });

        const routes = routesOf(app).map(([methods, paths]) => [methods, paths]);
        const getOne = routes.findIndex(([methods, paths]) => methods[0] === 'get' && JSON.stringify(paths) === JSON.stringify(MOVEMENT_PATHS));
        expect(getOne).toBeGreaterThan(0);
        expect(routes[getOne + 1]).toEqual([['delete'], MOVEMENT_PATHS]);
        expect(routes[getOne + 2]).toEqual([['get'], ['/app/movements/list', '/api/app/movements/list']]);
        expect(routes.filter(([methods]) => methods.includes('delete'))).toHaveLength(1);
        expect(routes.filter(([, paths]) => paths[0] === '/app/movements/list')).toHaveLength(1);
      });

      it('is followed in registerMovementRoutes by the four payment routes, once each', () => {
        const app = express();
        registerMovementRoutes(app, serverConfig, {
          auth: fakeAuth, db: fakeDb, repository: fakeRepository(), cardPayments: { create: jest.fn(), find: jest.fn() },
        });

        const routes = routesOf(app);
        const paymentPaths = [
          ['/app/movements/arrivals/:key/payment', '/api/app/movements/arrivals/:key/payment'],
          ['/app/movements/arrivals/:key/payment/:paymentId', '/api/app/movements/arrivals/:key/payment/:paymentId'],
          ['/app/movements/arrivals/:key/payment/:paymentId/cancel', '/api/app/movements/arrivals/:key/payment/:paymentId/cancel'],
        ];
        const payment = routes.filter(([, paths]) => paymentPaths.some(candidate => JSON.stringify(candidate) === JSON.stringify(paths)));
        expect(payment).toEqual([
          [['get'], paymentPaths[0], 5],
          [['post'], paymentPaths[0], 6],
          [['get'], paymentPaths[1], 4],
          [['post'], paymentPaths[2], 4],
        ]);
        const list = routes.findIndex(([, paths]) => paths[0] === '/app/movements/list');
        const firstPayment = routes.findIndex(([, paths]) => paths[0] === paymentPaths[0][0]);
        expect(firstPayment).toBeGreaterThan(list);
      });

      it('serves the status of a card payment through registerMovementRoutes with the given store', async () => {
        const entries = {
          '-Npay1aaaaaaaaaaaaaa': { arrivalReference: KEY, owner: 'pilot-uid', status: 'success', method: 'card', amount: 3000 },
        };
        const app = express();
        const ownRepository = fakeRepository();
        ownRepository.movements[`arrival/${KEY}`] = { ...stored('arrival', policy, { createdBy: 'pilot@example.com' }), feeTotalGross: 30 };
        registerMovementRoutes(app, serverConfig, {
          auth: fakeAuth,
          db: fakeDb,
          repository: ownRepository,
          cardPayments: { find: jest.fn(async id => entries[id] ?? null), cancelPending: jest.fn(), create: jest.fn(), waitForCheckout: jest.fn() },
        });
        const own = await listen(app);
        try {
          const response = await own.request(`/api/app/movements/arrivals/${KEY}/payment/-Npay1aaaaaaaaaaaaaa`, {
            headers: { Authorization: 'Bearer token-pilot-uid' },
          });
          expect(response.status).toBe(200);
          expect(await response.json()).toEqual({ status: 'success', method: 'card' });
        } finally {
          await own.close();
        }
      });

      it('is exported by the movements module', () => {
        expect(movementsModule.registerMovementItemRoutes).toBe(registerMovementItemRoutes);
        expect(movementsModule.registerMovementRoutes).toBe(registerMovementRoutes);
      });
    });
  });
});
