/** @jest-environment node */
'use strict';

jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const { getDatabase } = require('firebase-admin/database');
const { createMemoryDb } = require('../../apiKeys/testing/memoryDb');
const { createRtdbPasskeyStore } = require('./rtdbPasskeyStore');

function spiedDb(data) {
  const memory = createMemoryDb(data);
  return { ref: jest.fn(path => memory.ref(path)), read: memory.read };
}

const CREDENTIALS = {
  Y3JlZDE: { publicKey: 'x', counter: 0, deviceName: 'Phone', createdAt: 1 },
};
const DATA = { webauthnCredentials: { 'alice-uid': CREDENTIALS, guest: { cred2: { publicKey: 'y' } } } };

describe('functions', () => {
  describe('account/adapters/rtdbPasskeyStore', () => {
    beforeEach(() => jest.clearAllMocks());

    it('loads the credentials of the uid', async () => {
      const db = spiedDb(DATA);

      expect(await createRtdbPasskeyStore({ db: () => db }).loadPasskeys('alice-uid')).toEqual(CREDENTIALS);
      expect(db.ref).toHaveBeenCalledTimes(1);
      expect(db.ref).toHaveBeenCalledWith('/webauthnCredentials/alice-uid');
    });

    it('answers no credentials as null', async () => {
      expect(await createRtdbPasskeyStore({ db: () => spiedDb(DATA) }).loadPasskeys('bob-uid')).toBeNull();
    });

    it.each([[''], ['a.b'], ['a/b'], ['../guest'], ['a#b'], ['a$b'], ['a[0]'], [null], [undefined]])(
      'answers null for the uid %p without touching the database',
      async uid => {
        const db = jest.fn(() => spiedDb(DATA));

        expect(await createRtdbPasskeyStore({ db }).loadPasskeys(uid)).toBeNull();
        expect(db).not.toHaveBeenCalled();
      },
    );

    it('rejects when the database fails', async () => {
      const db = {
        ref: () => ({
          once: async () => {
            throw new Error('database down');
          },
        }),
      };

      await expect(createRtdbPasskeyStore({ db: () => db }).loadPasskeys('alice-uid')).rejects.toThrow('database down');
    });

    it('resolves the database on each call', async () => {
      const db = jest.fn(() => spiedDb(DATA));
      const store = createRtdbPasskeyStore({ db });
      expect(db).not.toHaveBeenCalled();

      await store.loadPasskeys('alice-uid');
      expect(db).toHaveBeenCalledTimes(1);
    });

    it('uses the database of the Admin SDK by default', async () => {
      getDatabase.mockReturnValue(spiedDb(DATA));

      expect(await createRtdbPasskeyStore().loadPasskeys('alice-uid')).toEqual(CREDENTIALS);
    });
  });
});
