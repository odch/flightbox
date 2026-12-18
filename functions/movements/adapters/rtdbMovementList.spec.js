/** @jest-environment node */
'use strict';

jest.mock('firebase-admin/app', () => ({ getApp: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const { getDatabase } = require('firebase-admin/database');
const { createRtdbMovementList } = require('./rtdbMovementList');
const { recordingDb, children, chainOf } = require('./testing/recordingDb');
const { toOrderKey } = require('../domain/orderKey');

const MAX = 8999999999999;
const OWNER = 'pilot@example.com';

// Runs a call that may throw at once or reject.
const attempt = fn => (async () => fn())();

function setup(answer) {
  const fake = recordingDb(answer);
  return { fake, store: createRtdbMovementList({ db: () => fake.db }) };
}

const onlyQuery = fake => {
  expect(fake.queries).toHaveLength(1);
  const [entry] = fake.queries;
  expect(entry.event).toBe('value');
  return { path: entry.path, ...chainOf(entry) };
};

describe('functions', () => {
  describe('movements/adapters/rtdbMovementList', () => {
    it('reaches the database only when queried, through getDatabase by default', async () => {
      const fake = recordingDb(() => children([]));
      getDatabase.mockReturnValue(fake.db);

      const store = createRtdbMovementList();
      expect(getDatabase).not.toHaveBeenCalled();

      await store.newest('departure', { owner: null, beforeMs: null, limit: 1 });
      expect(getDatabase).toHaveBeenCalled();
      expect(fake.queries).toHaveLength(1);
    });

    describe('all movements (by negativeTimestamp)', () => {
      it('reads the newest from the latest time on', async () => {
        const { fake, store } = setup(() => children([]));

        await store.newest('departure', { owner: null, beforeMs: null, limit: 21 });

        expect(onlyQuery(fake)).toEqual({
          path: 'departures',
          orderByChild: ['negativeTimestamp'],
          startAt: [-MAX],
          endAt: [0],
          limitToFirst: [21],
        });
      });

      it('reads the newest older than before', async () => {
        const { fake, store } = setup(() => children([]));

        await store.newest('arrival', { owner: null, beforeMs: 1734426000000, limit: 5 });

        expect(onlyQuery(fake)).toEqual({
          path: 'arrivals',
          orderByChild: ['negativeTimestamp'],
          startAfter: [-1734426000000],
          endAt: [0],
          limitToFirst: [5],
        });
      });

      it('continues after the last returned row, keeping the end bound', async () => {
        const { fake, store } = setup(() => children([]));

        await store.newest('departure', {
          owner: null, beforeMs: 1734426000000, limit: 3, after: { value: -1734425000000.5, key: '-Nk1' },
        });

        expect(onlyQuery(fake)).toEqual({
          path: 'departures',
          orderByChild: ['negativeTimestamp'],
          startAfter: [-1734425000000.5, '-Nk1'],
          endAt: [0],
          limitToFirst: [3],
        });
      });

      it('reads a span, up to the latest time without to', async () => {
        const { fake, store } = setup(() => children([]));

        await store.between('departure', { owner: null, fromMs: 1000, toMs: 2000, limit: 1001 });
        await store.between('arrival', { owner: null, fromMs: 5, toMs: null, limit: 4 });

        expect(fake.queries.map(entry => ({ path: entry.path, ...chainOf(entry) }))).toEqual([
          { path: 'departures', orderByChild: ['negativeTimestamp'], startAt: [-2000], endAt: [-1000], limitToFirst: [1001] },
          { path: 'arrivals', orderByChild: ['negativeTimestamp'], startAt: [-MAX], endAt: [-5], limitToFirst: [4] },
        ]);
      });

      it('continues a span after the last returned row', async () => {
        const { fake, store } = setup(() => children([]));

        await store.between('departure', { owner: null, fromMs: 1000, toMs: 2000, limit: 2, after: { value: -1500, key: 'k' } });

        expect(onlyQuery(fake)).toEqual({
          path: 'departures', orderByChild: ['negativeTimestamp'], startAfter: [-1500, 'k'], endAt: [-1000], limitToFirst: [2],
        });
      });

      it('reads the rows at one time', async () => {
        const { fake, store } = setup(() => children([]));

        await store.at('arrival', { owner: null, ms: 9, limit: 1000 });

        expect(onlyQuery(fake)).toEqual({
          path: 'arrivals', orderByChild: ['negativeTimestamp'], equalTo: [-9], limitToFirst: [1000],
        });
      });
    });

    describe('own movements (by createdBy_orderKey)', () => {
      it('reads the newest of the owner', async () => {
        const { fake, store } = setup(() => children([]));

        await store.newest('departure', { owner: OWNER, beforeMs: null, limit: 21 });

        expect(onlyQuery(fake)).toEqual({
          path: 'departures',
          orderByChild: ['createdBy_orderKey'],
          startAt: [`${OWNER}_`],
          endAt: [`${OWNER}_\uf8ff`],
          limitToFirst: [21],
        });
      });

      it('reads the owner\'s newest older than before', async () => {
        const { fake, store } = setup(() => children([]));

        await store.newest('arrival', { owner: OWNER, beforeMs: 1734426000000, limit: 21 });

        expect(onlyQuery(fake)).toEqual({
          path: 'arrivals',
          orderByChild: ['createdBy_orderKey'],
          startAfter: [toOrderKey(OWNER, -1734426000000)],
          endAt: [`${OWNER}_\uf8ff`],
          limitToFirst: [21],
        });
      });

      it('continues after the last returned row', async () => {
        const { fake, store } = setup(() => children([]));
        const value = toOrderKey(OWNER, -1734426000000);

        await store.newest('arrival', { owner: OWNER, beforeMs: null, limit: 2, after: { value, key: 'i3' } });

        expect(onlyQuery(fake)).toEqual({
          path: 'arrivals',
          orderByChild: ['createdBy_orderKey'],
          startAfter: [value, 'i3'],
          endAt: [`${OWNER}_\uf8ff`],
          limitToFirst: [2],
        });
      });

      it('reads a span of the owner', async () => {
        const { fake, store } = setup(() => children([]));

        await store.between('departure', { owner: OWNER, fromMs: 1000, toMs: 2000, limit: 7 });
        await store.between('departure', { owner: OWNER, fromMs: 1000, toMs: null, limit: 7 });

        expect(fake.queries.map(entry => chainOf(entry))).toEqual([
          {
            orderByChild: ['createdBy_orderKey'],
            startAt: [toOrderKey(OWNER, -2000)],
            endAt: [toOrderKey(OWNER, -1000)],
            limitToFirst: [7],
          },
          {
            orderByChild: ['createdBy_orderKey'],
            startAt: [`${OWNER}_`],
            endAt: [toOrderKey(OWNER, -1000)],
            limitToFirst: [7],
          },
        ]);
      });

      it('continues a span of the owner', async () => {
        const { fake, store } = setup(() => children([]));
        const value = toOrderKey(OWNER, -1500);

        await store.between('departure', { owner: OWNER, fromMs: 1000, toMs: 2000, limit: 2, after: { value, key: 'k' } });

        expect(onlyQuery(fake)).toEqual({
          path: 'departures',
          orderByChild: ['createdBy_orderKey'],
          startAfter: [value, 'k'],
          endAt: [toOrderKey(OWNER, -1000)],
          limitToFirst: [2],
        });
      });

      it('reads the owner\'s rows at one time', async () => {
        const { fake, store } = setup(() => children([]));

        await store.at('departure', { owner: OWNER, ms: 9, limit: 1000 });

        expect(onlyQuery(fake)).toEqual({
          path: 'departures', orderByChild: ['createdBy_orderKey'], equalTo: [toOrderKey(OWNER, -9)], limitToFirst: [1000],
        });
      });
    });

    describe('answers', () => {
      it('gives the rows with a valid key and an object value, and counts every child', async () => {
        const k1 = { negativeTimestamp: -30, dateTime: 'a' };
        const k4 = { negativeTimestamp: -10, dateTime: 'b' };
        const { store } = setup(() => children([
          ['k1', k1], ['bad key', { negativeTimestamp: -25 }], ['k3', 'a string'], ['k5', [1, 2]], ['k4', k4],
        ]));

        expect(await store.newest('departure', { owner: null, beforeMs: null, limit: 5 })).toEqual({
          rows: [['k1', k1], ['k4', k4]],
          count: 5,
          last: { value: -10, key: 'k4' },
        });
      });

      it('takes the last child for the continuation, also when it is not listed', async () => {
        const k1 = { negativeTimestamp: -30, dateTime: 'a' };
        const { store } = setup(() => children([['k1', k1], ['bad key', { negativeTimestamp: -25.5 }]]));

        expect(await store.newest('departure', { owner: null, beforeMs: null, limit: 2 })).toEqual({
          rows: [['k1', k1]],
          count: 2,
          last: { value: -25.5, key: 'bad key' },
        });
      });

      it('takes the order key as the value of the last child of an owner\'s query', async () => {
        const own = { negativeTimestamp: -30, createdBy: OWNER, createdBy_orderKey: toOrderKey(OWNER, -30) };
        const { store } = setup(() => children([['k1', own]]));

        expect(await store.newest('arrival', { owner: OWNER, beforeMs: null, limit: 2 })).toEqual({
          rows: [['k1', own]],
          count: 1,
          last: { value: toOrderKey(OWNER, -30), key: 'k1' },
        });
      });

      it('gives no last row for no children', async () => {
        const { store } = setup(() => children([]));

        expect(await store.at('departure', { owner: null, ms: 9, limit: 1000 })).toEqual({ rows: [], count: 0, last: null });
      });

      it('fails when the query fails', async () => {
        const { store } = setup(() => { throw new Error('unavailable'); });

        await expect(store.newest('departure', { owner: null, beforeMs: null, limit: 1 })).rejects.toThrow('unavailable');
      });
    });

    describe('validation', () => {
      it.each([
        ['empty', ''],
        ['of 255 characters', `${'a'.repeat(243)}@example.com`],
        ['with a control character', 'pilot\n@example.com'],
        ['with a NUL', 'pilot\u0000@example.com'],
        ['not a string', 5],
        ['undefined', undefined],
      ])('refuses an owner %s without querying', async (_, owner) => {
        const { fake, store } = setup(() => children([]));

        await expect(attempt(() => store.newest('departure', { owner, beforeMs: null, limit: 1 }))).rejects.toThrow(TypeError);
        await expect(attempt(() => store.between('departure', { owner, fromMs: 0, toMs: null, limit: 1 }))).rejects.toThrow(TypeError);
        await expect(attempt(() => store.at('departure', { owner, ms: 1, limit: 1 }))).rejects.toThrow(TypeError);
        expect(fake.queries).toEqual([]);
      });

      it('takes an owner of 254 characters', async () => {
        const { fake, store } = setup(() => children([]));
        const owner = `${'a'.repeat(242)}@example.com`;

        await store.newest('departure', { owner, beforeMs: null, limit: 1 });

        expect(chainOf(fake.queries[0]).startAt).toEqual([`${owner}_`]);
      });

      it.each([
        ['a string value', { value: '-5', key: 'k' }],
        ['a value above 0', { value: 1, key: 'k' }],
        ['a value below the latest time', { value: -(MAX + 1), key: 'k' }],
        ['NaN', { value: NaN, key: 'k' }],
        ['an infinite value', { value: -Infinity, key: 'k' }],
        ['an empty key', { value: -5, key: '' }],
        ['a key of 769 characters', { value: -5, key: 'k'.repeat(769) }],
        ['a key that is no string', { value: -5, key: 5 }],
        ['no object', 'k'],
        ['null', null],
      ])('refuses a continuation of all movements with %s', async (_, after) => {
        const { fake, store } = setup(() => children([]));

        await expect(attempt(() => store.newest('departure', { owner: null, beforeMs: null, limit: 1, after })))
          .rejects.toThrow(TypeError);
        await expect(attempt(() => store.between('departure', { owner: null, fromMs: 0, toMs: null, limit: 1, after })))
          .rejects.toThrow(TypeError);
        expect(fake.queries).toEqual([]);
      });

      it('takes a continuation of all movements at the bounds', async () => {
        const { fake, store } = setup(() => children([]));

        await store.newest('departure', { owner: null, beforeMs: null, limit: 1, after: { value: 0, key: 'k'.repeat(768) } });
        await store.newest('departure', { owner: null, beforeMs: null, limit: 1, after: { value: -MAX, key: 'bad key' } });

        expect(fake.queries).toHaveLength(2);
      });

      it.each([
        ['a value of another owner', { value: toOrderKey('other@example.com', -5), key: 'k' }],
        ['the owner without the separator', { value: OWNER, key: 'k' }],
        ['a number', { value: -5, key: 'k' }],
        ['an empty key', { value: toOrderKey(OWNER, -5), key: '' }],
      ])('refuses a continuation of an owner\'s movements with %s', async (_, after) => {
        const { fake, store } = setup(() => children([]));

        await expect(attempt(() => store.newest('departure', { owner: OWNER, beforeMs: null, limit: 1, after })))
          .rejects.toThrow(TypeError);
        expect(fake.queries).toEqual([]);
      });

      it('refuses an unknown movement type', async () => {
        const { fake, store } = setup(() => children([]));

        await expect(attempt(() => store.newest('departures', { owner: null, beforeMs: null, limit: 1 }))).rejects.toThrow(TypeError);
        await expect(attempt(() => store.at('../admins', { owner: null, ms: 1, limit: 1 }))).rejects.toThrow(TypeError);
        expect(fake.queries).toEqual([]);
      });
    });

    describe('findOwners', () => {
      it('reads only the createdBy of each movement', async () => {
        const { fake, store } = setup(path => ({
          'arrivals/a1/createdBy': 'pilot@example.com',
          'departures/d1/createdBy': 'other@example.com',
        })[path] ?? null);

        const owners = await store.findOwners([
          { type: 'arrival', key: 'a1' }, { type: 'departure', key: 'd1' }, { type: 'departure', key: 'gone' },
        ]);

        expect(owners).toEqual(new Map([['arrival/a1', 'pilot@example.com'], ['departure/d1', 'other@example.com']]));
        expect(fake.queries.map(entry => [entry.path, entry.chain, entry.event]).sort()).toEqual([
          ['arrivals/a1/createdBy', [], 'value'],
          ['departures/d1/createdBy', [], 'value'],
          ['departures/gone/createdBy', [], 'value'],
        ]);
      });

      it('never reads a ref that is no movement', async () => {
        const { fake, store } = setup(() => 'x@example.com');

        const owners = await store.findOwners([
          { type: 'arrival', key: '../admins' }, { type: 'arrival', key: 'a/b' }, { type: 'arrival', key: '' },
          { type: 'arrival', key: 'k'.repeat(129) }, { type: 'landing', key: 'k1' }, { type: 'arrival', key: 5 },
          { type: 'toString', key: 'k1' },
        ]);

        expect(owners.size).toBe(0);
        expect(fake.queries).toEqual([]);
      });

      it('keeps strings only and leaves out what fails to read', async () => {
        const { store } = setup(path => {
          if (path === 'arrivals/broken/createdBy') {
            throw new Error('network');
          }
          return ({ 'arrivals/number/createdBy': 5, 'arrivals/object/createdBy': { a: 1 }, 'arrivals/ok/createdBy': 'p@example.com' })[path] ?? null;
        });

        const owners = await store.findOwners(['broken', 'number', 'object', 'ok', 'none'].map(key => ({ type: 'arrival', key })));

        expect(owners).toEqual(new Map([['arrival/ok', 'p@example.com']]));
      });

      it('reads at most 10 at once', async () => {
        let running = 0;
        let most = 0;
        const { fake, store } = setup(async () => {
          running += 1;
          most = Math.max(most, running);
          await new Promise(resolve => setImmediate(resolve));
          running -= 1;
          return 'other@example.com';
        });
        const refs = Array.from({ length: 25 }, (_, i) => ({ type: 'departure', key: `k${i}` }));

        const owners = await store.findOwners(refs);

        expect(owners.size).toBe(25);
        expect(fake.queries).toHaveLength(25);
        expect(most).toBe(10);
      });
    });
  });
});
