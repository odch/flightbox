'use strict';

const { appUserUid } = require('./appUser');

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

describe('functions', () => {
  describe('api/appUser', () => {
    it('finds the app user of a verified e-mail', async () => {
      const auth = fakeAuth({ 'pilot@example.com': { uid: 'pilot-uid' } });

      expect(await appUserUid(auth, 'pilot@example.com')).toBe('pilot-uid');
      expect(auth.getUserByEmail).toHaveBeenCalledWith('pilot@example.com');
    });

    it.each([
      ['no app user', {}],
      ['an app user whose address is not verified', { 'pilot@example.com': { uid: 'pilot-uid', emailVerified: false } }],
      ['a disabled app user', { 'pilot@example.com': { uid: 'pilot-uid', disabled: true } }],
    ])('finds none for %s', async (_, users) => {
      expect(await appUserUid(fakeAuth(users), 'pilot@example.com')).toBeNull();
    });

    it('does not look up callers without an e-mail', async () => {
      const auth = fakeAuth({});

      expect(await appUserUid(auth, null)).toBeNull();
      expect(await appUserUid(auth, '')).toBeNull();
      expect(auth.getUserByEmail).not.toHaveBeenCalled();
    });

    it('passes other failures of the lookup on', async () => {
      const failure = Object.assign(new Error('quota'), { code: 'auth/quota-exceeded' });
      const auth = { getUserByEmail: async () => { throw failure; } };

      await expect(appUserUid(auth, 'pilot@example.com')).rejects.toBe(failure);
    });
  });
});
