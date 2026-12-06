/** @jest-environment node */
'use strict';

jest.mock('firebase-functions/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const express = require('express');
const logger = require('firebase-functions/logger');
const { registerSettingsRoutes } = require('./settingsRoutes');
const { listen } = require('../../api/http/testing/listen');

const PATH = '/api/settings/help-text';
const TEXT = 'Fragen zur App? Tel. 079 123 45 67\nsupport@example.com';

// Tokens are "token-<uid>". Shared sessions sign in as guest and kiosk.
const ADMINS = { 'admin-uid': true };

function fakeAuth() {
  return {
    verifyIdToken: jest.fn(async token => {
      if (!token.startsWith('token-')) {
        const error = new Error('bad token');
        error.code = 'auth/argument-error';
        throw error;
      }
      return { uid: token.slice('token-'.length) };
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

function fakeStore(stored = null) {
  return {
    loadHelpText: jest.fn(async () => stored),
    saveHelpText: jest.fn(async () => undefined),
  };
}

describe('functions', () => {
  describe('settings/http/settingsRoutes', () => {
    let server;
    let store;

    beforeAll(async () => {
      const app = express();
      // Each request uses the current store.
      registerSettingsRoutes(app, {
        auth: fakeAuth,
        db: fakeDb,
        helpTextStore: new Proxy({}, { get: (_, method) => store[method] }),
      });
      server = await listen(app);
    });

    afterAll(() => server.close());

    beforeEach(() => {
      jest.clearAllMocks();
      store = fakeStore();
    });

    const get = (path = PATH, { uid = 'pilot-uid' } = {}) =>
      server.request(path, { headers: uid ? { Authorization: `Bearer token-${uid}` } : {} });

    const put = (body, { uid = 'admin-uid', raw, contentType = 'application/json', path = PATH } = {}) =>
      server.request(path, {
        method: 'PUT',
        headers: {
          'Content-Type': contentType,
          ...(uid ? { Authorization: `Bearer token-${uid}` } : {}),
        },
        body: raw !== undefined ? raw : JSON.stringify(body),
      });

    const expectError = async (response, status, error) => {
      expect(response.status).toBe(status);
      expect(response.headers.get('x-request-id')).toBeTruthy();
      expect(await response.json()).toEqual({ error });
    };

    const validationFailed = reason => ({
      code: 'invalid-argument',
      message: 'Validation failed',
      details: { reason: 'validation-failed', validationErrors: [{ field: 'text', reason }] },
    });

    describe('GET', () => {
      it('answers the text to signed-in users, not to be cached', async () => {
        store = fakeStore(TEXT);

        const response = await get();

        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(response.headers.get('x-request-id')).toBeTruthy();
        expect(await response.json()).toEqual({ text: TEXT });
      });

      it('answers null without a text', async () => {
        expect(await (await get()).json()).toEqual({ text: null });
      });

      it('answers the text as the app shows it', async () => {
        store = fakeStore(`  ${TEXT}\n`);

        expect(await (await get()).json()).toEqual({ text: TEXT });
      });

      it('answers guest and kiosk sessions and admins too', async () => {
        store = fakeStore(TEXT);

        for (const uid of ['guest', 'kiosk', 'admin-uid']) {
          const response = await get(PATH, { uid });
          expect(response.status).toBe(200);
          expect(await response.json()).toEqual({ text: TEXT });
        }
      });

      it('is served without /api as well', async () => {
        store = fakeStore(TEXT);

        expect(await (await get('/settings/help-text')).json()).toEqual({ text: TEXT });
      });

      it('answers 401 without a valid token', async () => {
        const response = await get(PATH, { uid: null });

        expect(response.headers.get('www-authenticate')).toBe('Bearer');
        await expectError(response, 401, { code: 'unauthenticated', message: 'Authentication required' });

        const forged = await server.request(PATH, { headers: { Authorization: 'Bearer forged' } });
        await expectError(forged, 401, { code: 'unauthenticated', message: 'Invalid or expired ID token' });
        expect(store.loadHelpText).not.toHaveBeenCalled();
      });

      it('answers 500 and logs when the database fails', async () => {
        store.loadHelpText.mockRejectedValue(new Error('database down'));

        await expectError(await get(), 500, { code: 'internal', message: 'Internal error' });
        expect(logger.error).toHaveBeenCalledWith('API request failed', expect.objectContaining({
          error: expect.stringContaining('database down'),
        }));
      });
    });

    describe('PUT', () => {
      it('lets admins save the text, trimmed, and answers it', async () => {
        const response = await put({ text: `  ${TEXT}\r\n` });

        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(await response.json()).toEqual({ text: TEXT });
        expect(store.saveHelpText).toHaveBeenCalledWith(TEXT);
        expect(logger.info).toHaveBeenCalledWith('Help text saved', expect.objectContaining({ uid: 'admin-uid' }));
      });

      it('removes the text for null or an empty text', async () => {
        for (const text of [null, '', '  \n ']) {
          store = fakeStore(TEXT);

          const response = await put({ text });

          expect(response.status).toBe(200);
          expect(await response.json()).toEqual({ text: null });
          expect(store.saveHelpText).toHaveBeenCalledWith(null);
        }
        expect(logger.info).toHaveBeenCalledWith('Help text removed', expect.objectContaining({ uid: 'admin-uid' }));
      });

      it('is served without /api as well', async () => {
        const response = await put({ text: TEXT }, { path: '/settings/help-text' });

        expect(response.status).toBe(200);
        expect(store.saveHelpText).toHaveBeenCalledWith(TEXT);
      });

      it('answers 403 to everybody but admins', async () => {
        for (const uid of ['pilot-uid', 'guest', 'kiosk']) {
          await expectError(await put({ text: TEXT }, { uid }), 403, {
            code: 'permission-denied', message: 'Admins only', details: { reason: 'admin-required' },
          });
        }
        expect(store.saveHelpText).not.toHaveBeenCalled();
      });

      it('answers 401 without a token', async () => {
        await expectError(await put({ text: TEXT }, { uid: null }), 401, {
          code: 'unauthenticated', message: 'Authentication required',
        });
        expect(store.saveHelpText).not.toHaveBeenCalled();
      });

      it('answers 400 for a missing, wrong or too long text', async () => {
        const cases = [
          [{}, 'required'],
          [{ text: 42 }, 'not-a-string'],
          [{ text: 'x'.repeat(2001) }, 'too-long'],
        ];
        for (const [body, reason] of cases) {
          await expectError(await put(body), 400, validationFailed(reason));
        }
        expect(store.saveHelpText).not.toHaveBeenCalled();
      });

      it('answers 400 for a body that is no JSON object', async () => {
        const invalidBody = {
          code: 'invalid-argument', message: 'The body must be a JSON object', details: { reason: 'invalid-body' },
        };
        await expectError(await put(['Hallo']), 400, invalidBody);
        await expectError(await put(undefined, { raw: 'text=Hallo', contentType: 'text/plain' }), 400, invalidBody);
        expect(store.saveHelpText).not.toHaveBeenCalled();
      });

      it('answers 400 for a body larger than a text can be', async () => {
        await expectError(await put({ text: 'x'.repeat(20 * 1024) }), 400, {
          code: 'invalid-argument', message: 'Malformed request body', details: { reason: 'body-too-large' },
        });
        expect(store.saveHelpText).not.toHaveBeenCalled();
      });

      it('answers 500 and logs when the database fails', async () => {
        store.saveHelpText.mockRejectedValue(new Error('database down'));

        await expectError(await put({ text: TEXT }), 500, { code: 'internal', message: 'Internal error' });
        expect(logger.error).toHaveBeenCalled();
      });
    });
  });
});
