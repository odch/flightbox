/** @jest-environment node */
'use strict';

jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const { getDatabase } = require('firebase-admin/database');
const { createMemoryDb } = require('../../apiKeys/testing/memoryDb');
const { createRtdbOwnProfileStore } = require('./rtdbOwnProfileStore');

// The memory database with spies on ref(path) and on the methods of each
// reference it gives (no update(): every write must be a transaction)
function spiedDb(data) {
  const memory = createMemoryDb(data);
  const refs = [];
  const ref = jest.fn(path => {
    const node = memory.ref(path);
    const spied = {
      path,
      once: jest.fn(node.once),
      set: jest.fn(node.set),
      remove: jest.fn(node.remove),
      transaction: jest.fn(node.transaction),
    };
    refs.push(spied);
    return spied;
  });
  return { ref, refs, read: memory.read };
}

const ALICE = { firstname: 'Alice', aircrafts: [{ immatriculation: 'HBKOF' }], centralProfileSyncedAt: 'x' };
const DATA = { profiles: { 'alice-uid': ALICE, 'bob-uid': { firstname: 'Bob' } } };

const INVALID_UIDS = [[''], ['a.b'], ['a/b'], ['../admins'], ['a#b'], ['a$b'], ['a[0]'], [null], [undefined]];

describe('functions', () => {
  describe('account/adapters/rtdbOwnProfileStore', () => {
    beforeEach(() => jest.clearAllMocks());

    describe('load', () => {
      it('loads the profile of the uid', async () => {
        const db = spiedDb(DATA);

        expect(await createRtdbOwnProfileStore({ db: () => db }).load('alice-uid')).toEqual(ALICE);
        expect(db.ref).toHaveBeenCalledTimes(1);
        expect(db.ref).toHaveBeenCalledWith('/profiles/alice-uid');
      });

      it('answers no profile as null', async () => {
        expect(await createRtdbOwnProfileStore({ db: () => spiedDb(DATA) }).load('carol-uid')).toBeNull();
      });

      it.each(INVALID_UIDS)('answers null for the uid %p without touching the database', async uid => {
        const db = jest.fn(() => spiedDb(DATA));

        expect(await createRtdbOwnProfileStore({ db }).load(uid)).toBeNull();
        expect(db).not.toHaveBeenCalled();
      });
    });

    describe('change', () => {
      it('changes the profile in a transaction and answers the stored value', async () => {
        const db = spiedDb(DATA);
        const fn = jest.fn(current => ({ ...current, firstname: 'Alicia' }));

        expect(await createRtdbOwnProfileStore({ db: () => db }).change('alice-uid', fn)).toEqual({
          ...ALICE,
          firstname: 'Alicia',
        });
        expect(db.ref).toHaveBeenCalledTimes(1);
        expect(db.ref).toHaveBeenCalledWith('/profiles/alice-uid');
        expect(db.refs[0].transaction).toHaveBeenCalledTimes(1);
        expect(db.refs[0].set).not.toHaveBeenCalled();
        expect(db.refs[0].remove).not.toHaveBeenCalled();
        // like the SDK: first with null, then with the stored value
        expect(fn).toHaveBeenNthCalledWith(1, null);
        expect(fn).toHaveBeenLastCalledWith(ALICE);
        expect(db.read('/profiles/alice-uid')).toEqual({ ...ALICE, firstname: 'Alicia' });
        expect(db.read('/profiles/bob-uid')).toEqual({ firstname: 'Bob' });
      });

      it('creates a profile', async () => {
        const db = spiedDb(DATA);

        expect(
          await createRtdbOwnProfileStore({ db: () => db }).change('carol-uid', () => ({ firstname: 'Carol' })),
        ).toEqual({ firstname: 'Carol' });
        expect(db.read('/profiles/carol-uid')).toEqual({ firstname: 'Carol' });
      });

      it('removes the node when the change answers null', async () => {
        const db = spiedDb(DATA);

        expect(await createRtdbOwnProfileStore({ db: () => db }).change('alice-uid', () => null)).toBeNull();
        expect(db.read('/profiles/alice-uid')).toBeNull();
        expect(db.read('/profiles/bob-uid')).toEqual({ firstname: 'Bob' });
      });

      it.each(INVALID_UIDS)('throws for the uid %p without touching the database', async uid => {
        const db = jest.fn(() => spiedDb(DATA));
        const fn = jest.fn(() => ({ firstname: 'x' }));

        await expect(createRtdbOwnProfileStore({ db }).change(uid, fn)).rejects.toThrow('Invalid uid');
        expect(db).not.toHaveBeenCalled();
        expect(fn).not.toHaveBeenCalled();
      });

      // The SDK answers {committed, snapshot}; the store answers what the
      // database holds after the commit, not the last result of fn
      it('answers the value of the snapshot of the transaction', async () => {
        const transaction = jest.fn(async update => {
          update({ firstname: 'Alice' });
          return { committed: true, snapshot: { val: () => ({ firstname: 'Stored' }) } };
        });
        const db = { ref: jest.fn(() => ({ transaction })) };
        const fn = jest.fn(() => ({ firstname: 'Alicia' }));

        expect(await createRtdbOwnProfileStore({ db: () => db }).change('alice-uid', fn)).toEqual({
          firstname: 'Stored',
        });
        expect(db.ref).toHaveBeenCalledWith('/profiles/alice-uid');
        expect(fn).toHaveBeenCalledWith({ firstname: 'Alice' });
      });

      it('rejects when the transaction fails', async () => {
        const db = { ref: () => ({ transaction: async () => { throw new Error('database down'); } }) };

        await expect(
          createRtdbOwnProfileStore({ db: () => db }).change('alice-uid', () => null),
        ).rejects.toThrow('database down');
      });
    });

    it('resolves the database on each call', async () => {
      const db = jest.fn(() => spiedDb(DATA));
      const store = createRtdbOwnProfileStore({ db });
      expect(db).not.toHaveBeenCalled();

      await store.load('alice-uid');
      await store.change('alice-uid', current => current);
      expect(db).toHaveBeenCalledTimes(2);
    });

    it('uses the database of the Admin SDK by default', async () => {
      const db = spiedDb(DATA);
      getDatabase.mockReturnValue(db);
      const store = createRtdbOwnProfileStore();

      expect(await store.load('bob-uid')).toEqual({ firstname: 'Bob' });
      expect(await store.change('bob-uid', () => ({ firstname: 'Robert' }))).toEqual({ firstname: 'Robert' });
      expect(db.read('/profiles/bob-uid')).toEqual({ firstname: 'Robert' });
    });
  });
});
