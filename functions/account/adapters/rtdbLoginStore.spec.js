/** @jest-environment node */
'use strict';

jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const { getDatabase } = require('firebase-admin/database');
const { createMemoryDb } = require('../../apiKeys/testing/memoryDb');
const { createRtdbLoginStore } = require('./rtdbLoginStore');

// The memory database with a spy on ref(path)
function spiedDb(data) {
  const memory = createMemoryDb(data);
  return { ref: jest.fn(path => memory.ref(path)), read: memory.read };
}

const DATA = {
  logins: {
    'alice-uid': { links: false },
    'admin-uid': { admin: true, links: true },
    'stored-true': true,
  },
};

describe('functions', () => {
  describe('account/adapters/rtdbLoginStore', () => {
    beforeEach(() => jest.clearAllMocks());

    it('loads the login record of the uid', async () => {
      const db = spiedDb(DATA);
      const store = createRtdbLoginStore({ db: () => db });

      expect(await store.loadLogin('admin-uid')).toEqual({ admin: true, links: true });
      expect(db.ref).toHaveBeenCalledTimes(1);
      expect(db.ref).toHaveBeenCalledWith('/logins/admin-uid');
    });

    it('answers the stored value as it is', async () => {
      const store = createRtdbLoginStore({ db: () => spiedDb(DATA) });

      expect(await store.loadLogin('stored-true')).toBe(true);
      expect(await store.loadLogin('nobody-uid')).toBeNull();
    });

    it.each([[''], ['a.b'], ['a/b'], ['../admins'], ['a#b'], ['a$b'], ['a[0]'], [null], [undefined]])(
      'answers null for the uid %p without touching the database',
      async uid => {
        const db = jest.fn(() => spiedDb(DATA));

        expect(await createRtdbLoginStore({ db }).loadLogin(uid)).toBeNull();
        expect(db).not.toHaveBeenCalled();
      },
    );

    it('resolves the database on each call', async () => {
      const db = jest.fn(() => spiedDb(DATA));
      const store = createRtdbLoginStore({ db });
      expect(db).not.toHaveBeenCalled();

      await store.loadLogin('alice-uid');
      await store.loadLogin('alice-uid');
      expect(db).toHaveBeenCalledTimes(2);
    });

    it('uses the database of the Admin SDK by default', async () => {
      getDatabase.mockReturnValue(spiedDb(DATA));

      expect(await createRtdbLoginStore().loadLogin('alice-uid')).toEqual({ links: false });
      expect(getDatabase).toHaveBeenCalled();
    });

    it('rejects when the database fails', async () => {
      const db = { ref: () => ({ once: async () => { throw new Error('database down'); } }) };

      await expect(createRtdbLoginStore({ db: () => db }).loadLogin('alice-uid')).rejects.toThrow('database down');
    });
  });
});
