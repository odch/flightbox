/** @jest-environment node */
'use strict';

// FA3: the app user of a caller of the central login (a token naming a
// pilot by verified e-mail only), behind a port chosen by the switch
// firebaseAuth (api/http/authMode.js):
//
//   createAppUsers({authMode, auth}) -> {uidOf(email)}: the uid whose
//   data (/admins, /logins, /profiles, ...) is the caller's, or null.
//    - 'firebase': the app's Firebase user of the e-mail,
//      appUserUid (appUser.js) as today;
//    - 'session': emailKey of the normalized e-mail
//      (functions/settings/domain/emailKey.js), as the personal sessions
//      are keyed, without Firebase Authentication; null for no usable
//      address.
//   Without authMode it fails loudly: the composition decides the mode.
//
// The movement repository (loadReaderFacts) and the pilot app's profile
// store (appUserUidOf) take it as `appUsers`; without it they refuse a
// central login caller instead of reading the project config.

jest.mock('firebase-admin/auth', () => ({
  getAuth: jest.fn(() => {
    throw new Error('getAuth used under firebaseAuth: false');
  }),
}));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));
jest.mock('../projectConfig', () => ({
  loadProjectConfig: jest.fn(() => ({ reportApiEnabled: false, movementDetectionEnabled: false, firebaseAuth: true })),
  runtimeProjectId: jest.fn(),
  readDeployedFeatures: jest.fn(() => ({ movementDetectionEnabled: false })),
}));

const { getAuth } = require('firebase-admin/auth');
const { loadProjectConfig } = require('../projectConfig');
const { loginActor } = require('./http/appAuth');
const { PERSONAL_EMAIL, PERSONAL_KEY, ADMIN_EMAIL, ADMIN_KEY, poisonedAuth } = require('./http/testing/sessionAuth');
const { createMemoryDb } = require('../apiKeys/testing/memoryDb');

const firebaseUsers = users => ({
  getUserByEmail: jest.fn(async (email) => {
    if (!users[email]) {
      throw Object.assign(new Error('no user'), { code: 'auth/user-not-found' });
    }
    return { emailVerified: true, disabled: false, ...users[email] };
  }),
});

// A personal session's actor in session mode (appAuth)
const sessionActor = (email, uid) => ({
  uid, email, emailVerified: true, isAdmin: false, isGuest: false, isKiosk: false,
});

describe('functions', () => {
  describe('api/appUser by the switch firebaseAuth', () => {
    let poisoned;

    beforeEach(() => {
      jest.clearAllMocks();
      poisoned = poisonedAuth();
    });

    describe('createAppUsers', () => {
      const { createAppUsers } = require('./appUser');

      it('finds the app user by e-mail key in session mode, without Firebase', async () => {
        const appUsers = createAppUsers({ authMode: 'session', auth: poisoned.auth });

        expect(await appUsers.uidOf(PERSONAL_EMAIL)).toBe(PERSONAL_KEY);
        expect(await appUsers.uidOf(' Admin@Example.COM ')).toBe(ADMIN_KEY);
        expect(await appUsers.uidOf('first.last+fb@sub.example.ch')).toBe('first%2Elast+fb@sub%2Eexample%2Ech');
        expect(poisoned.touched).toEqual([]);
        expect(getAuth).not.toHaveBeenCalled();
      });

      it.each([null, undefined, '', 42, 'not an address', 'guest', 'kiosk'])(
        'finds none for %p in session mode', async (email) => {
          const appUsers = createAppUsers({ authMode: 'session', auth: poisoned.auth });

          expect(await appUsers.uidOf(email)).toBeNull();
          expect(poisoned.touched).toEqual([]);
        });

      it('asks Firebase in firebase mode, as appUserUid does', async () => {
        const auth = firebaseUsers({ [PERSONAL_EMAIL]: { uid: 'pilot-uid' }, 'guest@example.com': { uid: 'guest' } });
        const appUsers = createAppUsers({ authMode: 'firebase', auth: () => auth });

        expect(await appUsers.uidOf(PERSONAL_EMAIL)).toBe('pilot-uid');
        expect(await appUsers.uidOf('nobody@example.com')).toBeNull();
        expect(await appUsers.uidOf('guest@example.com')).toBeNull();
        expect(auth.getUserByEmail).toHaveBeenCalledWith(PERSONAL_EMAIL);
      });

      it('needs the mode: it reads no project config of its own', () => {
        expect(() => createAppUsers({ auth: poisoned.auth })).toThrow('createAppUsers needs authMode');
        expect(loadProjectConfig).not.toHaveBeenCalled();
        expect(poisoned.touched).toEqual([]);
      });

      it('keeps appUserUid as it is', () => {
        expect(typeof require('./appUser').appUserUid).toBe('function');
      });
    });

    describe('movement repository: the reader facts of a central login caller', () => {
      const { createAppUsers } = require('./appUser');
      const { createRtdbMovementRepository } = require('../movements/adapters/rtdbMovementRepository');
      let db;

      beforeEach(() => {
        db = createMemoryDb({
          admins: { [ADMIN_KEY]: true, 'pilot-uid': true },
          settings: { readAccess: { [PERSONAL_KEY]: true } },
        });
      });

      it('resolves the app user by e-mail key in session mode, without Firebase', async () => {
        const repository = createRtdbMovementRepository({
          db: () => db, appUsers: createAppUsers({ authMode: 'session', auth: poisoned.auth }),
        });

        expect(await repository.loadReaderFacts(loginActor({ sub: 's1', email: ADMIN_EMAIL, scopes: ['movements:read'] })))
          .toEqual({ appUid: ADMIN_KEY, admin: true, onReadAccessList: false });
        expect(await repository.loadReaderFacts(loginActor({ sub: 's2', email: PERSONAL_EMAIL, scopes: ['movements:read'] })))
          .toEqual({ appUid: PERSONAL_KEY, admin: false, onReadAccessList: true });
        expect(poisoned.touched).toEqual([]);
      });

      it('takes a personal session\'s uid, the e-mail key, as it is', async () => {
        const repository = createRtdbMovementRepository({
          db: () => db, appUsers: createAppUsers({ authMode: 'session', auth: poisoned.auth }),
        });

        expect(await repository.loadReaderFacts(sessionActor(ADMIN_EMAIL, ADMIN_KEY)))
          .toEqual({ appUid: ADMIN_KEY, admin: true, onReadAccessList: false });
        expect(poisoned.touched).toEqual([]);
      });

      it('reads the login record of the e-mail key (/logins/<emailKey>/admin)', async () => {
        db = createMemoryDb({ logins: { [ADMIN_KEY]: { admin: true } } });
        const repository = createRtdbMovementRepository({
          db: () => db, appUsers: createAppUsers({ authMode: 'session', auth: poisoned.auth }),
        });

        expect(await repository.loadLoginAdmin(sessionActor(ADMIN_EMAIL, ADMIN_KEY))).toBe(true);
        expect(await repository.loadLoginAdmin(sessionActor(PERSONAL_EMAIL, PERSONAL_KEY))).toBe(false);
      });

      it('asks Firebase in firebase mode, as today', async () => {
        const auth = firebaseUsers({ [PERSONAL_EMAIL]: { uid: 'pilot-uid' } });
        const repository = createRtdbMovementRepository({
          db: () => db, appUsers: createAppUsers({ authMode: 'firebase', auth: () => auth }),
        });

        expect(await repository.loadReaderFacts(loginActor({ sub: 's2', email: PERSONAL_EMAIL, scopes: [] })))
          .toEqual({ appUid: 'pilot-uid', admin: true, onReadAccessList: true });
        expect(auth.getUserByEmail).toHaveBeenCalledWith(PERSONAL_EMAIL);
      });

      it('refuses a central login caller without appUsers, reading no project config', async () => {
        const repository = require('../movements/adapters/rtdbMovementRepository')
          .createRtdbMovementRepository({ db: () => db });

        await expect(repository.loadReaderFacts(loginActor({ sub: 's1', email: ADMIN_EMAIL, scopes: [] })))
          .rejects.toThrow('createRtdbMovementRepository needs appUsers');
        expect(loadProjectConfig).not.toHaveBeenCalled();
      });
    });

    describe('pilot app profile store: the app user of the caller', () => {
      const { createAppUsers } = require('./appUser');
      const { createRtdbProfileStore } = require('../pilotApp/adapters/rtdbProfileStore');
      let db;

      beforeEach(() => {
        db = createMemoryDb({ profiles: { [PERSONAL_KEY]: { firstname: 'Erika', lastname: 'Beispiel' } } });
      });

      it('resolves a central login caller by e-mail key in session mode and reads that profile', async () => {
        const store = createRtdbProfileStore({
          db: () => db, appUsers: createAppUsers({ authMode: 'session', auth: poisoned.auth }),
        });

        const uid = await store.appUserUidOf(loginActor({ sub: 's1', email: PERSONAL_EMAIL, scopes: ['profile:read'] }));

        expect(uid).toBe(PERSONAL_KEY);
        expect(await store.loadProfile(uid)).toEqual({ firstname: 'Erika', lastname: 'Beispiel' });
        expect(poisoned.touched).toEqual([]);
      });

      it('takes a personal session\'s uid as it is', async () => {
        const store = createRtdbProfileStore({
          db: () => db, appUsers: createAppUsers({ authMode: 'session', auth: poisoned.auth }),
        });

        expect(await store.appUserUidOf(sessionActor(PERSONAL_EMAIL, PERSONAL_KEY))).toBe(PERSONAL_KEY);
        expect(poisoned.touched).toEqual([]);
      });

      it('asks Firebase in firebase mode, as today', async () => {
        const auth = firebaseUsers({ [PERSONAL_EMAIL]: { uid: 'pilot-uid' } });
        const store = createRtdbProfileStore({
          db: () => db, appUsers: createAppUsers({ authMode: 'firebase', auth: () => auth }),
        });

        expect(await store.appUserUidOf(loginActor({ sub: 's1', email: PERSONAL_EMAIL, scopes: [] }))).toBe('pilot-uid');
      });

      it('refuses a central login caller without appUsers, reading no project config', async () => {
        const store = createRtdbProfileStore({ db: () => db });

        await expect(store.appUserUidOf(loginActor({ sub: 's1', email: PERSONAL_EMAIL, scopes: [] })))
          .rejects.toThrow('createRtdbProfileStore needs appUsers');
        expect(loadProjectConfig).not.toHaveBeenCalled();
      });
    });
  });
});
