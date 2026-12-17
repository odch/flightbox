/** @jest-environment node */
'use strict';

const { loadStatusHistory, changeStatus } = require('./aerodromeStatus');

const memoryStore = (stored = null) => ({
  latest: jest.fn(async () => stored),
  add: jest.fn(async () => '-NEW'),
});

const authorsOf = names => ({ nameOf: jest.fn(async uid => names[uid] ?? null) });

describe('functions', () => {
  describe('aerodromeStatus/application/aerodromeStatus', () => {
    it('loads the last ten changes', async () => {
      const store = memoryStore({ '-A1': { status: 'open', details: '', timestamp: 1 } });

      expect(await loadStatusHistory({ store })).toEqual({
        ok: true,
        history: [{ key: '-A1', status: 'open', details: '', timestamp: 1 }],
      });
      expect(store.latest).toHaveBeenCalledWith(10);
    });

    it('stores a change with its author and answers it as the history shows it', async () => {
      const store = memoryStore();
      const authors = authorsOf({ 'admin-uid': { firstname: 'Erika', lastname: 'Muster' } });

      const result = await changeStatus({
        store,
        authors,
        actor: { uid: 'admin-uid', email: 'admin@example.com', isAdmin: true },
        input: { status: 'closed', details: ' Schnee ' },
        now: () => 1765000000000,
      });

      const record = {
        status: 'closed',
        details: 'Schnee',
        timestamp: 1765000000000,
        by: 'admin-uid',
        uid: 'admin-uid',
        firstname: 'Erika',
        lastname: 'Muster',
        email: 'admin@example.com',
      };
      expect(store.add).toHaveBeenCalledWith(record);
      expect(authors.nameOf).toHaveBeenCalledWith('admin-uid');
      expect(result).toEqual({ ok: true, entry: { key: '-NEW', ...record } });
    });

    it('answers a change of an admin without a profile without the null fields', async () => {
      const store = memoryStore();

      const result = await changeStatus({
        store,
        authors: authorsOf({}),
        actor: { uid: 'admin-uid', email: null },
        input: { status: 'open' },
        now: () => 1,
      });

      expect(result).toEqual({
        ok: true,
        entry: { key: '-NEW', status: 'open', details: '', timestamp: 1, by: 'admin-uid', uid: 'admin-uid' },
      });
    });

    it('stores nothing of an invalid change', async () => {
      const store = memoryStore();
      const authors = authorsOf({});

      expect(await changeStatus({ store, authors, actor: { uid: 'admin-uid' }, input: { status: 'x' }, now: () => 1 }))
        .toEqual({ ok: false, validationErrors: [{ field: 'status', reason: 'invalid' }] });
      expect(store.add).not.toHaveBeenCalled();
      expect(authors.nameOf).not.toHaveBeenCalled();
    });
  });
});
