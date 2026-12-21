'use strict';

const { PERSONAL, setup, spiedStore, randomToken } = require('./testing/sessionsSetup');
const { revokeSession } = require('./revokeSession');
const { sessionKeyOf } = require('../domain/sessionToken');

// Signing out of an instance session (PR FA2, not wired yet).

describe('functions', () => {
  describe('sessions/application/revokeSession', () => {
    it('removes the session of the token and no other', async () => {
      const { issue, verify, store } = setup();
      const a = await issue(PERSONAL);
      const b = await issue(PERSONAL);

      await revokeSession({ store, token: a.token });
      expect(await verify(a.token)).toBeNull();
      expect(await verify(b.token)).not.toBeNull();
      expect(Object.keys(store.contents())).toEqual([sessionKeyOf(b.token)]);
    });

    it('is idempotent: a second revoke and an unknown token resolve', async () => {
      const { issue, store } = setup();
      const { token } = await issue({ kind: 'guest' });

      await expect(revokeSession({ store, token })).resolves.toBeUndefined();
      await expect(revokeSession({ store, token })).resolves.toBeUndefined();
      await expect(revokeSession({ store, token: randomToken() })).resolves.toBeUndefined();
      expect(store.contents()).toEqual({});
    });

    it.each([
      ['a padded token', 'A'.repeat(43) + '='],
      ['the hash of a session', 'a'.repeat(64)],
      ['null', null],
      ['undefined', undefined],
    ])('does nothing for %s, without using the store', async (name, token) => {
      const store = spiedStore();
      await expect(revokeSession({ store, token })).resolves.toBeUndefined();
      expect(store.remove).not.toHaveBeenCalled();
      expect(store.removeAll).not.toHaveBeenCalled();
      expect(store.get).not.toHaveBeenCalled();
    });
  });
});
