/** @jest-environment node */
'use strict';

const { createRtdbDetectionMovementStore } = require('./rtdbDetectionMovementStore');
const { createFakeDb } = require('../testing/fakeDb');

// Synthetic data only.
const at = day => `2026-07-${String(day).padStart(2, '0')}T08:00:00.000Z`;

// Twelve departures of HBXYZ on twelve days, one of HBABC; keys in the
// order of their time.
function stored() {
  const departures = {};
  for (let day = 1; day <= 12; day += 1) {
    departures[`-Nd${String(day).padStart(2, '0')}`] = {
      dateTime: at(day), immatriculation: 'HBXYZ', email: `p${day}@example.ch`, phone: '+41790000000',
    };
  }
  departures['-Nabc'] = { dateTime: at(5), immatriculation: 'HBABC' };
  return {
    departures,
    arrivals: {
      '-Na1': { dateTime: '2026-07-13T21:59:59.999Z', immatriculation: 'HBXYZ' },
      '-Na2': { dateTime: '2026-07-13T22:00:00.000Z', immatriculation: 'HBXYZ' },
      '-Na3': { dateTime: '2026-07-14T21:59:59.999Z', immatriculation: 'HBTST1' },
      '-Na4': { dateTime: '2026-07-14T22:00:00.000Z', immatriculation: 'HBXYZ' },
    },
  };
}

const WINDOW = { startAt: '2026-07-13T22:00:00.000Z', endAt: '2026-07-14T21:59:59.999Z' };

// Sync throws and rejections alike.
const attempt = fn => Promise.resolve().then(fn);

describe('functions', () => {
  describe('movementDetections/adapters/rtdbDetectionMovementStore', () => {
    let db;
    let store;

    beforeEach(() => {
      db = createFakeDb(stored());
      store = createRtdbDetectionMovementStore(db);
    });

    describe('loadRecentByRegistration', () => {
      it('queries the newest ten movements of the registration by its index', async () => {
        const movements = await store.loadRecentByRegistration('departure', 'HBXYZ');
        expect(db.log.queries).toEqual([
          { path: '/departures', orderBy: 'immatriculation', equalTo: 'HBXYZ', limitToLast: 10 },
        ]);
        expect(db.log.reads).toEqual([]);
        expect(movements).toHaveLength(10);
        expect(movements.map(m => m.dateTime).sort()).toEqual(
          Array.from({ length: 10 }, (_, i) => at(i + 3)));
        expect(movements.every(m => m.immatriculation === 'HBXYZ')).toBe(true);
      });

      it('queries the arrivals for type arrival', async () => {
        await store.loadRecentByRegistration('arrival', 'HBXYZ');
        expect(db.log.queries).toEqual([
          { path: '/arrivals', orderBy: 'immatriculation', equalTo: 'HBXYZ', limitToLast: 10 },
        ]);
      });

      it('answers an empty list without movements', async () => {
        expect(await store.loadRecentByRegistration('departure', 'HBNONE')).toEqual([]);
      });

      it('takes a normalized registration of the full 20 characters', async () => {
        const registration = 'A'.repeat(20);
        expect(await store.loadRecentByRegistration('arrival', registration)).toEqual([]);
        expect(db.log.queries).toEqual([
          { path: '/arrivals', orderBy: 'immatriculation', equalTo: registration, limitToLast: 10 },
        ]);
      });

      it.each([['HB-XYZ'], ['hbxyz'], [''], ['A'.repeat(21)], ['HB/X'], [undefined], [['HBXYZ']]])(
        'refuses the registration %p before any query', async registration => {
          await expect(attempt(() => store.loadRecentByRegistration('departure', registration))).rejects.toThrow(TypeError);
          expect(db.log.queries).toEqual([]);
          expect(db.log.reads).toEqual([]);
        });

      it.each([['flight'], ['departures'], [''], [undefined], ['__proto__']])(
        'refuses the type %p before any query', async type => {
          await expect(attempt(() => store.loadRecentByRegistration(type, 'HBXYZ'))).rejects.toThrow(TypeError);
          expect(db.log.queries).toEqual([]);
        });
    });

    describe('loadMovementsOfDay', () => {
      it('queries the window on dateTime and answers the entries in query order', async () => {
        const entries = await store.loadMovementsOfDay('arrival', WINDOW);
        expect(db.log.queries).toEqual([
          { path: '/arrivals', orderBy: 'dateTime', startAt: WINDOW.startAt, endAt: WINDOW.endAt },
        ]);
        expect(entries).toEqual([
          ['-Na2', { dateTime: '2026-07-13T22:00:00.000Z', immatriculation: 'HBXYZ' }],
          ['-Na3', { dateTime: '2026-07-14T21:59:59.999Z', immatriculation: 'HBTST1' }],
        ]);
      });

      it('queries the departures for type departure', async () => {
        const entries = await store.loadMovementsOfDay('departure', { startAt: at(5), endAt: at(6) });
        expect(db.log.queries).toEqual([{ path: '/departures', orderBy: 'dateTime', startAt: at(5), endAt: at(6) }]);
        expect(entries.map(([key]) => key)).toEqual(['-Nabc', '-Nd05', '-Nd06']);
      });

      it('answers an empty list for a day without movements', async () => {
        expect(await store.loadMovementsOfDay('arrival', { startAt: at(20), endAt: at(21) })).toEqual([]);
      });

      it.each([
        ['an end before the start', { startAt: WINDOW.endAt, endAt: WINDOW.startAt }],
        ['a date only', { startAt: '2026-07-14', endAt: WINDOW.endAt }],
        ['a number', { startAt: 0, endAt: WINDOW.endAt }],
        ['a missing end', { startAt: WINDOW.startAt }],
        ['no window', undefined],
      ])('refuses %s before any query', async (label, window) => {
        await expect(attempt(() => store.loadMovementsOfDay('arrival', window))).rejects.toThrow(TypeError);
        expect(db.log.queries).toEqual([]);
      });

      it('refuses an unknown type before any query', async () => {
        await expect(attempt(() => store.loadMovementsOfDay('flight', WINDOW))).rejects.toThrow(TypeError);
        expect(db.log.queries).toEqual([]);
      });
    });

    it('never writes', async () => {
      await store.loadRecentByRegistration('departure', 'HBXYZ');
      await store.loadMovementsOfDay('arrival', WINDOW);
      expect(db.log.writes).toEqual([]);
    });
  });
});
