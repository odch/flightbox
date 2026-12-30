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
    saveAll: jest.fn(async updates => { Object.assign(values, updates); }),
  };
}

const NOW = Date.parse('2026-12-29T10:00:00Z');
const PAGE = 'https://lspl.flightbox.aero/#/privacy';
const RETENTION = { movementRetentionDays: 730, messageRetentionDays: 365, 'ppr/retentionDays': 60 };
const DETAILS = {
  operator: 'AeroClub Muster',
  address: 'Flugplatz 1',
  email: 'datenschutz@example.ch',
  customs: false,
  additions: null,
  textVersion: 1,
};
const POLICY = { ...DETAILS, publishedAt: '2026-12-29T10:00:00.000Z' };

describe('functions', () => {
  describe('settings/http/privacyPolicyRoutes', () => {
    const servers = [];
    let store;

    const serve = async (options = {}) => {
      const app = express();
      registerSettingsRoutes(app, {
        authMode: 'firebase',
        auth: fakeAuth,
        db: fakeDb,
        settingStore: store,
        appUrl: 'https://lspl.flightbox.aero',
        pprEnabled: true,
        now: () => NOW,
        ...options,
      });
      const server = await listen(app);
      servers.push(server);
      return async (method, path = '', { uid, body } = {}) => {
        const response = await server.request(`/api/settings/privacy-policy${path}`, {
          method,
          headers: {
            ...(uid ? { Authorization: `Bearer token-${uid}` } : {}),
            ...(body ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        const isJson = (response.headers.get('content-type') || '').includes('json');
        return { status: response.status, body: isJson ? await response.json() : null };
      };
    };

    beforeEach(() => {
      jest.clearAllMocks();
      store = fakeStore({ ...RETENTION });
    });

    afterEach(() => Promise.all(servers.splice(0).map(server => server.close())));

    it('publishes the page as the link of the aerodrome', async () => {
      const request = await serve();
      const response = await request('PUT', '', { uid: 'admin-uid', body: DETAILS });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ policy: POLICY, linked: true, url: PAGE });
      expect(store.saveAll).toHaveBeenCalledWith({ privacyPolicy: POLICY, privacyPolicyUrl: PAGE });
      expect(JSON.stringify(logger.info.mock.calls)).not.toContain(DETAILS.email);
    });

    it('shows the published page with the periods to visitors without a sign-in', async () => {
      store = fakeStore({ ...RETENTION, privacyPolicy: POLICY, privacyPolicyUrl: PAGE });
      const response = await (await serve())('GET');

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        policy: { ...POLICY, retention: { movements: 730, messages: 365, ppr: 60 } },
      });
    });

    it('shows visitors nothing while the aerodrome links its own policy, but keeps the entries', async () => {
      store = fakeStore({ privacyPolicy: POLICY, privacyPolicyUrl: 'https://www.example.ch/datenschutz' });
      const request = await serve();

      expect((await request('GET')).body).toEqual({ policy: null });
      expect((await request('GET', '/details', { uid: 'admin-uid' })).body)
        .toEqual({ policy: POLICY, linked: false, url: PAGE });
    });

    it('refuses to publish without the retention periods', async () => {
      store = fakeStore({ messageRetentionDays: 365 });
      const response = await (await serve())('PUT', '', { uid: 'admin-uid', body: DETAILS });

      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.body.error.details).toEqual({ reason: 'retention-required', missing: ['movements', 'ppr'] });
      expect(store.saveAll).not.toHaveBeenCalled();
    });

    it('refuses invalid entries by field', async () => {
      const response = await (await serve())('PUT', '', { uid: 'admin-uid', body: { ...DETAILS, email: 'x' } });

      expect(response.status).toBe(400);
      expect(response.body.error.details.validationErrors).toEqual([{ field: 'email', reason: 'invalid' }]);
      expect(store.saveAll).not.toHaveBeenCalled();
    });

    it.each([['GET', '/details'], ['PUT', '']])('is for admins only: %s %s', async (method, path) => {
      const request = await serve();
      const body = method === 'PUT' ? DETAILS : undefined;

      expect((await request(method, path, { body })).status).toBe(401);
      expect((await request(method, path, { uid: 'pilot-uid', body })).status).toBe(403);
      expect(store.saveAll).not.toHaveBeenCalled();
    });

    it('does not exist where the address of the app is unknown', async () => {
      expect((await (await serve({ appUrl: undefined }))('GET')).status).toBe(404);
    });
  });
});
