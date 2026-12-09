/** @jest-environment node */
'use strict';

const { createFakeDb } = require('./fakeDb');

const keysOf = snapshot => {
  const keys = [];
  snapshot.forEach(child => {
    keys.push(child.key);
  });
  return keys;
};

describe('functions', () => {
  describe('movementDetections/testing/fakeDb', () => {
    it('reads values, missing paths as null', async () => {
      const db = createFakeDb({ a: { b: { c: 1 } } });
      expect((await db.ref('/a/b').once('value')).val()).toEqual({ c: 1 });
      expect((await db.ref('a').child('b/c').once('value')).val()).toBe(1);
      const missing = await db.ref('/x/y').once('value');
      expect(missing.exists()).toBe(false);
      expect(missing.val()).toBe(null);
      expect(db.log.reads).toEqual(['/a/b', '/a/b/c', '/x/y']);
    });

    it('returns copies, never the stored objects', async () => {
      const db = createFakeDb({ a: { b: 1 } });
      const value = (await db.ref('/a').once('value')).val();
      value.b = 2;
      expect(db.read('/a')).toEqual({ b: 1 });
    });

    it('applies multi-path updates, null deletes and empty parents are pruned', async () => {
      const db = createFakeDb({ days: { d1: { x: { y: 1 } }, d2: { z: 2 } } });
      await db.ref('/days').update({ 'd1/x/y': null, 'd2/w': { v: 3 }, 'd3/q': {} });
      expect(db.read('/days')).toEqual({ d2: { z: 2, w: { v: 3 } } });
      await db.ref('/days/d2').remove();
      expect(db.read('/')).toEqual(null);
    });

    it('stores no empty objects or null values on set', async () => {
      const db = createFakeDb();
      await db.ref('/a').set({ b: {}, c: null, d: { e: {} }, f: 0, g: '' });
      expect(db.read('/a')).toEqual({ f: 0, g: '' });
    });

    it.each([
      ['set', db => db.ref('/a').set({ b: { c: undefined } })],
      ['update', db => db.ref('/a').update({ 'b/c': { d: undefined } })],
      ['update at the top', db => db.ref('/a').update({ b: undefined })],
      ['transaction', db => db.ref('/a').transaction(() => ({ b: [1, { c: undefined }] }))],
    ])('throws on undefined in a %s value', async (name, write) => {
      const db = createFakeDb({ a: { keep: true } });
      await expect(write(db)).rejects.toThrow(/contains undefined in property/);
      expect(db.read('/a')).toEqual({ keep: true });
    });

    it('runs a transaction with null first, then with the stored value', async () => {
      const db = createFakeDb({ counter: { n: 1 } });
      const seen = [];
      const result = await db.ref('/counter').transaction(current => {
        seen.push(current);
        return { n: ((current && current.n) || 0) + 1 };
      });
      expect(seen).toEqual([null, { n: 1 }]);
      expect(result.committed).toBe(true);
      expect(result.snapshot.val()).toEqual({ n: 2 });
    });

    it('runs a transaction once on an empty node and aborts on undefined', async () => {
      const db = createFakeDb();
      const seen = [];
      await db.ref('/a').transaction(current => {
        seen.push(current);
        return { v: 1 };
      });
      expect(seen).toEqual([null]);
      const aborted = await db.ref('/a').transaction(() => undefined);
      expect(aborted.committed).toBe(false);
      expect(db.read('/a')).toEqual({ v: 1 });
    });

    it('orders by key, integer keys first', async () => {
      const db = createFakeDb({ k: { b: 1, 10: 1, a: 1, 2: 1, '2026-07-14': 1, '2026-07-13': 1 } });
      expect(keysOf(await db.ref('/k').once('value'))).toEqual(['2', '10', '2026-07-13', '2026-07-14', 'a', 'b']);
      const days = await db.ref('/k').orderByKey().startAt('2026-07-13').endAt('2026-07-14').once('value');
      expect(keysOf(days)).toEqual(['2026-07-13', '2026-07-14']);
      expect(Object.keys(days.val()).sort()).toEqual(['2026-07-13', '2026-07-14']);
    });

    it('orders by child with the RTDB type order and filters', async () => {
      const db = createFakeDb({
        m: {
          a: { t: '2026-07-14T10:00:00.000Z' },
          b: { t: '2026-07-14T08:00:00.000Z' },
          c: { t: 5 },
          d: { other: 1 },
          e: { t: true },
          f: { t: '2026-07-15T00:00:00.000Z' },
        },
      });
      expect(keysOf(await db.ref('/m').orderByChild('t').once('value'))).toEqual(['d', 'e', 'c', 'b', 'a', 'f']);
      const range = await db.ref('/m').orderByChild('t')
        .startAt('2026-07-14T00:00:00.000Z').endAt('2026-07-14T23:59:59.999Z').once('value');
      expect(keysOf(range)).toEqual(['b', 'a']);
      expect(keysOf(await db.ref('/m').orderByChild('t').equalTo(5).once('value'))).toEqual(['c']);
      expect(keysOf(await db.ref('/m').orderByChild('t').limitToLast(2).once('value'))).toEqual(['a', 'f']);
      expect((await db.ref('/m').orderByChild('t').equalTo('x').once('value')).exists()).toBe(false);
      expect(db.log.queries[1]).toEqual({
        path: '/m', orderBy: 't', startAt: '2026-07-14T00:00:00.000Z', endAt: '2026-07-14T23:59:59.999Z',
      });
    });

    it('creates push keys and logs writes', async () => {
      const db = createFakeDb();
      const first = db.ref('/list').push();
      const second = db.ref('/list').push({ v: 1 });
      expect(first.key).not.toBe(second.key);
      expect(db.read(`/list/${second.key}`)).toEqual({ v: 1 });
      expect(db.log.writes).toEqual([{ type: 'set', path: `/list/${second.key}`, value: { v: 1 } }]);
    });

    it('lets a spec fail writes', async () => {
      const db = createFakeDb();
      db.hooks.beforeWrite = () => {
        throw new Error('database unavailable');
      };
      await expect(db.ref('/a').set(1)).rejects.toThrow('database unavailable');
    });
  });
});
