/** @jest-environment node */
'use strict';

jest.mock('firebase-functions/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const express = require('express');
const logger = require('firebase-functions/logger');
const { registerMessageRoutes } = require('./messageRoutes');
const { listen } = require('../../api/http/testing/listen');

const NOW = 1765000000000;

function fakeAuth() {
  return {
    verifyIdToken: jest.fn(async token => ({ uid: token.slice('token-'.length), email: 'someone@example.com' })),
  };
}

// The database: admin-uid is an admin
function fakeDb() {
  return {
    ref: jest.fn(path => ({ once: async () => ({ val: () => (path === '/admins/admin-uid' ? true : null) }) })),
  };
}

function memoryStore() {
  const messages = {};
  let next = 0;
  return {
    messages,
    loadAll: jest.fn(async () => (Object.keys(messages).length > 0 ? { ...messages } : null)),
    add: jest.fn(async record => {
      next += 1;
      const key = `-K${next}`;
      messages[key] = record;
      return key;
    }),
    remove: jest.fn(async key => {
      delete messages[key];
    }),
  };
}

const VALID = { name: 'Max Muster', email: 'max@example.com', phone: '079 123 45 67', message: 'Hallo' };

describe('functions', () => {
  describe('messages/http/messageRoutes', () => {
    let server;
    let store;

    beforeAll(async () => {
      const app = express();
      registerMessageRoutes(app, {
        authMode: 'firebase',
        auth: fakeAuth,
        db: fakeDb,
        store: {
          loadAll: () => store.loadAll(),
          add: record => store.add(record),
          remove: key => store.remove(key),
        },
        now: () => NOW,
      });
      server = await listen(app);
    });

    afterAll(() => server.close());

    beforeEach(() => {
      jest.clearAllMocks();
      store = memoryStore();
    });

    const request = (method, path, { uid = 'pilot-uid', body, contentType = 'application/json' } = {}) => {
      const headers = uid ? { Authorization: `Bearer token-${uid}` } : {};
      if (body !== undefined) {
        headers['Content-Type'] = contentType;
      }
      return server.request(`/api/${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
      });
    };

    it('stores a message of a signed-in user and answers its key', async () => {
      const response = await request('POST', 'messages', { body: { ...VALID, name: ' Max Muster ', admin: true } });

      expect(response.status).toBe(201);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toEqual({ key: '-K1' });
      expect(store.messages).toEqual({
        '-K1': { ...VALID, timestamp: NOW, negativeTimestamp: -NOW },
      });
      expect(logger.info).toHaveBeenCalledWith('Message sent', {
        requestId: expect.any(String),
        uid: 'pilot-uid',
        key: '-K1',
      });
    });

    it('takes messages of guest and kiosk sessions, and none without a sign-in', async () => {
      for (const uid of ['guest', 'kiosk']) {
        expect((await request('POST', 'messages', { uid, body: VALID })).status).toBe(201);
      }
      expect((await request('POST', 'messages', { uid: null, body: VALID })).status).toBe(401);
      expect(Object.keys(store.messages)).toHaveLength(2);
    });

    it('refuses an invalid message', async () => {
      const response = await request('POST', 'messages', { body: { ...VALID, email: 'max' } });

      expect(response.status).toBe(400);
      expect((await response.json()).error.details).toEqual({
        reason: 'validation-failed',
        validationErrors: [{ field: 'email', reason: 'invalid' }],
      });
      expect(store.add).not.toHaveBeenCalled();
    });

    it('refuses a body that is no JSON object', async () => {
      const list = await request('POST', 'messages', { body: [VALID] });
      expect(list.status).toBe(400);
      expect((await list.json()).error.details.reason).toBe('invalid-body');

      const text = await request('POST', 'messages', { body: 'name=Max', contentType: 'text/plain' });
      expect(text.status).toBe(400);
      expect((await text.json()).error.details.reason).toBe('invalid-body');

      expect((await request('POST', 'messages', { body: 'null' })).status).toBe(400);
      expect(store.add).not.toHaveBeenCalled();
    });

    it('refuses a body above the limit', async () => {
      const response = await request('POST', 'messages', { body: { ...VALID, padding: 'x'.repeat(70 * 1024) } });

      expect(response.status).toBe(400);
      expect((await response.json()).error.details.reason).toBe('body-too-large');
    });

    it('lists the messages for admins, newest first', async () => {
      await request('POST', 'messages', { body: VALID });
      await request('POST', 'messages', { body: { name: 'Erika', email: 'erika@example.com', message: 'Hoi' } });

      const response = await request('GET', 'messages', { uid: 'admin-uid' });

      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toEqual({
        messages: [
          { key: '-K2', name: 'Erika', email: 'erika@example.com', message: 'Hoi', timestamp: NOW },
          { key: '-K1', ...VALID, timestamp: NOW },
        ],
      });
    });

    it('answers no messages as an empty list', async () => {
      expect(await (await request('GET', 'messages', { uid: 'admin-uid' })).json()).toEqual({ messages: [] });
    });

    it('lets admins remove a message', async () => {
      await request('POST', 'messages', { body: VALID });

      const response = await request('DELETE', 'messages/-K1', { uid: 'admin-uid' });

      expect(response.status).toBe(204);
      expect(store.messages).toEqual({});
      expect(logger.info).toHaveBeenCalledWith('Message removed', {
        requestId: expect.any(String),
        uid: 'admin-uid',
        key: '-K1',
      });
    });

    it('refuses an invalid key', async () => {
      const response = await request('DELETE', `messages/${encodeURIComponent('a.b')}`, { uid: 'admin-uid' });

      expect(response.status).toBe(400);
      expect((await response.json()).error.details.validationErrors).toEqual([{ field: 'key', reason: 'invalid' }]);
      expect(store.remove).not.toHaveBeenCalled();
    });

    it('lets nobody but admins read or remove messages', async () => {
      for (const uid of ['pilot-uid', 'guest', 'kiosk']) {
        const list = await request('GET', 'messages', { uid });
        expect(list.status).toBe(403);
        expect((await list.json()).error.details.reason).toBe('admin-required');
        expect((await request('DELETE', 'messages/-K1', { uid })).status).toBe(403);
      }
      expect((await request('GET', 'messages', { uid: null })).status).toBe(401);
      expect((await request('DELETE', 'messages/-K1', { uid: null })).status).toBe(401);
      expect(store.loadAll).not.toHaveBeenCalled();
      expect(store.remove).not.toHaveBeenCalled();
    });

    it('answers a failure of the store as an internal error', async () => {
      store.add.mockRejectedValueOnce(new Error('database down'));

      const response = await request('POST', 'messages', { body: VALID });

      expect(response.status).toBe(500);
      expect((await response.json()).error).toEqual({ code: 'internal', message: 'Internal error' });
    });
  });
});
