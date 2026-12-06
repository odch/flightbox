/** @jest-environment node */
'use strict';

jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const { getDatabase } = require('firebase-admin/database');
const { createRtdbReadAccessStore, hasReadAccess } = require('./rtdbReadAccessStore');

// The values by path; a node without a value is null
function fakeDb(values = {}) {
  const nodes = {};
  const ref = jest.fn(path => {
    nodes[path] = nodes[path] || {
      once: jest.fn(async () => ({ val: () => (path in values ? values[path] : null) })),
      set: jest.fn(async () => undefined),
      remove: jest.fn(async () => undefined),
    };
    return nodes[path];
  });
  return { ref, nodes };
}

describe('functions', () => {
  describe('settings/adapters/rtdbReadAccessStore', () => {
    it('loads the stored list of /settings/readAccess', async () => {
      const list = { 'flugleiter@lspl%2Ech': true };
      const db = fakeDb({ '/settings/readAccess': list });

      expect(await createRtdbReadAccessStore({ db: () => db }).loadReadAccess()).toBe(list);
      expect(db.nodes['/settings/readAccess'].once).toHaveBeenCalledWith('value');
    });

    it('loads null without a list', async () => {
      expect(await createRtdbReadAccessStore({ db: () => fakeDb() }).loadReadAccess()).toBeNull();
    });

    it('grants read access under the key of the address', async () => {
      const db = fakeDb();

      await createRtdbReadAccessStore({ db: () => db }).grantReadAccess('max.muster@lspl.ch');

      expect(db.nodes['/settings/readAccess/max%2Emuster@lspl%2Ech'].set).toHaveBeenCalledWith(true);
    });

    it('revokes read access by removing the entry of the address', async () => {
      const db = fakeDb();

      await createRtdbReadAccessStore({ db: () => db }).revokeReadAccess('max.muster@lspl.ch');

      expect(db.nodes['/settings/readAccess/max%2Emuster@lspl%2Ech'].remove).toHaveBeenCalled();
    });

    it('uses the database of the Admin SDK by default', async () => {
      const db = fakeDb({ '/settings/readAccess': { 'a@x%2Ech': true } });
      getDatabase.mockReturnValue(db);

      expect(await createRtdbReadAccessStore().loadReadAccess()).toEqual({ 'a@x%2Ech': true });
    });

    describe('hasReadAccess', () => {
      const db = fakeDb({
        '/settings/readAccess/max%2Emuster@lspl%2Ech': true,
        '/settings/readAccess/other@lspl%2Ech': 'true',
      });

      it('is true for an address on the list, also written otherwise', async () => {
        expect(await hasReadAccess(db, 'max.muster@lspl.ch')).toBe(true);
        expect(await hasReadAccess(db, ' Max.Muster@LSPL.ch ')).toBe(true);
      });

      it('is false for other addresses and entries that are not true', async () => {
        expect(await hasReadAccess(db, 'pilot@lspl.ch')).toBe(false);
        expect(await hasReadAccess(db, 'other@lspl.ch')).toBe(false);
      });

      it('is false without a valid address, without reading', async () => {
        const empty = fakeDb();
        for (const email of [null, undefined, '', 'guest', 'a b@x.ch']) {
          expect(await hasReadAccess(empty, email)).toBe(false);
        }
        expect(empty.ref).not.toHaveBeenCalled();
      });
    });
  });
});
