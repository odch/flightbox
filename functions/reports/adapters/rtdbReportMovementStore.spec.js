'use strict';

const { createRtdbReportMovementStore } = require('./rtdbReportMovementStore');
const { createFakeRtdb } = require('../airstat/testing/fakeRtdb');
const { mulberry32 } = require('../airstat/testing/mulberry32');
const { loadMovementRange } = require('../airstat/loadAirstatData');
const { monthRange } = require('../airstat/zurichTime');

const RANGE = monthRange(2026, 3);
const BEFORE_START = '2026-02-28T22:59:59.999Z';
const AFTER_END = '2026-03-31T22:00:00.000Z';

const storeOn = data => {
  const fake = createFakeRtdb(data);
  return { fake, store: createRtdbReportMovementStore({ db: () => fake }) };
};

const KEY_CHARS = '-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz';
const pick = (random, list) => list[Math.floor(random() * list.length)];

// Movements around the month: many on the same instant (ties broken by
// key), some outside it, some without or with a number dateTime
function randomStore(seed) {
  const random = mulberry32(seed);
  const start = Date.parse(RANGE.startAt) - 6 * 3600 * 1000;
  const span = Date.parse(RANGE.endAt) - start + 12 * 3600 * 1000;
  const shared = Array.from({ length: 8 }, () => start + Math.floor(random() * span));
  const store = { departures: {}, arrivals: {} };
  for (let i = 0; i < 300; i++) {
    let key = '-N';
    for (let c = 0; c < 18; c++) {
      key += pick(random, KEY_CHARS);
    }
    const instant = random() < 0.5 ? pick(random, shared) : start + Math.floor(random() * span);
    const roll = random();
    const dateTime = roll < 0.05 ? undefined : roll < 0.1 ? instant : new Date(instant).toISOString();
    const movement = JSON.parse(JSON.stringify({
      dateTime, immatriculation: pick(random, ['HBKOF', 'HBXAB', undefined]), lastname: 'Muster',
    }));
    store[random() < 0.5 ? 'departures' : 'arrivals'][key] = movement;
  }
  return store;
}

describe('functions', () => {
  describe('reports/adapters/rtdbReportMovementStore', () => {
    it.each([
      ['no options', undefined],
      ['no database', {}],
      ['a database object instead of a function', { db: createFakeRtdb({}) }],
      ['a string', { db: 'getDatabase' }],
    ])('refuses to be created with %s', (_, options) => {
      expect(() => createRtdbReportMovementStore(options)).toThrow(TypeError);
    });

    it('does not touch the database before a read', () => {
      const db = jest.fn();
      createRtdbReportMovementStore({ db });
      expect(db).not.toHaveBeenCalled();
    });

    it.each([
      ['departures', '/departures'],
      ['arrivals', '/arrivals'],
    ])('reads the %s of the range ordered by dateTime, from their node only', async (type, path) => {
      const { fake, store } = storeOn({ departures: {}, arrivals: {} });

      await store.loadMovementsOfMonth(type, RANGE);

      expect(fake.calls).toEqual([
        { path, orderByChild: 'dateTime', startAt: RANGE.startAt, endAt: RANGE.endAt },
      ]);
    });

    it('answers key and stored value of each movement in query order, ties by key', async () => {
      const { store } = storeOn({
        departures: {
          '-Nc': { dateTime: '2026-03-14T10:00:00.000Z', immatriculation: 'HBC' },
          '-Na': { dateTime: '2026-03-14T10:00:00.000Z', immatriculation: 'HBA', paymentMethod: { method: 'cash' } },
          '-Nb': { dateTime: '2026-03-01T08:00:00.000Z', immatriculation: 'HBB' },
        },
        arrivals: { '-Nz': { dateTime: '2026-03-02T08:00:00.000Z' } },
      });

      expect(await store.loadMovementsOfMonth('departures', RANGE)).toEqual([
        { key: '-Nb', value: { dateTime: '2026-03-01T08:00:00.000Z', immatriculation: 'HBB' } },
        { key: '-Na', value: { dateTime: '2026-03-14T10:00:00.000Z', immatriculation: 'HBA', paymentMethod: { method: 'cash' } } },
        { key: '-Nc', value: { dateTime: '2026-03-14T10:00:00.000Z', immatriculation: 'HBC' } },
      ]);
    });

    it('includes both bounds and nothing outside them', async () => {
      const { store } = storeOn({
        arrivals: {
          '-Nbefore': { dateTime: BEFORE_START },
          '-Nfirst': { dateTime: RANGE.startAt },
          '-Nlast': { dateTime: RANGE.endAt },
          '-Nafter': { dateTime: AFTER_END },
        },
      });

      expect((await store.loadMovementsOfMonth('arrivals', RANGE)).map(entry => entry.key))
        .toEqual(['-Nfirst', '-Nlast']);
    });

    it('leaves out movements without a dateTime or with a number dateTime', async () => {
      const { store } = storeOn({
        arrivals: {
          '-Nnone': { immatriculation: 'HBKOF' },
          '-Nnumber': { dateTime: Date.parse('2026-03-14T10:00:00.000Z') },
          '-Nok': { dateTime: '2026-03-14T10:00:00.000Z' },
        },
      });

      expect((await store.loadMovementsOfMonth('arrivals', RANGE)).map(entry => entry.key)).toEqual(['-Nok']);
    });

    it('answers no movements for an empty or missing node', async () => {
      expect(await storeOn({ departures: {} }).store.loadMovementsOfMonth('departures', RANGE)).toEqual([]);
      expect(await storeOn({}).store.loadMovementsOfMonth('arrivals', RANGE)).toEqual([]);
    });

    // DataSnapshot.forEach stops at a callback that returns a truthy value
    // (e.g. the new length that push returns)
    it('reads every movement of the range, not only the first', async () => {
      const { store } = storeOn({
        departures: {
          '-N1': { dateTime: '2026-03-02T08:00:00.000Z' },
          '-N2': { dateTime: '2026-03-03T08:00:00.000Z' },
          '-N3': { dateTime: '2026-03-04T08:00:00.000Z' },
        },
      });

      expect((await store.loadMovementsOfMonth('departures', RANGE)).map(entry => entry.key))
        .toEqual(['-N1', '-N2', '-N3']);
    });

    it.each([1, 2, 3, 4, 5])('reads what the API-key airstat report reads (seed %i)', async seed => {
      const data = randomStore(seed);
      const engine = await loadMovementRange(createFakeRtdb(data), RANGE);

      for (const type of ['departures', 'arrivals']) {
        const { store } = storeOn(data);
        const expected = engine.filter(entry => entry.list === type).map(({ key, value }) => ({ key, value }));
        expect(expected.length).toBeGreaterThan(20);
        expect(await store.loadMovementsOfMonth(type, RANGE)).toEqual(expected);
      }
    });

    it('rejects when the database fails', async () => {
      const failure = new Error('database down');
      const store = createRtdbReportMovementStore({
        db: () => ({ ref: () => ({ orderByChild: () => ({ startAt: () => ({ endAt: () => ({
          once: () => Promise.reject(failure),
        }) }) }) }) }),
      });

      await expect(store.loadMovementsOfMonth('arrivals', RANGE)).rejects.toBe(failure);
    });

    it.each([
      ['movements'],
      ['__proto__'],
      ['constructor'],
      ['toString'],
      ['/departures'],
      ['departures/-Nabc'],
      ['Departures'],
      [''],
      [undefined],
      [null],
      [['departures']],
    ])('reads nothing for the type %j', async type => {
      const { fake, store } = storeOn({ departures: {}, arrivals: {} });

      await expect(store.loadMovementsOfMonth(type, RANGE)).rejects.toThrow(TypeError);
      expect(fake.calls).toEqual([]);
    });

    it.each([
      ['no range', undefined],
      ['null', null],
      ['an array', [RANGE.startAt, RANGE.endAt]],
      ['a range without start', { endAt: RANGE.endAt }],
      ['a range without end', { startAt: RANGE.startAt }],
      ['number bounds', { startAt: Date.parse(RANGE.startAt), endAt: Date.parse(RANGE.endAt) }],
      ['date-only bounds', { startAt: '2026-03-01', endAt: '2026-03-31' }],
      ['a date-only start', { startAt: '2026-10-01', endAt: RANGE.endAt }],
      ['bounds without milliseconds', { startAt: '2026-02-28T23:00:00Z', endAt: '2026-03-31T21:59:59Z' }],
      ['a start after the end', { startAt: RANGE.endAt, endAt: RANGE.startAt }],
      ['bounds of another type', { startAt: { toString: () => RANGE.startAt }, endAt: RANGE.endAt }],
    ])('reads nothing for %s', async (_, range) => {
      const { fake, store } = storeOn({ departures: {}, arrivals: {} });

      await expect(store.loadMovementsOfMonth('departures', range)).rejects.toThrow(TypeError);
      expect(fake.calls).toEqual([]);
    });

    it('reads a range of a single instant', async () => {
      const { store } = storeOn({ arrivals: { '-N1': { dateTime: RANGE.startAt } } });

      expect(await store.loadMovementsOfMonth('arrivals', { startAt: RANGE.startAt, endAt: RANGE.startAt }))
        .toEqual([{ key: '-N1', value: { dateTime: RANGE.startAt } }]);
    });
  });
});
