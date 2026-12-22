/** @jest-environment node */
'use strict';

jest.mock('firebase-functions/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const express = require('express');
const { getDatabase } = require('firebase-admin/database');
const { registerReferenceDataRoutes } = require('./referenceDataRoutes');
const { listen } = require('../../api/http/testing/listen');

const AIRCRAFTS = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [
  `HB${String(i).padStart(3, '0')}`,
  { type: 'DR40', category: 'Flugzeug', mtow: 1000, lastUpdated: 1765000000000 },
]));

const AERODROMES = {
  LSZT: { name: 'LOMMIS', country: 'CH', timezone: 'Europe/Zurich', lastUpdated: 1765000000000 },
  EDNY: { name: 'FRIEDRICHSHAFEN', country: 'DE', timezone: 'Europe/Berlin', lastUpdated: 1765000000000 },
};

function fakeAuth() {
  return {
    verifyIdToken: jest.fn(async token => ({ uid: token.slice('token-'.length) })),
  };
}

// The database: no admins, and the registers for the default store
function fakeDb(values = {}) {
  return {
    ref: jest.fn(path => ({ once: async () => ({ val: () => values[path] ?? null }) })),
  };
}

const memoryStore = (values = {}) => ({
  load: jest.fn(async register => values[register] ?? null),
});

describe('functions', () => {
  describe('referenceData/http/referenceDataRoutes', () => {
    let server;
    let store;

    beforeAll(async () => {
      const app = express();
      registerReferenceDataRoutes(app, {
        authMode: 'firebase',
        auth: fakeAuth,
        db: () => fakeDb(),
        store: { load: register => store.load(register) },
      });
      server = await listen(app);
    });

    afterAll(() => server.close());

    beforeEach(() => {
      jest.clearAllMocks();
      store = memoryStore({ aircrafts: AIRCRAFTS, aerodromes: AERODROMES });
    });

    const request = (path, { uid = 'pilot-uid' } = {}) =>
      server.request(`/api/${path}`, {
        headers: uid ? { Authorization: `Bearer token-${uid}` } : {},
      });

    const json = async response => {
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('private, max-age=3600');
      return response.json();
    };

    it('answers the aircraft register, compressed', async () => {
      const response = await request('aircraft-register');
      const { aircraft } = await json(response);

      expect(response.headers.get('content-encoding')).toBe('gzip');
      expect(aircraft).toHaveLength(50);
      expect(aircraft[0]).toEqual({ registration: 'HB000', type: 'DR40', category: 'Flugzeug', mtow: 1000 });
      expect(store.load).toHaveBeenCalledWith('aircrafts');
    });

    it('answers the aerodromes', async () => {
      expect(await json(await request('aerodromes'))).toEqual({
        aerodromes: [
          { icao: 'EDNY', name: 'FRIEDRICHSHAFEN', country: 'DE', timezone: 'Europe/Berlin' },
          { icao: 'LSZT', name: 'LOMMIS', country: 'CH', timezone: 'Europe/Zurich' },
        ],
      });
    });

    it('answers one aerodrome, also asked for in small letters', async () => {
      expect(await json(await request('aerodromes/lszt'))).toEqual({
        aerodrome: { icao: 'LSZT', name: 'LOMMIS', country: 'CH', timezone: 'Europe/Zurich' },
      });
    });

    it('answers 404 for an unknown aerodrome and 400 for an invalid code', async () => {
      const missing = await request('aerodromes/LSZR');
      expect(missing.status).toBe(404);
      expect((await missing.json()).error).toEqual({
        code: 'not-found',
        message: 'No aerodrome with that code',
        details: { reason: 'aerodrome-not-found' },
      });

      const invalid = await request(`aerodromes/${encodeURIComponent('LS.ZR')}`);
      expect(invalid.status).toBe(400);
      expect((await invalid.json()).error.details.validationErrors).toEqual([{ field: 'icao', reason: 'invalid' }]);
    });

    it('serves guest and kiosk sessions, and nobody without a sign-in', async () => {
      for (const uid of ['guest', 'kiosk']) {
        expect((await request('aerodromes', { uid })).status).toBe(200);
      }
      for (const path of ['aircraft-register', 'aerodromes', 'aerodromes/LSZT']) {
        expect((await request(path, { uid: null })).status).toBe(401);
      }
      expect(store.load).toHaveBeenCalledTimes(2);
    });

    it('answers 500 without details when the database fails', async () => {
      store = { load: jest.fn().mockRejectedValue(new Error('database offline')) };

      const response = await request('aerodromes');

      expect(response.status).toBe(500);
      expect(JSON.stringify(await response.json())).not.toContain('offline');
    });

    it('reads the registers from the database by default, once in a while', async () => {
      const db = fakeDb({ '/aircrafts': AIRCRAFTS, '/aerodromes': AERODROMES });
      getDatabase.mockReturnValue(db);
      const app = express();
      registerReferenceDataRoutes(app, { auth: fakeAuth, authMode: 'firebase' });
      const defaults = await listen(app);
      try {
        const get = path => defaults.request(`/api/${path}`, { headers: { Authorization: 'Bearer token-pilot-uid' } });

        expect((await (await get('aerodromes/LSZT')).json()).aerodrome.name).toBe('LOMMIS');
        expect((await (await get('aerodromes')).json()).aerodromes).toHaveLength(2);
        expect((await (await get('aircraft-register')).json()).aircraft).toHaveLength(50);

        const reads = db.ref.mock.calls.map(([path]) => path).filter(path => !path.startsWith('/admins/'));
        expect(reads).toEqual(['/aerodromes', '/aircrafts']);
      } finally {
        await defaults.close();
      }
    });
  });
});
