/** @jest-environment node */
'use strict';

const { dayWindowOf, toLinkCandidates, compareCandidates, candidatesOfDay } = require('./linkCandidates');

// Synthetic data only.
const DATE = '2026-07-14'; // CEST, UTC+2

describe('functions', () => {
  describe('movementDetections/domain/linkCandidates', () => {
    describe('dayWindowOf', () => {
      it('spans the Zurich day of a summer date', () => {
        expect(dayWindowOf(DATE)).toEqual({
          startAt: '2026-07-13T22:00:00.000Z', endAt: '2026-07-14T21:59:59.999Z',
        });
      });

      it('spans 23 hours on the day summer time starts', () => {
        expect(dayWindowOf('2026-03-29')).toEqual({
          startAt: '2026-03-28T23:00:00.000Z', endAt: '2026-03-29T21:59:59.999Z',
        });
      });

      it('spans 25 hours on the day summer time ends', () => {
        expect(dayWindowOf('2026-10-25')).toEqual({
          startAt: '2026-10-24T22:00:00.000Z', endAt: '2026-10-25T22:59:59.999Z',
        });
      });

      it.each([['2026-02-30'], ['1999-12-31'], ['x'], [undefined]])('throws for %p', date => {
        expect(() => dayWindowOf(date)).toThrow(RangeError);
      });
    });

    describe('toLinkCandidates', () => {
      it('projects the fields the link dialog shows, per type', () => {
        const departures = [
          ['dep1', {
            dateTime: '2026-07-14T09:30:00.000Z', immatriculation: 'HBXYZ', runway: '30', departureRoute: 'W',
            arrivalRoute: 'N', negativeTimestamp: -1, firstname: 'Erika', lastname: 'Muster',
            email: 'pilot@example.ch', phone: '+41790000000', landingCount: 1,
          }],
        ];
        const arrivals = [
          ['arr1', {
            dateTime: '2026-07-14T08:00:00.000Z', immatriculation: 'HBTST1', arrivalRoute: 'circuits',
            departureRoute: 'W', landingCount: 3, email: 'pilot@example.ch',
          }],
        ];
        expect(toLinkCandidates(departures, 'departure', DATE)).toEqual([
          { type: 'departure', key: 'dep1', time: '11:30', immatriculation: 'HBXYZ', runway: '30', route: 'W', landingCount: 1 },
        ]);
        expect(toLinkCandidates(arrivals, 'arrival', DATE)).toEqual([
          { type: 'arrival', key: 'arr1', time: '10:00', immatriculation: 'HBTST1', route: 'circuits', landingCount: 3 },
        ]);
      });

      it('answers an empty registration and leaves empty or mistyped optional fields out', () => {
        expect(toLinkCandidates([
          ['a1', { dateTime: '2026-07-14T08:00:00.000Z', runway: '', arrivalRoute: '', landingCount: '3' }],
          ['a2', { dateTime: '2026-07-14T08:01:00.000Z', immatriculation: 42, runway: 30, arrivalRoute: ['W'] }],
        ], 'arrival', DATE)).toEqual([
          { type: 'arrival', key: 'a1', time: '10:00', immatriculation: '' },
          { type: 'arrival', key: 'a2', time: '10:01', immatriculation: '' },
        ]);
      });

      it('takes no route of the other type', () => {
        expect(toLinkCandidates([['a1', { dateTime: '2026-07-14T08:00:00.000Z', departureRoute: 'W' }]], 'arrival', DATE))
          .toEqual([{ type: 'arrival', key: 'a1', time: '10:00', immatriculation: '' }]);
      });

      it.each([
        ['anonymized', ['k', { dateTime: '2026-07-14T08:00:00.000Z', anonymized: true }]],
        ['without dateTime', ['k', { immatriculation: 'HBXYZ' }]],
        ['with a malformed dateTime', ['k', { dateTime: '2026-07-14 10:00' }]],
        ['with a dateTime without milliseconds', ['k', { dateTime: '2026-07-14T08:00:00Z' }]],
        ['of the next local day', ['k', { dateTime: '2026-07-14T22:00:00.000Z' }]],
        ['of the previous local day', ['k', { dateTime: '2026-07-13T21:59:59.999Z' }]],
        ['with a key the link action refuses', ['a.b', { dateTime: '2026-07-14T08:00:00.000Z' }]],
        ['with a key that is too long', ['k'.repeat(65), { dateTime: '2026-07-14T08:00:00.000Z' }]],
        ['that is no object', ['k', 'x']],
        ['that is null', ['k', null]],
      ])('skips a movement %s', (label, entry) => {
        expect(toLinkCandidates([entry, ['ok', { dateTime: '2026-07-14T08:00:00.000Z' }]], 'departure', DATE))
          .toEqual([{ type: 'departure', key: 'ok', time: '10:00', immatriculation: '' }]);
      });

      it('keeps the first and the last instant of the local day', () => {
        expect(toLinkCandidates([
          ['first', { dateTime: '2026-07-13T22:00:00.000Z' }],
          ['last', { dateTime: '2026-07-14T21:59:59.999Z' }],
        ], 'departure', DATE).map(c => [c.key, c.time])).toEqual([['first', '00:00'], ['last', '23:59']]);
      });
    });

    describe('compareCandidates', () => {
      const c = (time, type, key) => ({ type, key, time, immatriculation: '' });

      it('sorts by time, then type, then key by code point', () => {
        const list = [
          c('11:30', 'departure', 'dep1'),
          c('10:00', 'departure', '_a'),
          c('10:00', 'departure', '-Nb'),
          c('10:00', 'arrival', 'z'),
          c('10:00', 'departure', '-Na'),
          c('09:59', 'departure', 'x'),
        ];
        expect([...list].sort(compareCandidates).map(x => `${x.time} ${x.type} ${x.key}`)).toEqual([
          '09:59 departure x',
          '10:00 arrival z',
          '10:00 departure -Na',
          '10:00 departure -Nb',
          '10:00 departure _a',
          '11:30 departure dep1',
        ]);
      });

      it('orders upper case before lower case (code points, not the locale)', () => {
        expect(compareCandidates(c('10:00', 'arrival', 'B'), c('10:00', 'arrival', 'a'))).toBeLessThan(0);
        expect(compareCandidates(c('10:00', 'arrival', 'a'), c('10:00', 'arrival', 'B'))).toBeGreaterThan(0);
        expect(compareCandidates(c('10:00', 'arrival', 'a'), c('10:00', 'arrival', 'a'))).toBe(0);
      });
    });

    describe('candidatesOfDay', () => {
      it('maps both types and sorts them together', () => {
        expect(candidatesOfDay({
          departures: [
            ['dep1', { dateTime: '2026-07-14T09:30:00.000Z', immatriculation: 'HBXYZ', runway: '30', departureRoute: 'W' }],
            ['depAnon', { dateTime: '2026-07-14T07:00:00.000Z', anonymized: true }],
          ],
          arrivals: [
            ['arr1', { dateTime: '2026-07-14T08:00:00.000Z', immatriculation: 'HBTST1', arrivalRoute: 'circuits', landingCount: 3 }],
          ],
          date: DATE,
        })).toEqual([
          { type: 'arrival', key: 'arr1', time: '10:00', immatriculation: 'HBTST1', route: 'circuits', landingCount: 3 },
          { type: 'departure', key: 'dep1', time: '11:30', immatriculation: 'HBXYZ', runway: '30', route: 'W' },
        ]);
      });

      it('answers an empty list for an empty day', () => {
        expect(candidatesOfDay({ departures: [], arrivals: [], date: DATE })).toEqual([]);
      });
    });
  });
});
