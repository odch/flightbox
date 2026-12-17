/** @jest-environment node */
'use strict';

jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const { getDatabase } = require('firebase-admin/database');
const { createRtdbStatusStore } = require('./rtdbStatusStore');

function fakeDb(value = null) {
  const query = {
    orderByChild: jest.fn(() => query),
    limitToLast: jest.fn(() => query),
    once: jest.fn(async () => ({ val: () => value })),
  };
  const pushed = { key: '-NEW', set: jest.fn(async () => undefined) };
  return {
    query,
    pushed,
    ref: jest.fn(() => ({ ...query, push: jest.fn(() => pushed) })),
  };
}

describe('functions', () => {
  describe('aerodromeStatus/adapters/rtdbStatusStore', () => {
    it('loads the newest changes of /status by time', async () => {
      const db = fakeDb({ '-A1': { status: 'open', timestamp: 1 } });

      expect(await createRtdbStatusStore({ db: () => db }).latest(10)).toEqual({ '-A1': { status: 'open', timestamp: 1 } });
      expect(db.ref).toHaveBeenCalledWith('/status');
      expect(db.query.orderByChild).toHaveBeenCalledWith('timestamp');
      expect(db.query.limitToLast).toHaveBeenCalledWith(10);
    });

    it('pushes a change and answers its key', async () => {
      const db = fakeDb();

      expect(await createRtdbStatusStore({ db: () => db }).add({ status: 'closed' })).toBe('-NEW');
      expect(db.ref).toHaveBeenCalledWith('/status');
      expect(db.pushed.set).toHaveBeenCalledWith({ status: 'closed' });
    });

    it('uses the database of the Admin SDK by default', async () => {
      getDatabase.mockReturnValue(fakeDb(null));
      expect(await createRtdbStatusStore().latest(1)).toBeNull();
    });
  });
});
