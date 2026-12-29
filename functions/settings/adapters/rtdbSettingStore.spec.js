/** @jest-environment node */
'use strict';

jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const { getDatabase } = require('firebase-admin/database');
const { createRtdbSettingStore } = require('./rtdbSettingStore');

function fakeDb(stored) {
  const node = {
    value: stored,
    once: jest.fn(async () => ({ val: () => node.value })),
    set: jest.fn(async value => { node.value = value; }),
    transaction: jest.fn(async update => {
      node.value = update(node.value);
      return { committed: true, snapshot: { val: () => node.value } };
    }),
  };
  return { ref: jest.fn(() => node), node };
}

describe('functions', () => {
  describe('settings/adapters/rtdbSettingStore', () => {
    it('loads the stored value of /settings/<node>', async () => {
      const db = fakeDb(1767225600000);

      expect(await createRtdbSettingStore({ db: () => db }).load('lockDate')).toBe(1767225600000);
      expect(db.ref).toHaveBeenCalledWith('/settings/lockDate');
    });

    it('saves several values together', async () => {
      const update = jest.fn(async () => undefined);
      const store = createRtdbSettingStore({ db: () => ({ ref: () => ({ update }) }) });

      await store.saveAll({ lockDate: 5, 'ppr/retentionDays': null });
      expect(update).toHaveBeenCalledWith({ '/settings/lockDate': 5, '/settings/ppr/retentionDays': null });
      await expect(store.saveAll({ '../admins': true })).rejects.toThrow();
    });

    it('saves a value, null removing it', async () => {
      const db = fakeDb(5);
      const store = createRtdbSettingStore({ db: () => db });

      await store.save('movementRetentionDays', 30);
      expect(db.node.set).toHaveBeenLastCalledWith(30);
      await store.save('movementRetentionDays', null);
      expect(db.node.set).toHaveBeenLastCalledWith(null);
    });

    it('changes a value in a transaction and resolves with the stored one', async () => {
      const db = fakeDb(['a@x.ch']);
      const store = createRtdbSettingStore({ db: () => db });

      const stored = await store.change('customsSelfDeclarationEmails', current => [...current, 'b@x.ch']);

      expect(stored).toEqual(['a@x.ch', 'b@x.ch']);
      expect(db.ref).toHaveBeenCalledWith('/settings/customsSelfDeclarationEmails');
    });

    it('reads a node below a settings node', async () => {
      const db = fakeDb({ HBKOF: true });

      expect(await createRtdbSettingStore({ db: () => db }).load('aircrafts/club')).toEqual({ HBKOF: true });
      expect(db.ref).toHaveBeenCalledWith('/settings/aircrafts/club');
    });

    it.each([['lockDate/'], ['a/b/c'], [''], ['../admins'], ['lock.date'], ['/lockDate']])('refuses the node %p', async node => {
      const store = createRtdbSettingStore({ db: () => fakeDb(null) });
      await expect(store.load(node)).rejects.toThrow('Not a settings node');
    });

    it('uses the database of the Admin SDK by default', async () => {
      getDatabase.mockReturnValue(fakeDb(true));
      expect(await createRtdbSettingStore().load('aerodromeStatusBannerEnabled')).toBe(true);
    });
  });
});
