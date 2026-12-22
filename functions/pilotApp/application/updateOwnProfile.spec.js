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
// What the central sign-in takes over of it (centralProfileOf).
const FIELDS = Object.freeze({
  firstname: 'Anna',
  lastname: 'Muster',
  phone: '+41 79 123 45 67',
  aircrafts: [{ immatriculation: 'HBKOF', aircraftCategory: 'Flugzeug' }, { immatriculation: 'HBXYZ' }],
});

// The app user of the caller, and whether a profile is stored there:
// takeOverExisting resolves true where it took the profile over, false
// where there is none. Which stored values are a profile, that the check
// and the write are one transaction and that a profile linked or not is
// taken over alike, the store's spec shows (centralSignIn.spec.js,
// centralSignIn/adapters/rtdbProfiles).
function fakeStore({ uid = 'pilot-uid', hasProfile = true } = {}) {
  return {
    appUserUidOf: jest.fn(async () => uid),
    takeOverExisting: jest.fn(async () => hasProfile),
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

// The one write: the central sign-in's takeover (name, phone and
// aircraft, the caller's e-mail, centralProfileSyncedAt at `now`), into a
// profile stored already.
function expectTakeOver(store, uid = 'pilot-uid', fields = FIELDS) {
  expect(store.takeOverExisting).toHaveBeenCalledTimes(1);
  expect(store.takeOverExisting).toHaveBeenCalledWith(uid, fields, { email: 'pilot@example.com', now: expect.any(Function) });
  expect(store.takeOverExisting.mock.calls[0][2].now()).toBe(NOW);
}

describe('functions', () => {
  describe('pilotApp/application/updateOwnProfile', () => {
    // The pilot app is the original once the pilot has a complete
    // profile there: the profile here becomes its copy, linked by the
    // sign-in before or not, without a button.
    it.each([
      ['the Firebase uid', 'pilot-uid'],
      ['the e-mail key (session mode)', 'pilot@example%2Ecom'],
    ])('takes the app\'s profile over into the profile of the app user (%s), as the sign-in does', async (_, uid) => {
      const store = fakeStore({ uid });

      expect(await update(store)).toEqual({ applied: true });
      expect(store.appUserUidOf).toHaveBeenCalledWith(LOGIN_PILOT);
      expectTakeOver(store, uid);
    });

    it('removes phone and aircraft the app does not have', async () => {
      const store = fakeStore();

      expect(await update(store, { appProfile: { givenName: 'Anna', familyName: 'Muster', aircraft: [] } }))
        .toEqual({ applied: true });
      expectTakeOver(store, 'pilot-uid', { firstname: 'Anna', lastname: 'Muster', phone: null, aircrafts: null });
    });

    // Above all in session mode, where every valid address has an e-mail
    // key: the profile of a pilot who never used this instance must not
    // come into being. The store writes nothing there.
    it.each(['pilot-uid', 'pilot@example%2Ecom'])('answers no-profile where %s has no profile', async uid => {
      const store = fakeStore({ uid, hasProfile: false });

      expect(await update(store)).toEqual({ applied: false, reason: 'no-profile' });
      expectTakeOver(store, uid);
    });

    it('answers no-user without an app user with the e-mail, touching no profile', async () => {
      const store = fakeStore({ uid: null });

      expect(await update(store)).toEqual({ applied: false, reason: 'no-user' });
      expect(store.takeOverExisting).not.toHaveBeenCalled();
    });

    it('answers no-user for an e-mail address the sign-in would not take', async () => {
      const store = fakeStore();

      expect(await update(store, { actor: { ...LOGIN_PILOT, email: 'not an address' } }))
        .toEqual({ applied: false, reason: 'no-user' });
      expect(store.appUserUidOf).not.toHaveBeenCalled();
      expect(store.takeOverExisting).not.toHaveBeenCalled();
    });

    it.each([
      ['with a profile here', true],
      ['without a profile here', false],
    ])('answers incomplete when the app\'s profile has no first and last name, touching no profile (%s)',
      async (_, hasProfile) => {
        const appProfiles = [{ givenName: 'Anna' }, { familyName: 'Muster', aircraft: [{ immatriculation: 'HBKOF' }] }];
        for (const appProfile of appProfiles) {
          const store = fakeStore({ hasProfile });

          expect(await update(store, { appProfile })).toEqual({ applied: false, reason: 'incomplete' });
          expect(store.takeOverExisting).not.toHaveBeenCalled();
        }
      });

    it('passes a failing transaction on, rather than taking it for no profile', async () => {
      const store = fakeStore();
      store.takeOverExisting.mockRejectedValue(new Error('database down'));

      await expect(update(store)).rejects.toThrow('database down');
    });
  });
});
