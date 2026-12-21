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

jest.mock('firebase-admin/auth', () => ({
  getAuth: jest.fn(() => {
    throw new Error('getAuth used under firebaseAuth: false');
  }),
}));
jest.mock('../projectConfig', () => ({
  loadProjectConfig: jest.fn(() => ({ reportApiEnabled: false, movementDetectionEnabled: false, firebaseAuth: true })),
  runtimeProjectId: jest.fn(),
  readDeployedFeatures: jest.fn(() => ({ movementDetectionEnabled: false })),
}));

const { getAuth } = require('firebase-admin/auth');
const { loadProjectConfig } = require('../projectConfig');
const { PERSONAL_EMAIL, PERSONAL_KEY, ADMIN_KEY, poisonedAuth } = require('./http/testing/sessionAuth');

const firebaseUsers = users => ({
  getUserByEmail: jest.fn(async (email) => {
    if (!users[email]) {
      throw Object.assign(new Error('no user'), { code: 'auth/user-not-found' });
    }
    return { emailVerified: true, disabled: false, ...users[email] };
  }),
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
  });
});
