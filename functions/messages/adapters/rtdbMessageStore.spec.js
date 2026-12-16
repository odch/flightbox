/** @jest-environment node */
'use strict';

jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const { getDatabase } = require('firebase-admin/database');
const { createRtdbMessageStore } = require('./rtdbMessageStore');

function fakeDb(values = {}) {
  const pushed = { key: '-NEW', set: jest.fn(async () => undefined) };
  const remove = jest.fn(async () => undefined);
  return {
    pushed,
    remove,
    ref: jest.fn(path => ({
      once: jest.fn(async () => ({ val: () => values[path] ?? null })),
      push: jest.fn(() => pushed),
      remove,
    })),
  };
}

describe('functions', () => {
  describe('messages/adapters/rtdbMessageStore', () => {
    it('loads /messages', async () => {
      const db = fakeDb({ '/messages': { '-A1': { name: 'Max' } } });
      expect(await createRtdbMessageStore({ db: () => db }).loadAll()).toEqual({ '-A1': { name: 'Max' } });
      expect(db.ref).toHaveBeenCalledWith('/messages');
    });

    it('pushes a message and answers its key', async () => {
      const db = fakeDb();
      const key = await createRtdbMessageStore({ db: () => db }).add({ name: 'Max' });

      expect(key).toBe('-NEW');
      expect(db.ref).toHaveBeenCalledWith('/messages');
      expect(db.pushed.set).toHaveBeenCalledWith({ name: 'Max' });
    });

    it('removes one message', async () => {
      const db = fakeDb();
      await createRtdbMessageStore({ db: () => db }).remove('-A1_b');

      expect(db.ref).toHaveBeenCalledWith('/messages/-A1_b');
      expect(db.remove).toHaveBeenCalled();
    });

    it.each([[''], ['a/b'], ['..'], [undefined]])('never removes anything but a message for %p', async key => {
      const db = fakeDb();
      await expect(createRtdbMessageStore({ db: () => db }).remove(key)).rejects.toThrow('Not a message key');
      expect(db.ref).not.toHaveBeenCalled();
    });

    it('uses the database of the Admin SDK by default', async () => {
      getDatabase.mockReturnValue(fakeDb({ '/messages': { '-A1': {} } }));
      expect(await createRtdbMessageStore().loadAll()).toEqual({ '-A1': {} });
    });
  });
});
