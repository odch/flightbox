/** @jest-environment node */
'use strict';

jest.mock('firebase-functions/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const express = require('express');
const logger = require('firebase-functions/logger');
const { registerSettingsRoutes } = require('./settingsRoutes');
const { listen } = require('../../api/http/testing/listen');

const ADMINS = { 'admin-uid': true };

function fakeAuth() {
  return {
    verifyIdToken: jest.fn(async token => ({ uid: token.slice('token-'.length) })),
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
  describe('settings/http/settingListRoutes', () => {
    let server;
    let store;

    beforeAll(async () => {
      const app = express();
      registerSettingsRoutes(app, {
        authMode: 'firebase',
        auth: fakeAuth,
        db: fakeDb,
        settingStore: new Proxy({}, { get: (_, method) => store[method] }),
      });
      server = await listen(app);
    });

    afterAll(() => server.close());

    beforeEach(() => {
      jest.clearAllMocks();
      store = fakeStore();
    });

    const request = (method, path, { uid = 'admin-uid' } = {}) =>
      server.request(`/api/settings/${path}`, {
        method,
        headers: uid ? { Authorization: `Bearer token-${uid}` } : {},
      });

    const json = async response => {
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      return response.json();
    };

    const enc = encodeURIComponent;

    describe('customs self-declaration e-mails', () => {
      it('lists, adds and removes addresses', async () => {
        store = fakeStore({ customsSelfDeclarationEmails: ['a@x.ch'] });

        expect(await json(await request('GET', 'customs-self-declaration-emails'))).toEqual({ emails: ['a@x.ch'] });
        expect(await json(await request('PUT', `customs-self-declaration-emails/${enc(' B@x.ch')}`))).toEqual({
          emails: ['a@x.ch', 'b@x.ch'],
        });
        expect(await json(await request('DELETE', `customs-self-declaration-emails/${enc('a@x.ch')}`))).toEqual({
          emails: ['b@x.ch'],
        });
        expect(store.values.customsSelfDeclarationEmails).toEqual(['b@x.ch']);
        expect(logger.info).toHaveBeenCalledWith('Self-declaration e-mail added', expect.objectContaining({ uid: 'admin-uid' }));
        expect(JSON.stringify(logger.info.mock.calls)).not.toContain('b@x.ch');
      });

      it('answers 400 for an invalid address', async () => {
        const response = await request('PUT', 'customs-self-declaration-emails/nobody');

        expect(response.status).toBe(400);
        expect((await response.json()).error.details.validationErrors).toEqual([{ field: 'email', reason: 'invalid' }]);
        expect(store.change).not.toHaveBeenCalled();
      });

      it('answers 409 when the list is full', async () => {
        store = fakeStore({
          customsSelfDeclarationEmails: Array.from({ length: 100 }, (_, i) => `p${i}@x.ch`),
        });

        const response = await request('PUT', 'customs-self-declaration-emails/new%40x.ch');

        expect(response.status).toBe(409);
        expect((await response.json()).error.details).toEqual({ reason: 'too-many-entries' });
      });
    });

    describe('invoice recipients', () => {
      it('lists, adds and removes recipients and their addresses', async () => {
        const name = 'Motorfluggruppe / Kasse';

        expect(await json(await request('GET', 'invoice-recipients'))).toEqual({ recipients: [] });
        expect(await json(await request('PUT', `invoice-recipients/${enc(name)}`))).toEqual({
          recipients: [{ name, emails: [] }],
        });
        expect(await json(await request('PUT', `invoice-recipients/${enc(name)}/emails/${enc('Kasse@x.ch')}`))).toEqual({
          recipients: [{ name, emails: ['kasse@x.ch'] }],
        });
        expect(store.values.invoiceRecipients).toEqual([{ name, emails: ['kasse@x.ch'] }]);
        expect(await json(await request('DELETE', `invoice-recipients/${enc(name)}/emails/${enc('kasse@x.ch')}`))).toEqual({
          recipients: [{ name, emails: [] }],
        });
        expect(await json(await request('DELETE', `invoice-recipients/${enc(name)}`))).toEqual({ recipients: [] });
      });

      it('answers 404 for an address of a missing recipient', async () => {
        const response = await request('PUT', 'invoice-recipients/Nobody/emails/a%40x.ch');

        expect(response.status).toBe(404);
        expect((await response.json()).error).toEqual({
          code: 'not-found',
          message: 'No invoice recipient of that name',
          details: { reason: 'recipient-not-found' },
        });
      });

      it('answers 400 for an invalid name or address', async () => {
        expect((await request('PUT', `invoice-recipients/${enc('a\nb')}`)).status).toBe(400);
        expect((await request('PUT', 'invoice-recipients/A/emails/nobody')).status).toBe(400);
        expect(store.change).not.toHaveBeenCalled();
      });
    });

    describe('aircraft lists', () => {
      it('lists, adds and removes club and home-base aircraft', async () => {
        store = fakeStore({ 'aircrafts/club': { HBKOF: true } });

        expect(await json(await request('GET', 'club-aircraft'))).toEqual({ registrations: ['HBKOF'] });
        expect(await json(await request('PUT', 'club-aircraft/hbabc'))).toEqual({ registrations: ['HBABC', 'HBKOF'] });
        expect(await json(await request('PUT', 'home-base-aircraft/HBXYZ'))).toEqual({ registrations: ['HBXYZ'] });
        expect(store.values['aircrafts/club']).toEqual({ HBKOF: true, HBABC: true });
        expect(store.values['aircrafts/homeBase']).toEqual({ HBXYZ: true });
        expect(await json(await request('DELETE', 'club-aircraft/HBKOF'))).toEqual({ registrations: ['HBABC'] });
        expect(logger.info).toHaveBeenCalledWith('Aircraft added to a list', expect.objectContaining({
          uid: 'admin-uid', list: 'club', registration: 'HBABC',
        }));
        expect(logger.info).toHaveBeenCalledWith('Aircraft removed from a list', expect.objectContaining({
          uid: 'admin-uid', list: 'club', registration: 'HBKOF',
        }));
      });

      it('removes an entry stored in another shape', async () => {
        store = fakeStore({ 'aircrafts/homeBase': { 'HB-KOF': true } });

        expect(await json(await request('DELETE', 'home-base-aircraft/HB-KOF'))).toEqual({ registrations: [] });
      });

      it('lets every signed-in user read the lists, but not change them', async () => {
        store = fakeStore({ 'aircrafts/homeBase': { HBXYZ: true } });

        for (const uid of ['pilot-uid', 'guest', 'kiosk']) {
          expect(await json(await request('GET', 'home-base-aircraft', { uid }))).toEqual({ registrations: ['HBXYZ'] });
          expect((await request('PUT', 'home-base-aircraft/HBABC', { uid })).status).toBe(403);
          expect((await request('DELETE', 'club-aircraft/HBXYZ', { uid })).status).toBe(403);
        }
        expect((await request('GET', 'club-aircraft', { uid: null })).status).toBe(401);
        expect(store.change).not.toHaveBeenCalled();
      });

      it('answers 400 for an invalid registration', async () => {
        const response = await request('PUT', 'club-aircraft/HB-KOF');

        expect(response.status).toBe(400);
        expect((await response.json()).error.details.validationErrors).toEqual([
          { field: 'registration', reason: 'invalid' },
        ]);
        expect((await request('DELETE', `club-aircraft/${enc('a.b')}`)).status).toBe(400);
        expect(store.change).not.toHaveBeenCalled();
      });

      it('answers 409 when the list is full', async () => {
        store = fakeStore({
          'aircrafts/club': Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`HB${i}`, true])),
        });

        const response = await request('PUT', 'club-aircraft/HBNEW');

        expect(response.status).toBe(409);
        expect((await response.json()).error.details).toEqual({ reason: 'too-many-entries' });
      });

      it('knows no other aircraft list', async () => {
        expect((await request('GET', 'custom-aircraft')).status).toBe(404);
        expect(store.load).not.toHaveBeenCalled();
      });
    });

    it('answers 403 to everybody but admins and 401 without a sign-in', async () => {
      for (const uid of ['pilot-uid', 'guest', 'kiosk']) {
        for (const [method, path] of [['GET', 'invoice-recipients'], ['PUT', 'invoice-recipients/A'],
          ['GET', 'customs-self-declaration-emails'], ['DELETE', 'customs-self-declaration-emails/a%40x.ch']]) {
          const response = await request(method, path, { uid });
          expect(response.status).toBe(403);
        }
      }
      expect((await request('GET', 'invoice-recipients', { uid: null })).status).toBe(401);
      expect(store.load).not.toHaveBeenCalled();
      expect(store.change).not.toHaveBeenCalled();
    });
  });
});
