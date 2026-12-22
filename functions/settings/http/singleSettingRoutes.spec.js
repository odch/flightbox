/** @jest-environment node */
'use strict';

jest.mock('firebase-functions/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const express = require('express');
const logger = require('firebase-functions/logger');
const { registerSettingsRoutes } = require('./settingsRoutes');
const { listen } = require('../../api/http/testing/listen');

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

function fakeStore(values = {}) {
  return {
    values,
    load: jest.fn(async node => values[node] ?? null),
    save: jest.fn(async (node, value) => { values[node] = value; }),
    change: jest.fn(async (node, change) => {
      values[node] = change(values[node] ?? null);
      return values[node];
    }),
  };
}

describe('functions', () => {
  describe('settings/http/singleSettingRoutes', () => {
    let server;
    let store;

    beforeAll(async () => {
      const app = express();
      registerSettingsRoutes(app, {
        authMode: 'firebase',
        auth: fakeAuth,
        db: fakeDb,
        // Each request uses the current store.
        settingStore: new Proxy({}, { get: (_, method) => store[method] }),
      });
      server = await listen(app);
    });

    afterAll(() => server.close());

    beforeEach(() => {
      jest.clearAllMocks();
      store = fakeStore();
    });

    const get = (name, { uid = 'pilot-uid', prefix = '/api' } = {}) =>
      server.request(`${prefix}/settings/${name}`, {
        headers: uid ? { Authorization: `Bearer token-${uid}` } : {},
      });

    const put = (name, body, { uid = 'admin-uid', raw } = {}) =>
      server.request(`/api/settings/${name}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...(uid ? { Authorization: `Bearer token-${uid}` } : {}),
        },
        body: raw !== undefined ? raw : JSON.stringify(body),
      });

    const expectError = async (response, status, error) => {
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({ error });
    };

    const ADMINS_ONLY = { code: 'permission-denied', message: 'Admins only', details: { reason: 'admin-required' } };

    describe('GET', () => {
      it('answers a public value without a sign-in, not to be cached', async () => {
        store = fakeStore({ privacyPolicyUrl: 'https://example.ch/datenschutz', aerodromeStatusBannerEnabled: true });

        const url = await get('privacy-policy-url', { uid: null });
        expect(url.status).toBe(200);
        expect(url.headers.get('cache-control')).toBe('no-store');
        expect(await url.json()).toEqual({ value: 'https://example.ch/datenschutz' });

        expect(await (await get('aerodrome-status-banner', { uid: null })).json()).toEqual({ value: true });
      });

      it('answers the lock date to every signed-in session, also without /api', async () => {
        store = fakeStore({ lockDate: 1767225600000 });

        for (const uid of ['pilot-uid', 'guest', 'kiosk', 'admin-uid']) {
          const response = await get('lock-date', { uid, prefix: '' });
          expect(response.status).toBe(200);
          expect(await response.json()).toEqual({ value: 1767225600000 });
        }
      });

      it('answers 401 for the lock date without a sign-in', async () => {
        await expectError(await get('lock-date', { uid: null }), 401, {
          code: 'unauthenticated', message: 'Authentication required',
        });
        expect(store.load).not.toHaveBeenCalled();
      });

      it.each([['movement-retention-days', 'movementRetentionDays', 365],
        ['message-retention-days', 'messageRetentionDays', 30],
        ['customs-sync-status', 'customsSyncStatus', { selfDeclarationEmails: { ok: true } }],
        ['guest-access-token', 'guestAccessToken', 'guest-secret'],
        ['kiosk-access-token', 'kioskAccessToken', 'kiosk-secret']])('answers %s to admins only', async (name, node, value) => {
        store = fakeStore({ [node]: value });

        expect(await (await get(name, { uid: 'admin-uid' })).json()).toEqual({ value });
        for (const uid of ['pilot-uid', 'guest', 'kiosk']) {
          await expectError(await get(name, { uid }), 403, ADMINS_ONLY);
        }
      });

      it('answers null for an unset value or one of another shape', async () => {
        store = fakeStore({ movementRetentionDays: 'forever' });

        expect(await (await get('movement-retention-days', { uid: 'admin-uid' })).json()).toEqual({ value: null });
        expect(await (await get('lock-date')).json()).toEqual({ value: null });
      });

      it('has no route for other settings nodes', async () => {
        expect((await get('lockDate')).status).toBe(404);
        expect((await get('admins', { uid: 'admin-uid' })).status).toBe(404);
      });
    });

    describe('PUT', () => {
      it('lets admins save a value and answers it', async () => {
        const response = await put('lock-date', { value: 1767225600000 });

        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(await response.json()).toEqual({ value: 1767225600000 });
        expect(store.save).toHaveBeenCalledWith('lockDate', 1767225600000);
        expect(logger.info).toHaveBeenCalledWith('Setting saved', expect.objectContaining({
          uid: 'admin-uid', setting: 'lock-date',
        }));
      });

      it('saves each writable setting at its node', async () => {
        await put('privacy-policy-url', { value: ' https://example.ch ' });
        await put('aerodrome-status-banner', { value: false });
        await put('movement-retention-days', { value: 365 });
        await put('message-retention-days', { value: null });

        expect(store.save.mock.calls).toEqual([
          ['privacyPolicyUrl', 'https://example.ch'],
          ['aerodromeStatusBannerEnabled', false],
          ['movementRetentionDays', 365],
          ['messageRetentionDays', null],
        ]);
      });

      it('removes a value with null', async () => {
        store = fakeStore({ lockDate: 1767225600000 });

        expect(await (await put('lock-date', { value: null })).json()).toEqual({ value: null });
        expect(store.values.lockDate).toBeNull();
      });

      it('answers 400 for an invalid value and saves nothing', async () => {
        await expectError(await put('movement-retention-days', { value: 0 }), 400, {
          code: 'invalid-argument',
          message: 'Validation failed',
          details: { reason: 'validation-failed', validationErrors: [{ field: 'value', reason: 'invalid' }] },
        });
        await expectError(await put('lock-date', {}), 400, {
          code: 'invalid-argument',
          message: 'Validation failed',
          details: { reason: 'validation-failed', validationErrors: [{ field: 'value', reason: 'required' }] },
        });
        expect((await put('lock-date', null, { raw: '[1]' })).status).toBe(400);
        expect(store.save).not.toHaveBeenCalled();
      });

      it('answers 403 to everybody but admins, 401 without a sign-in', async () => {
        for (const uid of ['pilot-uid', 'guest', 'kiosk']) {
          await expectError(await put('lock-date', { value: null }, { uid }), 403, ADMINS_ONLY);
          await expectError(await put('privacy-policy-url', { value: null }, { uid }), 403, ADMINS_ONLY);
        }
        expect((await put('aerodrome-status-banner', { value: true }, { uid: null })).status).toBe(401);
        expect(store.save).not.toHaveBeenCalled();
      });

      it('has no PUT for the settings the functions write', async () => {
        for (const name of ['customs-sync-status', 'guest-access-token', 'kiosk-access-token']) {
          expect((await put(name, { value: 'x' })).status).toBe(404);
        }
        expect(store.save).not.toHaveBeenCalled();
      });
    });
  });
});
