/** @jest-environment node */
'use strict';

jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const { getDatabase } = require('firebase-admin/database');
const { createRtdbAuthors } = require('./rtdbAuthors');

function fakeDb(values = {}) {
  return {
    ref: jest.fn(path => ({ once: jest.fn(async () => ({ val: () => values[path] ?? null })) })),
  };
}

describe('functions', () => {
  describe('aerodromeStatus/adapters/rtdbAuthors', () => {
    it('reads the name of the profile, and only it', async () => {
      const db = fakeDb({ '/profiles/admin-uid/firstname': 'Erika', '/profiles/admin-uid/lastname': 'Muster' });

      expect(await createRtdbAuthors({ db: () => db }).nameOf('admin-uid')).toEqual({ firstname: 'Erika', lastname: 'Muster' });
      expect(db.ref.mock.calls.map(([path]) => path).sort()).toEqual([
        '/profiles/admin-uid/firstname',
        '/profiles/admin-uid/lastname',
      ]);
    });

    it('answers a part of the name, and null without a name', async () => {
      const db = fakeDb({ '/profiles/admin-uid/lastname': 'Muster' });
      const authors = createRtdbAuthors({ db: () => db });

      expect(await authors.nameOf('admin-uid')).toEqual({ firstname: null, lastname: 'Muster' });
      expect(await authors.nameOf('other-uid')).toBeNull();
    });

    it.each([[''], ['a/b'], ['a.b'], [undefined], [7]])('reads nothing for the uid %p', async uid => {
      const db = fakeDb();
      expect(await createRtdbAuthors({ db: () => db }).nameOf(uid)).toBeNull();
      expect(db.ref).not.toHaveBeenCalled();
    });

    it('uses the database of the Admin SDK by default', async () => {
      getDatabase.mockReturnValue(fakeDb({ '/profiles/u/firstname': 'Erika' }));
      expect(await createRtdbAuthors().nameOf('u')).toEqual({ firstname: 'Erika', lastname: null });
    });
  });
});
