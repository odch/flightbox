/** @jest-environment node */
'use strict';

jest.mock('firebase-functions/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const express = require('express');
const logger = require('firebase-functions/logger');
const { registerSettingsRoutes } = require('./settingsRoutes');
const { emailKey } = require('../domain/emailKey');
const { listen } = require('../../api/http/testing/listen');

const PATH = '/api/settings/read-access';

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

// The stored list ({key: true}), as the store of the database keeps it
function fakeStore(emails = []) {
  const stored = {};
  emails.forEach(email => {
    stored[emailKey(email)] = true;
  });
  return {
    stored,
    loadReadAccess: jest.fn(async () => (Object.keys(stored).length > 0 ? { ...stored } : null)),
    grantReadAccess: jest.fn(async email => {
      stored[emailKey(email)] = true;
    }),
    revokeReadAccess: jest.fn(async email => {
      delete stored[emailKey(email)];
    }),
  };
}

describe('functions', () => {
  describe('settings/http/readAccessRoutes', () => {
    let server;
    let store;

    beforeAll(async () => {
      const app = express();
      // Each request uses the current store.
      registerSettingsRoutes(app, {
        authMode: 'firebase',
        auth: fakeAuth,
        db: fakeDb,
        readAccessStore: new Proxy({}, { get: (_, method) => store[method] }),
      });
      server = await listen(app);
    });

    afterAll(() => server.close());

    beforeEach(() => {
      jest.clearAllMocks();
      store = fakeStore(['safety.officer@lszt.ch']);
    });

    const request = (method, email, { uid = 'admin-uid', path = PATH } = {}) =>
      server.request(email === undefined ? path : `${path}/${encodeURIComponent(email)}`, {
        method,
        headers: uid ? { Authorization: `Bearer token-${uid}` } : {},
      });

    const expectEmails = async (response, emails) => {
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('x-request-id')).toBeTruthy();
      expect(await response.json()).toEqual({ emails });
    };

    const expectError = async (response, status, error) => {
      expect(response.status).toBe(status);
      expect(response.headers.get('x-request-id')).toBeTruthy();
      expect(await response.json()).toEqual({ error });
    };

    describe('GET', () => {
      it('answers the addresses with read access to admins, sorted', async () => {
        store = fakeStore(['safety.officer@lszt.ch', 'flugleiter@lspl.ch']);

        await expectEmails(await request('GET'), ['flugleiter@lspl.ch', 'safety.officer@lszt.ch']);
      });

      it('answers an empty list without entries', async () => {
        store = fakeStore();

        await expectEmails(await request('GET'), []);
      });

      it('is served without /api as well', async () => {
        await expectEmails(await request('GET', undefined, { path: '/settings/read-access' }), ['safety.officer@lszt.ch']);
      });
    });

    describe('PUT', () => {
      it('grants read access to the address, normalized, and answers the list', async () => {
        await expectEmails(await request('PUT', ' Flugleiter@LSPL.ch '), ['flugleiter@lspl.ch', 'safety.officer@lszt.ch']);

        expect(store.grantReadAccess).toHaveBeenCalledWith('flugleiter@lspl.ch');
        expect(logger.info).toHaveBeenCalledWith('Read access granted', expect.objectContaining({ uid: 'admin-uid' }));
        // The logs keep no personal data
        expect(JSON.stringify(logger.info.mock.calls)).not.toContain('flugleiter');
      });

      it('takes addresses with characters that need encoding in the path', async () => {
        await expectEmails(await request('PUT', 'a/b+c@x.ch'), ['a/b+c@x.ch', 'safety.officer@lszt.ch']);
      });

      it('may be repeated', async () => {
        await expectEmails(await request('PUT', 'safety.officer@lszt.ch'), ['safety.officer@lszt.ch']);

        expect(store.grantReadAccess).not.toHaveBeenCalled();
      });

      it('is served without /api as well', async () => {
        const response = await request('PUT', 'flugleiter@lspl.ch', { path: '/settings/read-access' });

        await expectEmails(response, ['flugleiter@lspl.ch', 'safety.officer@lszt.ch']);
      });

      it('answers 400 for an invalid address', async () => {
        for (const email of ['flugleiter', 'a b@x.ch', 'a@x.ch,b@x.ch']) {
          await expectError(await request('PUT', email), 400, {
            code: 'invalid-argument',
            message: 'Validation failed',
            details: { reason: 'validation-failed', validationErrors: [{ field: 'email', reason: 'invalid' }] },
          });
        }
        expect(store.grantReadAccess).not.toHaveBeenCalled();
      });

      it('answers 409 when the list is full, but takes addresses on it again', async () => {
        store = fakeStore(Array.from({ length: 100 }, (_, index) => `pilot${index}@x.ch`));

        await expectError(await request('PUT', 'flugleiter@lspl.ch'), 409, {
          code: 'failed-precondition',
          message: 'At most 100 logins can have read access',
          details: { reason: 'too-many-entries' },
        });
        expect(store.grantReadAccess).not.toHaveBeenCalled();

        expect((await request('PUT', 'pilot7@x.ch')).status).toBe(200);
      });
    });

    describe('DELETE', () => {
      it('revokes read access and answers the list', async () => {
        await expectEmails(await request('DELETE', 'Safety.Officer@lszt.ch'), []);

        expect(store.revokeReadAccess).toHaveBeenCalledWith('safety.officer@lszt.ch');
        expect(logger.info).toHaveBeenCalledWith('Read access revoked', expect.objectContaining({ uid: 'admin-uid' }));
      });

      it('may be repeated', async () => {
        await expectEmails(await request('DELETE', 'flugleiter@lspl.ch'), ['safety.officer@lszt.ch']);
      });

      it('answers 400 for an invalid address', async () => {
        expect((await request('DELETE', 'flugleiter')).status).toBe(400);
        expect(store.revokeReadAccess).not.toHaveBeenCalled();
      });
    });

    it('answers 403 to everybody but admins', async () => {
      for (const uid of ['pilot-uid', 'guest', 'kiosk']) {
        for (const [method, email] of [['GET'], ['PUT', 'pilot@x.ch'], ['DELETE', 'safety.officer@lszt.ch']]) {
          await expectError(await request(method, email, { uid }), 403, {
            code: 'permission-denied', message: 'Admins only', details: { reason: 'admin-required' },
          });
        }
      }
      expect(store.grantReadAccess).not.toHaveBeenCalled();
      expect(store.revokeReadAccess).not.toHaveBeenCalled();
    });

    it('answers 401 without a token', async () => {
      for (const [method, email] of [['GET'], ['PUT', 'pilot@x.ch'], ['DELETE', 'safety.officer@lszt.ch']]) {
        await expectError(await request(method, email, { uid: null }), 401, {
          code: 'unauthenticated', message: 'Authentication required',
        });
      }
    });

    it('answers 500 and logs when the database fails', async () => {
      store.loadReadAccess.mockRejectedValue(new Error('database down'));

      await expectError(await request('GET'), 500, { code: 'internal', message: 'Internal error' });
      expect(logger.error).toHaveBeenCalled();
    });
  });
});
