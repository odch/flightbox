/** @jest-environment node */
'use strict';

jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const { getDatabase } = require('firebase-admin/database');
const { createRtdbReferenceStore } = require('./rtdbReferenceStore');

function fakeDb(values) {
  return {
    ref: jest.fn(path => ({ once: jest.fn(async () => ({ val: () => values[path] ?? null })) })),
  };
}

describe('functions', () => {
  describe('referenceData/adapters/rtdbReferenceStore', () => {
    it('loads /aircrafts and /aerodromes', async () => {
      const db = fakeDb({ '/aircrafts': { HBKOF: { type: 'DR40' } }, '/aerodromes': { LSZT: { name: 'LOMMIS' } } });
      const store = createRtdbReferenceStore({ db: () => db });

      expect(await store.load('aircrafts')).toEqual({ HBKOF: { type: 'DR40' } });
      expect(await store.load('aerodromes')).toEqual({ LSZT: { name: 'LOMMIS' } });
      expect(db.ref.mock.calls).toEqual([['/aircrafts'], ['/aerodromes']]);
    });

    it.each([['admins'], ['settings'], ['toString'], ['']])('refuses the register %p', async register => {
      const db = fakeDb({});
      await expect(createRtdbReferenceStore({ db: () => db }).load(register)).rejects.toThrow('Not a register');
      expect(db.ref).not.toHaveBeenCalled();
    });

    it('uses the database of the Admin SDK by default', async () => {
      getDatabase.mockReturnValue(fakeDb({ '/aerodromes': { LSZT: {} } }));
      expect(await createRtdbReferenceStore().load('aerodromes')).toEqual({ LSZT: {} });
    });
  });
});
