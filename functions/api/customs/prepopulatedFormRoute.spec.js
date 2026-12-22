/** @jest-environment node */
'use strict';

jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/app', () => ({ getApp: jest.fn() }));
// The sign-in check of the route: here a stub that takes the caller from
// test headers (fbAuthExcludingShared answers guest and kiosk itself).
jest.mock('../fbAuth', () => ({
  fbAuth: jest.fn(),
  fbAdminAuth: jest.fn(),
  fbAdminOrReadAccessAuth: jest.fn(),
  fbAuthExcludingShared: jest.fn((req, res, next) => {
    req.fbUserId = req.get('x-test-uid');
    req.fbUserEmail = req.get('x-test-email') || undefined;
    req.fbUserEmailVerified = req.get('x-test-email-verified') === 'true';
    next();
  }),
}));

const express = require('express');
const { registerPrepopulatedFormRoute, prepopulatedFormHandler, PATHS } = require('./prepopulatedFormRoute');
const { fbAuthExcludingShared } = require('../fbAuth');
const { listen } = require('../http/testing/listen');
const { createMemoryDb } = require('../../apiKeys/testing/memoryDb');
const { loadVariant } = require('../../movements/domain/testing/projectPolicies');
const { emailKey } = require('../../settings/domain/emailKey');

const PERSONAL = loadVariant('lsze').serverConfig;
const SHARED = loadVariant('lspv').serverConfig;

const DEPARTURE = Object.freeze({
  createdBy: 'pilot@example.com',
  email: 'pilot@example.com',
  phone: '+41 79 000 00 00',
  dateTime: '2026-06-16T10:00:00.000Z',
  negativeTimestamp: -Date.parse('2026-06-16T10:00:00.000Z'),
  immatriculation: 'HBABC',
  location: 'LSZH',
  mtow: 1000,
  aircraftCategory: 'Flugzeug',
  duration: '01:30',
});

const SEED = Object.freeze({
  admins: { 'admin-uid': true, 'stale-uid': false },
  departures: { k1: DEPARTURE },
  arrivals: { a1: { ...DEPARTURE, duration: undefined } },
  aerodromes: { LSZH: { name: 'Zürich', country: 'CH' } },
  settings: {
    customsDeclarationApp: { aerodrome: 'LSZE', baseUrl: 'https://customs.example.com', accessToken: 'secret' },
    readAccess: { [emailKey('reader@example.com')]: true },
  },
});

// The payload buildCustomsPayload builds from DEPARTURE (Zurich local time).
const DEPARTURE_PAYLOAD = Object.freeze({
  aerodromeId: 'lsze',
  externalId: 'k1',
  data: {
    direction: 'departure',
    date: '16.06.2026',
    phone: '+41 79 000 00 00',
    email: 'pilot@example.com',
    registration: 'HBABC',
    mtow: 1000,
    aircraftType: 'airplane',
    departureTime: '12:00',
    arrivalCountry: 'CH',
    arrivalLocation: 'Zürich',
    arrivalTime: '13:30',
  },
});

const MISSING_INPUT = { error: 'movementType (departure|arrival) and movementKey are required' };
const NOT_FOUND = { error: 'Movement not found' };

describe('functions', () => {
  describe('api/customs/prepopulatedFormRoute', () => {
    let memory;
    let database;
    let post;
    let server;
    let config;

    beforeAll(async () => {
      const app = express();
      app.use(express.json());
      // Each request uses the current config, database and post.
      app.post(PATHS, fbAuthExcludingShared, (req, res, next) =>
        prepopulatedFormHandler({ config, db: () => database, post })(req, res, next));
      server = await listen(app);
    });

    afterAll(() => server.close());

    beforeEach(() => {
      jest.spyOn(console, 'info').mockImplementation(() => undefined);
      jest.spyOn(console, 'error').mockImplementation(() => undefined);
      config = PERSONAL;
      memory = createMemoryDb(SEED);
      database = { ref: jest.fn(path => memory.ref(path)) };
      post = jest.fn(async () => ({ id: 'form-1', url: 'https://customs.example.com/forms/form-1' }));
    });

    afterEach(() => {
      console.info.mockRestore();
      console.error.mockRestore();
    });

    // An address is verified unless said otherwise (pilots sign in with an
    // e-mail code, which proves it).
    const request = (body, { uid = 'pilot-uid', email = 'pilot@example.com', verified = true, path = PATHS[1] } = {}) =>
      server.request(path, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(uid ? { 'x-test-uid': uid } : {}),
          ...(email ? { 'x-test-email': email } : {}),
          ...(email && verified ? { 'x-test-email-verified': 'true' } : {}),
        },
        body: JSON.stringify(body),
      });

    const expectAnswer = async (response, status, body) => {
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual(body);
    };

    const refPaths = () => database.ref.mock.calls.map(([path]) => path);

    it('serves both paths', () => {
      expect(PATHS).toEqual(['/customs/prepopulated-forms', '/api/customs/prepopulated-forms']);
    });

    it('posts the form of the owner\'s movement, built from the stored movement', async () => {
      const response = await request({ movementType: 'departure', movementKey: 'k1' }, { path: PATHS[0] });

      await expectAnswer(response, 200, { id: 'form-1', url: 'https://customs.example.com/forms/form-1' });
      expect(post).toHaveBeenCalledTimes(1);
      expect(post.mock.calls[0][0]).toBe(database);
      expect(post.mock.calls[0][1]).toEqual(DEPARTURE_PAYLOAD);
      expect(console.info).toHaveBeenCalledTimes(1);
      const [line] = console.info.mock.calls[0];
      expect(line).toContain('pilot-uid');
      expect(line).toContain('departure/k1');
      expect(line).not.toContain('@');
      // The log line keeps uid, type and key only: nothing else logged.
      expect(console.info.mock.calls[0]).toHaveLength(1);
      const logged = JSON.stringify([console.info.mock.calls, console.error.mock.calls]);
      ['@', '+41', 'HBABC', 'secret'].forEach(text => expect([text, logged.includes(text)]).toEqual([text, false]));
    });

    it('logs neither the e-mail nor movement values when an admin posts another\'s form', async () => {
      await request({ movementType: 'departure', movementKey: 'k1' }, { uid: 'admin-uid', email: 'admin@example.com' });

      expect(console.info).toHaveBeenCalledTimes(1);
      const logged = JSON.stringify(console.info.mock.calls);
      ['@', '+41', 'HBABC'].forEach(text => expect([text, logged.includes(text)]).toEqual([text, false]));
    });

    it('posts the form of an arrival of the owner', async () => {
      const response = await request({ movementType: 'arrival', movementKey: 'a1' });

      expect(response.status).toBe(200);
      expect(post.mock.calls[0][1]).toMatchObject({ externalId: 'a1', data: { direction: 'arrival', registration: 'HBABC' } });
    });

    it('lets an admin post the form of another pilot\'s movement', async () => {
      const response = await request({ movementType: 'departure', movementKey: 'k1' }, { uid: 'admin-uid', email: 'admin@example.com' });

      expect(response.status).toBe(200);
      expect(post.mock.calls[0][1]).toEqual(DEPARTURE_PAYLOAD);
      expect(refPaths()).toContain('/admins/admin-uid');
    });

    it.each([
      ['another pilot', 'other-uid', 'other@example.com'],
      ['a login with read access', 'reader-uid', 'reader@example.com'],
      ['a stale admin', 'stale-uid', 'stale@example.com'],
      ['a user without e-mail', 'phone-uid', null],
      ['the owner\'s address in other letter case', 'pilot2-uid', 'Pilot@example.com'],
    ])('answers 404 to %s, without posting', async (label, uid, email) => {
      const response = await request({ movementType: 'departure', movementKey: 'k1' }, { uid, email });

      await expectAnswer(response, 404, NOT_FOUND);
      expect(post).not.toHaveBeenCalled();
      expect(console.info).not.toHaveBeenCalled();
      // Nothing but the caller and the movement read.
      expect(refPaths().filter(path => path.startsWith('/aerodromes') || path.startsWith('/settings'))).toEqual([]);
    });

    it('answers 404 to another account with the owner\'s address unverified, without posting', async () => {
      const response = await request({ movementType: 'departure', movementKey: 'k1' },
        { uid: 'unverified-pilot-uid', email: 'pilot@example.com', verified: false });

      await expectAnswer(response, 404, NOT_FOUND);
      expect(post).not.toHaveBeenCalled();
      expect(console.info).not.toHaveBeenCalled();
    });

    it('lets the owner with a verified address post the form', async () => {
      const response = await request({ movementType: 'departure', movementKey: 'k1' },
        { uid: 'pilot-uid', email: 'pilot@example.com', verified: true });

      expect(response.status).toBe(200);
      expect(post.mock.calls[0][1]).toEqual(DEPARTURE_PAYLOAD);
    });

    it('answers 404 when nothing is stored', async () => {
      await expectAnswer(await request({ movementType: 'departure', movementKey: 'none' }), 404, NOT_FOUND);
      await expectAnswer(await request({ movementType: 'arrival', movementKey: 'k1' }), 404, NOT_FOUND);
      expect(post).not.toHaveBeenCalled();
    });

    it.each(['a.b', 'a/b', '-x/../y', 'k'.repeat(129), 'a#b', 'a$b', 'a[0]'])(
      'answers 404 for the key %p without reading anything', async key => {
        await expectAnswer(await request({ movementType: 'departure', movementKey: key }), 404, NOT_FOUND);
        expect(database.ref).not.toHaveBeenCalled();
        expect(post).not.toHaveBeenCalled();
      });

    it.each([
      ['a wrong type', { movementType: 'departures', movementKey: 'k1' }],
      ['no type', { movementKey: 'k1' }],
      ['no key', { movementType: 'departure' }],
      ['an empty key', { movementType: 'departure', movementKey: '' }],
      ['a key that is no string', { movementType: 'departure', movementKey: 7 }],
      ['no body', undefined],
    ])('answers 400 for %s', async (label, body) => {
      await expectAnswer(await request(body), 400, MISSING_INPUT);
      expect(database.ref).not.toHaveBeenCalled();
    });

    it('lets anyone post the form of any movement where access is shared', async () => {
      config = SHARED;

      const response = await request({ movementType: 'departure', movementKey: 'k1' }, { uid: 'other-uid', email: 'other@example.com' });
      expect(response.status).toBe(200);
      expect(post.mock.calls[0][1]).toEqual(DEPARTURE_PAYLOAD);

      const withoutEmail = await request({ movementType: 'departure', movementKey: 'k1' }, { uid: 'static-uid', email: null });
      expect(withoutEmail.status).toBe(200);
    });

    it('lets a login with an unverified address post the form where access is shared', async () => {
      config = SHARED;

      const response = await request({ movementType: 'departure', movementKey: 'k1' },
        { uid: 'other-uid', email: 'other@example.com', verified: false });
      expect(response.status).toBe(200);
      expect(post.mock.calls[0][1]).toEqual(DEPARTURE_PAYLOAD);
    });

    it('answers 404 for none also where access is shared', async () => {
      config = SHARED;

      await expectAnswer(await request({ movementType: 'departure', movementKey: 'none' }, { uid: 'other-uid' }), 404, NOT_FOUND);
    });

    it('answers 503 when the customs app is not configured', async () => {
      post.mockResolvedValue(null);

      await expectAnswer(await request({ movementType: 'departure', movementKey: 'k1' }), 503,
        { error: 'Customs declaration app not configured' });
    });

    it('answers 500 when posting fails', async () => {
      post.mockRejectedValue(new Error('customs down'));

      await expectAnswer(await request({ movementType: 'departure', movementKey: 'k1' }), 500,
        { error: 'Failed to post prepopulated form to customs' });
      expect(console.error).toHaveBeenCalledWith('Failed to post prepopulated form to customs', expect.any(Error));
    });

    it('answers 500 when the movement cannot be read', async () => {
      database.ref.mockImplementation(path => {
        if (path.startsWith('/departures')) {
          throw new Error('database down');
        }
        return memory.ref(path);
      });

      await expectAnswer(await request({ movementType: 'departure', movementKey: 'k1' }), 500,
        { error: 'Failed to post prepopulated form to customs' });
      expect(post).not.toHaveBeenCalled();
    });

    it('answers 500 for a config without the policy fields, without reading the movement', async () => {
      config = { ...PERSONAL, loginForm: undefined };
      delete config.loginForm;

      await expectAnswer(await request({ movementType: 'departure', movementKey: 'k1' }), 500,
        { error: 'Failed to post prepopulated form to customs' });
      expect(database.ref).not.toHaveBeenCalled();
      expect(post).not.toHaveBeenCalled();
    });

    describe('registerPrepopulatedFormRoute', () => {
      it('needs the composition\'s legacyAuth', () => {
        expect(() => registerPrepopulatedFormRoute(express(), PERSONAL, { db: () => database, post }))
          .toThrow('registerPrepopulatedFormRoute needs legacyAuth');
      });

      it('registers the handler behind fbAuthExcludingShared on both paths', async () => {
        const app = express();
        app.use(express.json());
        registerPrepopulatedFormRoute(app, PERSONAL, { legacyAuth: { fbAuthExcludingShared }, db: () => database, post });
        const layers = app.router.stack.filter(layer => layer.route);

        expect(layers).toHaveLength(1);
        expect(layers[0].route.path).toEqual(PATHS);
        expect(layers[0].route.methods).toEqual({ post: true });
        expect(layers[0].route.stack[0].handle).toBe(fbAuthExcludingShared);
        expect(layers[0].route.stack).toHaveLength(2);

        const registered = await listen(app);
        try {
          const own = await registered.request(PATHS[1], {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-test-uid': 'pilot-uid', 'x-test-email': 'pilot@example.com', 'x-test-email-verified': 'true' },
            body: JSON.stringify({ movementType: 'departure', movementKey: 'k1' }),
          });
          expect(own.status).toBe(200);
          const foreign = await registered.request(PATHS[0], {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-test-uid': 'other-uid', 'x-test-email': 'other@example.com', 'x-test-email-verified': 'true' },
            body: JSON.stringify({ movementType: 'departure', movementKey: 'k1' }),
          });
          expect(foreign.status).toBe(404);
          expect(post).toHaveBeenCalledTimes(1);
        } finally {
          await registered.close();
        }
      });
    });
  });
});
