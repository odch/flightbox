/** @jest-environment node */
'use strict';

jest.mock('firebase-admin/app', () => ({ getApp: jest.fn() }));
jest.mock('firebase-admin/database', () => ({
  getDatabase: jest.fn(),
  ServerValue: { increment: jest.fn(delta => ({ '.sv': { increment: delta } })) },
}));

const { getDatabase, ServerValue } = require('firebase-admin/database');
const { createRtdbMovementChangeMarker } = require('./rtdbMovementChangeMarker');
const { recordingDb } = require('./testing/recordingDb');

describe('functions', () => {
  describe('movements/adapters/rtdbMovementChangeMarker', () => {
    describe('read', () => {
      it.each([
        [5, 5],
        [0, 0],
        [9007199254740991, 9007199254740991],
        [null, 0],
        ['5', 0],
        [-1, 0],
        [1.5, 0],
        [9007199254740992, 0],
        [NaN, 0],
        [{ value: 5 }, 0],
        [true, 0],
      ])('reads %j as %j', async (stored, version) => {
        const fake = recordingDb(() => stored);
        const marker = createRtdbMovementChangeMarker({ db: () => fake.db });

        expect(await marker.read()).toBe(version);
        expect(fake.queries).toEqual([{ path: 'movementChanges/version', chain: [], event: 'value' }]);
      });

      it('fails when the read fails', async () => {
        const fake = recordingDb(() => { throw new Error('unavailable'); });
        const marker = createRtdbMovementChangeMarker({ db: () => fake.db });

        await expect(marker.read()).rejects.toThrow('unavailable');
      });
    });

    describe('bump', () => {
      it('increments the version on the server, without reading it', async () => {
        const fake = recordingDb(() => 41);
        const marker = createRtdbMovementChangeMarker({ db: () => fake.db });

        await expect(marker.bump()).resolves.toBeUndefined();

        expect(ServerValue.increment).toHaveBeenCalledWith(1);
        expect(fake.writes).toEqual([{ path: 'movementChanges/version', method: 'set', value: { '.sv': { increment: 1 } } }]);
        expect(fake.queries).toEqual([]);
      });

      it('fails when the write fails', async () => {
        const db = { ref: () => ({ set: async () => { throw new Error('denied'); } }) };
        const marker = createRtdbMovementChangeMarker({ db: () => db });

        await expect(marker.bump()).rejects.toThrow('denied');
      });
    });

    it('reaches the database only when used, through getDatabase by default', async () => {
      const fake = recordingDb(() => 3);
      getDatabase.mockReturnValue(fake.db);

      const marker = createRtdbMovementChangeMarker();
      expect(getDatabase).not.toHaveBeenCalled();

      expect(await marker.read()).toBe(3);
      expect(getDatabase).toHaveBeenCalled();
    });
  });
});
