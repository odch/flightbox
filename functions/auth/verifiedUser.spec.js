'use strict';

const { getOrCreateVerifiedUser, SharedSessionUser } = require('./verifiedUser');

const notFound = () => Object.assign(new Error('User not found'), { code: 'auth/user-not-found' });
const exists = () => Object.assign(new Error('Email exists'), { code: 'auth/email-already-exists' });

// The Admin SDK's Auth with the users it finds by e-mail
function fakeAuth(lookups = []) {
  const getUserByEmail = jest.fn();
  lookups.forEach(lookup => {
    if (lookup instanceof Error) {
      getUserByEmail.mockRejectedValueOnce(lookup);
    } else {
      getUserByEmail.mockResolvedValueOnce(lookup);
    }
  });
  return {
    getUserByEmail,
    createUser: jest.fn(async ({ email }) => ({ uid: 'new-uid', email, emailVerified: true })),
    updateUser: jest.fn(async (uid, props) => ({ uid, ...props })),
    revokeRefreshTokens: jest.fn(async () => undefined),
  };
}

describe('functions', () => {
  describe('auth/verifiedUser', () => {
    it('answers a verified user as it is', async () => {
      const user = { uid: 'pilot-uid', emailVerified: true };
      const auth = fakeAuth([user]);

      await expect(getOrCreateVerifiedUser(auth, 'pilot@example.com')).resolves.toBe(user);
      expect(auth.getUserByEmail).toHaveBeenCalledWith('pilot@example.com');
      expect(auth.updateUser).not.toHaveBeenCalled();
      expect(auth.revokeRefreshTokens).not.toHaveBeenCalled();
    });

    it('takes over an unverified user and ends its sessions', async () => {
      const auth = fakeAuth([{ uid: 'pilot-uid', emailVerified: false }]);

      const user = await getOrCreateVerifiedUser(auth, 'pilot@example.com');

      expect(user).toEqual({ uid: 'pilot-uid', emailVerified: true, password: expect.any(String) });
      expect(auth.revokeRefreshTokens).toHaveBeenCalledWith('pilot-uid');
    });

    it('creates the user when there is none', async () => {
      const auth = fakeAuth([notFound()]);

      await expect(getOrCreateVerifiedUser(auth, 'new@example.com'))
        .resolves.toEqual({ uid: 'new-uid', email: 'new@example.com', emailVerified: true });
      expect(auth.createUser).toHaveBeenCalledWith({ email: 'new@example.com', emailVerified: true });
    });

    it('takes the user of a concurrent creation', async () => {
      const auth = fakeAuth([notFound(), { uid: 'race-uid', emailVerified: true }]);
      auth.createUser.mockRejectedValue(exists());

      await expect(getOrCreateVerifiedUser(auth, 'new@example.com')).resolves.toEqual({ uid: 'race-uid', emailVerified: true });
    });

    it('passes other failures on', async () => {
      const lookup = Object.assign(new Error('quota'), { code: 'auth/quota-exceeded' });
      await expect(getOrCreateVerifiedUser(fakeAuth([lookup]), 'pilot@example.com')).rejects.toBe(lookup);

      const creation = Object.assign(new Error('boom'), { code: 'auth/internal-error' });
      const auth = fakeAuth([notFound()]);
      auth.createUser.mockRejectedValue(creation);
      await expect(getOrCreateVerifiedUser(auth, 'pilot@example.com')).rejects.toBe(creation);
    });

    // The guest and kiosk users can carry an address their sessions set
    // (updateEmail or verifyBeforeUpdateEmail with the public API key).
    // Nobody proved it there, so whoever proves it now gets the address:
    // it moves off the shared user to a placeholder, and the pilot gets an
    // own user. The pilot never becomes the shared session, and its
    // sessions are not ended. Refusing the address instead would lock its
    // owner out for good.
    describe('an address on a shared user', () => {
      const PLACEHOLDER = uid => new RegExp(`^${uid}\\.[0-9a-f]{16}@shared-session\\.invalid$`);
      let warn;

      beforeEach(() => {
        warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      });

      afterEach(() => {
        warn.mockRestore();
      });

      it.each([
        ['guest', true],
        ['guest', false],
        ['kiosk', true],
        ['kiosk', false],
      ])('moves it off the shared %s user and creates the pilot (verified: %s)', async (uid, emailVerified) => {
        const auth = fakeAuth([{ uid, emailVerified }]);

        const user = await getOrCreateVerifiedUser(auth, 'shared@example.com');

        expect(user).toEqual({ uid: 'new-uid', email: 'shared@example.com', emailVerified: true });
        expect(auth.updateUser).toHaveBeenCalledTimes(1);
        expect(auth.updateUser).toHaveBeenCalledWith(uid, {
          email: expect.stringMatching(PLACEHOLDER(uid)),
          emailVerified: false,
        });
        expect(auth.createUser).toHaveBeenCalledTimes(1);
        expect(auth.createUser).toHaveBeenCalledWith({ email: 'shared@example.com', emailVerified: true });
        expect(auth.updateUser.mock.invocationCallOrder[0])
          .toBeLessThan(auth.createUser.mock.invocationCallOrder[0]);
        // neither the shared sessions nor the pilot's new user are ended
        expect(auth.revokeRefreshTokens).not.toHaveBeenCalled();
        // logged by the shared uid, never by the address
        expect(warn).toHaveBeenCalledWith(expect.any(String), { uid });
        expect(JSON.stringify(warn.mock.calls)).not.toContain('shared@example.com');
      });

      // Nobody can register the placeholder beforehand (a password sign-up
      // with the public API key) and so make the release fail
      it('gives every placeholder a random part', async () => {
        const auth = fakeAuth([{ uid: 'guest', emailVerified: false }, { uid: 'guest', emailVerified: false }]);

        await getOrCreateVerifiedUser(auth, 'a@example.com');
        await getOrCreateVerifiedUser(auth, 'b@example.com');

        const [first, second] = auth.updateUser.mock.calls.map(([, props]) => props.email);
        expect(first).toMatch(PLACEHOLDER('guest'));
        expect(second).toMatch(PLACEHOLDER('guest'));
        expect(first).not.toBe(second);
      });

      it.each(['guest', 'kiosk'])('refuses when the address cannot be moved off the %s user', async uid => {
        const auth = fakeAuth([{ uid, emailVerified: true }]);
        auth.updateUser.mockRejectedValue(Object.assign(new Error('Email exists'), { code: 'auth/email-already-exists' }));

        const failure = getOrCreateVerifiedUser(auth, 'shared@example.com');

        await expect(failure).rejects.toBeInstanceOf(SharedSessionUser);
        await expect(failure).rejects.toMatchObject({ name: 'SharedSessionUser', uid });
        await expect(failure).rejects.not.toThrow('shared@example.com');
        expect(auth.createUser).not.toHaveBeenCalled();
        expect(auth.revokeRefreshTokens).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(expect.any(String), { uid, code: 'auth/email-already-exists' });
        expect(JSON.stringify(warn.mock.calls)).not.toContain('shared@example.com');
      });

      it('takes the user of a concurrent creation after the release', async () => {
        const auth = fakeAuth([{ uid: 'guest', emailVerified: false }, { uid: 'race-uid', emailVerified: true }]);
        auth.createUser.mockRejectedValue(exists());

        await expect(getOrCreateVerifiedUser(auth, 'shared@example.com'))
          .resolves.toEqual({ uid: 'race-uid', emailVerified: true });
        expect(auth.updateUser).toHaveBeenCalledTimes(1);
        expect(auth.revokeRefreshTokens).not.toHaveBeenCalled();
      });

      it('refuses when a shared user has the address again after the release', async () => {
        const auth = fakeAuth([{ uid: 'guest', emailVerified: false }, { uid: 'kiosk', emailVerified: false }]);
        auth.createUser.mockRejectedValue(exists());

        await expect(getOrCreateVerifiedUser(auth, 'shared@example.com'))
          .rejects.toMatchObject({ name: 'SharedSessionUser', uid: 'kiosk' });
        expect(auth.updateUser).toHaveBeenCalledTimes(1);
        expect(auth.updateUser).toHaveBeenCalledWith('guest', expect.anything());
        expect(auth.revokeRefreshTokens).not.toHaveBeenCalled();
      });
    });

    it('refuses the shared user found after a lost creation race', async () => {
      const auth = fakeAuth([notFound(), { uid: 'kiosk', emailVerified: false }]);
      auth.createUser.mockRejectedValue(exists());

      await expect(getOrCreateVerifiedUser(auth, 'shared@example.com')).rejects.toBeInstanceOf(SharedSessionUser);
      expect(auth.updateUser).not.toHaveBeenCalled();
      expect(auth.revokeRefreshTokens).not.toHaveBeenCalled();
    });
  });
});
