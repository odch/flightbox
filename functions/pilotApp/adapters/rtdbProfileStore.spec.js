'use strict';

jest.mock('firebase-functions/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const { createRtdbProfileStore } = require('./rtdbProfileStore');
const { createAppUsers } = require('../../api/appUser');
const { createMemoryRtdb } = require('../../testing/memoryRtdb');

const firebaseAppUsers = auth => createAppUsers({ authMode: 'firebase', auth });

// Values by path, as the Admin SDK reads them.
function fakeDb(data) {
  return {
    ref: jest.fn(path => ({
      once: async () => ({ val: () => data[path] ?? null }),
    })),
  };
}

// Firebase users of the app by e-mail.
function fakeAuth(users) {
  return {
    getUserByEmail: jest.fn(async email => {
      if (!users[email]) {
        throw Object.assign(new Error('no user'), { code: 'auth/user-not-found' });
      }
      return { emailVerified: true, disabled: false, ...users[email] };
    }),
  };
}

const PILOT = { uid: 'pilot-uid', email: 'pilot@example.com', emailVerified: true };
const LOGIN_PILOT = { uid: 'login:sub-1', email: 'pilot@example.com', emailVerified: true, scopes: ['profile:read'] };

describe('functions', () => {
  describe('pilotApp/adapters/rtdbProfileStore', () => {
    it('takes the Firebase uid of an app caller, without a lookup', async () => {
      const auth = fakeAuth({});
      const store = createRtdbProfileStore({ db: () => fakeDb({}), appUsers: firebaseAppUsers(() => auth) });

      expect(await store.appUserUidOf(PILOT)).toBe('pilot-uid');
      expect(auth.getUserByEmail).not.toHaveBeenCalled();
    });

    it('takes the app user with the same verified e-mail for a caller of the central login', async () => {
      const auth = fakeAuth({ 'pilot@example.com': { uid: 'pilot-uid' } });
      const store = createRtdbProfileStore({ db: () => fakeDb({}), appUsers: firebaseAppUsers(() => auth) });

      expect(await store.appUserUidOf(LOGIN_PILOT)).toBe('pilot-uid');
      expect(auth.getUserByEmail).toHaveBeenCalledWith('pilot@example.com');
    });

    it.each([
      ['no app user', {}],
      ['an unverified app user', { 'pilot@example.com': { uid: 'pilot-uid', emailVerified: false } }],
      ['a disabled app user', { 'pilot@example.com': { uid: 'pilot-uid', disabled: true } }],
    ])('finds none for a caller of the central login with %s', async (_, users) => {
      const store = createRtdbProfileStore({ db: () => fakeDb({}), appUsers: firebaseAppUsers(() => fakeAuth(users)) });

      expect(await store.appUserUidOf(LOGIN_PILOT)).toBeNull();
    });

    // /profiles/guest is shared by everybody who used the guest access
    it.each(['guest', 'kiosk'])('finds none for a caller of the central login with the address of the %s user', async uid => {
      const store = createRtdbProfileStore({
        db: () => fakeDb({}),
        appUsers: firebaseAppUsers(() => fakeAuth({ 'pilot@example.com': { uid } })),
      });

      expect(await store.appUserUidOf(LOGIN_PILOT)).toBeNull();
    });

    it('reads /profiles/<uid> as it is stored', async () => {
      const profile = { firstname: 'Anna', memberNr: '4711' };
      const db = fakeDb({ 'profiles/pilot-uid': profile });
      const store = createRtdbProfileStore({ db: () => db, appUsers: firebaseAppUsers(() => fakeAuth({})) });

      expect(await store.loadProfile('pilot-uid')).toEqual(profile);
      expect(await store.loadProfile('other-uid')).toBeNull();
      expect(db.ref).toHaveBeenCalledWith('profiles/pilot-uid');
    });

    it('reads nothing for a uid that is no database key', async () => {
      const db = fakeDb({});
      const store = createRtdbProfileStore({ db: () => db, appUsers: firebaseAppUsers(() => fakeAuth({})) });

      for (const uid of ['a/b', 'a.b', '', null]) {
        expect(await store.loadProfile(uid)).toBeNull();
      }
      expect(db.ref).not.toHaveBeenCalled();
    });

    // As the central sign-in writes it (centralSignIn/adapters/
    // rtdbProfiles.js), but only where a profile is stored already: in one
    // transaction, never creating one.
    it('takes the pilot app\'s profile over into a stored profile as the central sign-in does, creating none', async () => {
      const memory = createMemoryRtdb({ profiles: { 'pilot-uid': { firstname: 'Anna', memberNr: '4711', immatriculation: 'HBABC' } } });
      const store = createRtdbProfileStore({ db: () => memory, appUsers: firebaseAppUsers(() => fakeAuth({})) });
      const fields = { firstname: 'Anna', lastname: 'Muster', phone: null, aircrafts: [{ immatriculation: 'HBKOF' }] };
      const options = { email: 'pilot@example.com', now: () => new Date('2026-12-14T09:30:00.000Z') };

      expect(await store.takeOverExisting('pilot-uid', fields, options)).toBe(true);
      expect(await store.takeOverExisting('other-uid', fields, options)).toBe(false);

      expect(memory.read('profiles')).toStrictEqual({
        'pilot-uid': {
          firstname: 'Anna',
          lastname: 'Muster',
          memberNr: '4711',
          aircrafts: [{ immatriculation: 'HBKOF' }],
          email: 'pilot@example.com',
          centralProfileSyncedAt: '2026-12-14T09:30:00.000Z',
        },
      });
    });
  });
});
