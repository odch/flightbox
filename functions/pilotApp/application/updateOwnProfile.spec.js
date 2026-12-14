'use strict';

const { updateOwnProfile } = require('./updateOwnProfile');

const LOGIN_PILOT = Object.freeze({
  uid: 'login:sub-1',
  email: 'pilot@example.com',
  emailVerified: true,
  isAdmin: false,
  isGuest: false,
  isKiosk: false,
  scopes: ['profile:write'],
});
const NOW = new Date('2026-12-14T09:30:00.000Z');
const CATEGORIES = ['Flugzeug', 'Motorsegler'];

// As the pilot app's profile endpoint for Flightbox answers it.
const APP_PROFILE = Object.freeze({
  givenName: 'Anna',
  familyName: 'Muster',
  phone: '+41 79 123 45 67',
  aircraft: [{ immatriculation: 'hbkof', aircraftCategory: 'Flugzeug' }, { immatriculation: 'HBXYZ' }],
});
const LINKED = Object.freeze({ firstname: 'Anna', lastname: 'Alt', centralProfileSyncedAt: '2026-12-01T08:00:00.000Z' });

function fakeStore({ uid = 'pilot-uid', profiles = { 'pilot-uid': LINKED } } = {}) {
  return {
    appUserUidOf: jest.fn(async () => uid),
    loadProfile: jest.fn(async key => profiles[key] ?? null),
    takeOver: jest.fn(async () => {}),
  };
}

const update = (store, changes = {}) => updateOwnProfile({
  store,
  actor: LOGIN_PILOT,
  appProfile: APP_PROFILE,
  aircraftCategories: CATEGORIES,
  now: () => NOW,
  ...changes,
});

describe('functions', () => {
  describe('pilotApp/application/updateOwnProfile', () => {
    it('takes the app\'s profile over into the profile the sign-in took over before', async () => {
      const store = fakeStore();

      expect(await update(store)).toEqual({ applied: true });
      expect(store.appUserUidOf).toHaveBeenCalledWith(LOGIN_PILOT);
      expect(store.loadProfile).toHaveBeenCalledWith('pilot-uid');
      expect(store.takeOver).toHaveBeenCalledWith('pilot-uid', {
        firstname: 'Anna',
        lastname: 'Muster',
        phone: '+41 79 123 45 67',
        aircrafts: [{ immatriculation: 'HBKOF', aircraftCategory: 'Flugzeug' }, { immatriculation: 'HBXYZ' }],
      }, { email: 'pilot@example.com', now: expect.any(Function) });
      expect(store.takeOver.mock.calls[0][2].now()).toBe(NOW);
    });

    it('removes phone and aircraft the app no longer has', async () => {
      const store = fakeStore();

      await update(store, { appProfile: { givenName: 'Anna', familyName: 'Muster', aircraft: [] } });

      expect(store.takeOver).toHaveBeenCalledWith('pilot-uid',
        { firstname: 'Anna', lastname: 'Muster', phone: null, aircrafts: null }, expect.anything());
    });

    it('leaves a profile alone that the sign-in did not take over', async () => {
      for (const profile of [null, { firstname: 'Anna', lastname: 'Hier' }, { centralProfileSyncedAt: true }]) {
        const store = fakeStore({ profiles: { 'pilot-uid': profile } });

        expect(await update(store)).toEqual({ applied: false, reason: 'not-linked' });
        expect(store.takeOver).not.toHaveBeenCalled();
      }
    });

    it('answers no-user without an app user with the e-mail, reading nothing', async () => {
      const store = fakeStore({ uid: null });

      expect(await update(store)).toEqual({ applied: false, reason: 'no-user' });
      expect(store.loadProfile).not.toHaveBeenCalled();
      expect(store.takeOver).not.toHaveBeenCalled();
    });

    it('answers no-user for an e-mail address the sign-in would not take', async () => {
      const store = fakeStore();

      expect(await update(store, { actor: { ...LOGIN_PILOT, email: 'not an address' } }))
        .toEqual({ applied: false, reason: 'no-user' });
      expect(store.appUserUidOf).not.toHaveBeenCalled();
    });

    it('keeps the profile when the app\'s has no first and last name', async () => {
      for (const appProfile of [{ givenName: 'Anna' }, { familyName: 'Muster', aircraft: [{ immatriculation: 'HBKOF' }] }]) {
        const store = fakeStore();

        expect(await update(store, { appProfile })).toEqual({ applied: false, reason: 'incomplete' });
        expect(store.takeOver).not.toHaveBeenCalled();
      }
    });

    it('passes a failing write on', async () => {
      const store = fakeStore();
      store.takeOver.mockRejectedValue(new Error('database down'));

      await expect(update(store)).rejects.toThrow('database down');
    });
  });
});
