/** @jest-environment node */
'use strict';

jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const { getDatabase } = require('firebase-admin/database');
const { createMemoryDb } = require('../../apiKeys/testing/memoryDb');
const { createRtdbReadAccessList } = require('./rtdbReadAccessList');

function spiedDb(data) {
  const memory = createMemoryDb(data);
  return { ref: jest.fn(path => memory.ref(path)), read: memory.read };
}

// The keys as functions/settings writes them (emailKey of the normalized
// address)
const DATA = {
  settings: {
    readAccess: {
      'max%2Emuster@lspl%2Ech': true,
      'other@lspl%2Ech': 'true',
    },
  },
};

describe('functions', () => {
  describe('account/adapters/rtdbReadAccessList', () => {
    beforeEach(() => jest.clearAllMocks());

    it('normalizes the address and reads its entry', async () => {
      const db = spiedDb(DATA);

      expect(await createRtdbReadAccessList({ db: () => db }).isListed(' Max.Muster@LSPL.ch ')).toBe(true);
      expect(db.ref).toHaveBeenCalledTimes(1);
      expect(db.ref).toHaveBeenCalledWith('/settings/readAccess/max%2Emuster@lspl%2Ech');
    });

    it('is false for an address that is not listed', async () => {
      const db = spiedDb(DATA);

      expect(await createRtdbReadAccessList({ db: () => db }).isListed('pilot@lspl.ch')).toBe(false);
      expect(db.ref).toHaveBeenCalledWith('/settings/readAccess/pilot@lspl%2Ech');
    });

    it('is false for an entry that is not true', async () => {
      expect(await createRtdbReadAccessList({ db: () => spiedDb(DATA) }).isListed('other@lspl.ch')).toBe(false);
    });

    it.each([[null], [undefined], [''], ['guest'], ['a b@x.ch'], [42]])(
      'is false for %p without a read',
      async email => {
        const db = spiedDb(DATA);

        expect(await createRtdbReadAccessList({ db: () => db }).isListed(email)).toBe(false);
        expect(db.ref).not.toHaveBeenCalled();
      },
    );

    it('resolves the database on each call', async () => {
      const db = jest.fn(() => spiedDb(DATA));
      const list = createRtdbReadAccessList({ db });
      expect(db).not.toHaveBeenCalled();

      await list.isListed('max.muster@lspl.ch');
      expect(db).toHaveBeenCalledTimes(1);
    });

    it('uses the database of the Admin SDK by default', async () => {
      getDatabase.mockReturnValue(spiedDb(DATA));

      expect(await createRtdbReadAccessList().isListed('max.muster@lspl.ch')).toBe(true);
    });
  });
});
