/** @jest-environment node */
'use strict';

jest.mock('firebase-functions/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const express = require('express');
const logger = require('firebase-functions/logger');
const { registerAerodromeStatusRoutes } = require('./aerodromeStatusRoutes');
const { listen } = require('../../api/http/testing/listen');

const NOW = 1765000000000;

function fakeAuth() {
  return {
    verifyIdToken: jest.fn(async token => {
      const uid = token.slice('token-'.length);
      return { uid, email: `${uid}@example.com` };
    }),
  };
}

// The database: admin-uid is an admin
function fakeDb() {
  return {
    ref: jest.fn(path => ({ once: async () => ({ val: () => (path === '/admins/admin-uid' ? true : null) }) })),
  };
}

function memoryStore(initial = {}) {
  const changes = { ...initial };
  let next = 0;
  return {
    changes,
    latest: jest.fn(async count => {
      const keys = Object.keys(changes).sort((a, b) => changes[a].timestamp - changes[b].timestamp).slice(-count);
      return keys.length > 0 ? Object.fromEntries(keys.map(key => [key, changes[key]])) : null;
    }),
    add: jest.fn(async record => {
      next += 1;
      const key = `-K${next}`;
      changes[key] = record;
      return key;
    }),
  };
}

describe('functions', () => {
  describe('aerodromeStatus/http/aerodromeStatusRoutes', () => {
    let server;
    let store;
    let authors;

    beforeAll(async () => {
      const app = express();
      registerAerodromeStatusRoutes(app, {
        authMode: 'firebase',
        auth: fakeAuth,
        db: fakeDb,
        store: { latest: count => store.latest(count), add: record => store.add(record) },
        authors: { nameOf: uid => authors.nameOf(uid) },
        now: () => NOW,
      });
      server = await listen(app);
    });

    afterAll(() => server.close());

    beforeEach(() => {
      jest.clearAllMocks();
      store = memoryStore();
      authors = { nameOf: jest.fn(async () => ({ firstname: 'Erika', lastname: 'Muster' })) };
    });

    const request = (method, { uid = 'admin-uid', body } = {}) => {
      const headers = uid ? { Authorization: `Bearer token-${uid}` } : {};
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
      }
      return server.request('/api/aerodrome/status/history', {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    };

    it('stores a change of an admin with its author and answers it', async () => {
      const response = await request('POST', { body: { status: 'closed', details: 'Schnee', uid: 'other' } });

      const entry = {
        status: 'closed',
        details: 'Schnee',
        timestamp: NOW,
        by: 'admin-uid',
        uid: 'admin-uid',
        firstname: 'Erika',
        lastname: 'Muster',
        email: 'admin-uid@example.com',
      };
      expect(response.status).toBe(201);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toEqual({ entry: { key: '-K1', ...entry } });
      expect(store.changes).toEqual({ '-K1': entry });
      expect(authors.nameOf).toHaveBeenCalledWith('admin-uid');
      expect(logger.info).toHaveBeenCalledWith('Aerodrome status changed', {
        requestId: expect.any(String),
        uid: 'admin-uid',
        key: '-K1',
        status: 'closed',
      });
    });

    it('lists the last ten changes, newest first', async () => {
      for (let i = 1; i <= 12; i += 1) {
        store.changes[`-A${String(i).padStart(2, '0')}`] = { status: 'open', details: `${i}`, timestamp: i, by: 'u' };
      }

      const response = await request('GET');

      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const { history } = await response.json();
      expect(history.map(entry => entry.details)).toEqual(['12', '11', '10', '9', '8', '7', '6', '5', '4', '3']);
      expect(history[0]).toEqual({ key: '-A12', status: 'open', details: '12', timestamp: 12, by: 'u' });
      expect(store.latest).toHaveBeenCalledWith(10);
    });

    it('answers no changes as an empty history', async () => {
      expect(await (await request('GET')).json()).toEqual({ history: [] });
    });

    it('refuses an invalid change', async () => {
      const response = await request('POST', { body: { status: 'shut', details: '' } });

      expect(response.status).toBe(400);
      expect((await response.json()).error.details.validationErrors).toEqual([{ field: 'status', reason: 'invalid' }]);
      expect(store.add).not.toHaveBeenCalled();
    });

    it('refuses a body that is no JSON object', async () => {
      const response = await request('POST', { body: ['closed'] });

      expect(response.status).toBe(400);
      expect((await response.json()).error.details.reason).toBe('invalid-body');
      expect(store.add).not.toHaveBeenCalled();
    });

    it('lets nobody but admins read or change the status', async () => {
      for (const uid of ['pilot-uid', 'guest', 'kiosk']) {
        const read = await request('GET', { uid });
        expect(read.status).toBe(403);
        expect((await read.json()).error.details.reason).toBe('admin-required');
        expect((await request('POST', { uid, body: { status: 'closed' } })).status).toBe(403);
      }
      expect((await request('GET', { uid: null })).status).toBe(401);
      expect((await request('POST', { uid: null, body: { status: 'closed' } })).status).toBe(401);
      expect(store.latest).not.toHaveBeenCalled();
      expect(store.add).not.toHaveBeenCalled();
    });

    it('answers a failure of the store as an internal error', async () => {
      store.latest.mockRejectedValueOnce(new Error('database down'));

      const response = await request('GET');

      expect(response.status).toBe(500);
      expect((await response.json()).error).toEqual({ code: 'internal', message: 'Internal error' });
    });
  });
});
