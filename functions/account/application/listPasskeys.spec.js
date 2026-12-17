'use strict';

const { listPasskeys } = require('./listPasskeys');

const actorOf = overrides => ({
  uid: 'alice-uid',
  email: 'alice@example.com',
  emailVerified: true,
  isAdmin: false,
  isGuest: false,
  isKiosk: false,
  ...overrides,
});

const storeWith = stored => ({ loadPasskeys: jest.fn(async () => stored) });

describe('functions', () => {
  describe('account/application/listPasskeys', () => {
    it('answers the own passkeys', async () => {
      const passkeyStore = storeWith({
        Y3JlZDE: { publicKey: 'x', counter: 3, deviceName: 'Phone', createdAt: 1, lastUsedAt: 2 },
      });

      expect(await listPasskeys({ actor: actorOf(), passkeyStore })).toEqual({
        ok: true,
        passkeys: [{ credentialId: 'Y3JlZDE', deviceName: 'Phone', createdAt: 1, lastUsedAt: 2 }],
      });
      expect(passkeyStore.loadPasskeys).toHaveBeenCalledTimes(1);
      expect(passkeyStore.loadPasskeys).toHaveBeenCalledWith('alice-uid');
    });

    it('answers no passkeys as an empty list', async () => {
      expect(await listPasskeys({ actor: actorOf(), passkeyStore: storeWith(null) })).toEqual({
        ok: true,
        passkeys: [],
      });
    });

    it.each([
      ['guest', { uid: 'guest', isGuest: true }],
      ['kiosk', { uid: 'kiosk', isKiosk: true }],
    ])('refuses the %s session without a read', async (_, overrides) => {
      const passkeyStore = storeWith({ cred2: { publicKey: 'x', createdAt: 1 } });

      expect(await listPasskeys({ actor: actorOf(overrides), passkeyStore })).toEqual({
        ok: false,
        code: 'permission-denied',
        reason: 'shared-session',
      });
      expect(passkeyStore.loadPasskeys).not.toHaveBeenCalled();
    });

    it.each([[''], ['a.b'], ['a/b'], ['a$b']])('answers the uid %p no passkeys without a read', async uid => {
      const passkeyStore = storeWith({ cred: { createdAt: 1 } });

      expect(await listPasskeys({ actor: actorOf({ uid }), passkeyStore })).toEqual({ ok: true, passkeys: [] });
      expect(passkeyStore.loadPasskeys).not.toHaveBeenCalled();
    });

    it('rejects when the store fails', async () => {
      const passkeyStore = storeWith(null);
      passkeyStore.loadPasskeys.mockRejectedValue(new Error('database down'));

      await expect(listPasskeys({ actor: actorOf(), passkeyStore })).rejects.toThrow('database down');
    });
  });
});
