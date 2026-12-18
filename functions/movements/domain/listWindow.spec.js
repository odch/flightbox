/** @jest-environment node */
'use strict';

const {
  timeOfRow, byNewest, isListable, isOwnListable, frontierMs, cutWindow, mergeTies,
} = require('./listWindow');
const { LIST_SCOPES } = require('./listScope');
const { toOrderKey } = require('./orderKey');
const domain = require('./index');

const MAX = 8999999999999;
const OWNER = 'pilot@example.com';

// A row of the window: {type, key, movement} as the use case keeps it.
const row = (type, key, ms, extra = {}) => ({
  type,
  key,
  movement: { negativeTimestamp: -ms, dateTime: new Date(ms).toISOString(), ...extra },
});
const d = (key, ms) => row('departure', key, ms);
const a = (key, ms) => row('arrival', key, ms);
const ids = rows => rows.map(r => `${r.type}/${r.key}@${timeOfRow(r)}`);

const exhausted = kept => ({ kept, exhausted: true, frontier: null });
const open = (kept, frontier) => ({ kept, exhausted: false, frontier });

// Deterministic pseudo-random numbers (mulberry32).
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('functions', () => {
  describe('movements/domain/listWindow', () => {
    describe('timeOfRow', () => {
      it('is the time of the row (minus its negativeTimestamp)', () => {
        expect(timeOfRow(d('k', 1734426000000))).toBe(1734426000000);
      });
    });

    describe('byNewest', () => {
      it('orders by time descending, then type ascending, then key ascending', () => {
        const rows = [
          d('b', 10), a('z', 5), d('a', 10), a('c', 10), d('-x', 20), a('B', 10), d('A', 10),
        ];

        expect(ids([...rows].sort(byNewest))).toEqual([
          'departure/-x@20',
          'arrival/B@10', 'arrival/c@10',
          'departure/A@10', 'departure/a@10', 'departure/b@10',
          'arrival/z@5',
        ]);
      });

      it('compares keys by their characters, as the database orders push keys', () => {
        const rows = [d('a1', 1), d('Z9', 1), d('_x', 1), d('-y', 1), d('09', 1)];

        expect([...rows].sort(byNewest).map(r => r.key)).toEqual(['-y', '09', 'Z9', '_x', 'a1']);
      });
    });

    describe('isListable', () => {
      const valid = { negativeTimestamp: -1734426000000, dateTime: '2024-12-17T09:00:00.000Z' };

      it('accepts a movement with a push key, an integer time and a dateTime', () => {
        expect(isListable('-Nabc123_XYZ', valid)).toBe(true);
        expect(isListable('k'.repeat(128), valid)).toBe(true);
        expect(isListable('k', { ...valid, negativeTimestamp: -1 })).toBe(true);
        expect(isListable('k', { ...valid, negativeTimestamp: -MAX })).toBe(true);
      });

      it.each([
        [''], ['k'.repeat(129)], ['a/b'], ['a.b'], ['..'], ['a b'], ['ä'], [5], [null],
      ])('refuses the key %j', key => {
        expect(isListable(key, valid)).toBe(false);
      });

      it.each([
        [null], [undefined], ['movement'], [5], [[valid]],
      ])('refuses the value %j', value => {
        expect(isListable('k', value)).toBe(false);
      });

      it.each([
        [-1734426000000.5], [-0.5], [0], [-0], [1], [-(MAX + 1)], [-9999999999999], [NaN],
        [-Infinity], ['-1734426000000'], [null], [undefined], [-(2 ** 53)],
      ])('refuses the negativeTimestamp %j', negativeTimestamp => {
        expect(isListable('k', { ...valid, negativeTimestamp })).toBe(false);
      });

      it('refuses a movement without a string dateTime', () => {
        const { dateTime, ...withoutDateTime } = valid;

        expect(dateTime).toBeDefined();
        expect(isListable('k', withoutDateTime)).toBe(false);
        expect(isListable('k', { ...valid, dateTime: 1734426000000 })).toBe(false);
        expect(isListable('k', { ...valid, dateTime: null })).toBe(false);
      });

      it('reads own properties only', () => {
        const inherited = Object.create({ negativeTimestamp: -5, dateTime: '1970-01-01T00:00:00.005Z' });

        expect(isListable('k', inherited)).toBe(false);
      });
    });

    describe('isOwnListable', () => {
      const own = (overrides = {}) => ({
        negativeTimestamp: -1000,
        dateTime: '1970-01-01T00:00:01.000Z',
        createdBy: OWNER,
        createdBy_orderKey: toOrderKey(OWNER, -1000),
        ...overrides,
      });

      it('accepts the owner\'s row whose order key matches its time', () => {
        expect(isOwnListable(own(), OWNER)).toBe(true);
      });

      it('compares createdBy exactly', () => {
        expect(isOwnListable(own({ createdBy: 'PILOT@example.com' }), OWNER)).toBe(false);
        expect(isOwnListable(own({ createdBy: 'other@example.com' }), OWNER)).toBe(false);
        expect(isOwnListable(own({ createdBy: undefined }), OWNER)).toBe(false);
      });

      it('refuses an order key of another time, owner or none', () => {
        expect(isOwnListable(own({ createdBy_orderKey: toOrderKey(OWNER, -1001) }), OWNER)).toBe(false);
        expect(isOwnListable(own({ createdBy_orderKey: toOrderKey('other@example.com', -1000) }), OWNER)).toBe(false);
        expect(isOwnListable(own({ createdBy_orderKey: `${toOrderKey(OWNER, -1000)}x` }), OWNER)).toBe(false);
        expect(isOwnListable(own({ createdBy_orderKey: undefined }), OWNER)).toBe(false);
      });

      it('refuses a row of another createdBy placed in the owner\'s order-key range', () => {
        expect(isOwnListable(own({ createdBy: 'intruder@example.com' }), OWNER)).toBe(false);
      });
    });

    describe('frontierMs', () => {
      describe('all movements (by negativeTimestamp)', () => {
        it('is the time of the last returned row', () => {
          expect(frontierMs(LIST_SCOPES.ALL, null, { value: -1000, key: 'k' })).toBe(1000);
        });

        it('rounds a time between two milliseconds down', () => {
          expect(frontierMs(LIST_SCOPES.ALL, null, { value: -(1000 + 0.5), key: 'k' })).toBe(1000);
        });

        it('is 0 for the times in (-1, 0]', () => {
          expect(frontierMs(LIST_SCOPES.ALL, null, { value: -0.5, key: 'k' }) === 0).toBe(true);
          expect(frontierMs(LIST_SCOPES.ALL, null, { value: 0, key: 'k' }) === 0).toBe(true);
        });
      });

      describe('own movements (by createdBy_orderKey)', () => {
        const frontier = value => frontierMs(LIST_SCOPES.OWN, OWNER, { value, key: 'k' });

        it('is the time of a valid order key', () => {
          expect(frontier(toOrderKey(OWNER, -1734426000000))).toBe(1734426000000);
          expect(frontier(toOrderKey(OWNER, -1))).toBe(1);
          expect(frontier(toOrderKey(OWNER, 0))).toBe(0);
          expect(frontier(toOrderKey(OWNER, -MAX))).toBe(MAX);
        });

        it('is the next older millisecond after an order key with a suffix', () => {
          // Such a key sorts after every row at that time, which have all
          // been read; the rows of the next older millisecond have not.
          expect(frontier(`${toOrderKey(OWNER, -1734426000000)}x`)).toBe(1734426000000 - 1);
        });

        it('is none above the newest order key', () => {
          expect(frontier(`${OWNER}_x`)).toBeNull();
          expect(frontier(`${toOrderKey(OWNER, 0)}9`)).toBeNull();
          expect(frontier(`${OWNER}_\uf8ff`)).toBeNull();
        });

        it('is the latest time below the oldest order key', () => {
          expect(frontier(`${OWNER}_`)).toBe(MAX);
          expect(frontier(`${OWNER}_0999999999999`)).toBe(MAX);
          expect(frontier(`${OWNER}_ `)).toBe(MAX);
        });

        it('takes the largest time whose order key is not below a shorter tail', () => {
          expect(frontier(`${OWNER}_5`)).toBe(4999999999999);
        });
      });
    });

    describe('cutWindow', () => {
      it('cuts nothing when at most cap rows were kept and every type was read in full', () => {
        const result = cutWindow({
          types: { departure: exhausted([d('d1', 10), d('d2', 8)]), arrival: exhausted([a('a1', 9)]) },
          cap: 3,
          low: 0,
        });

        expect(ids(result.rows)).toEqual(['departure/d1@10', 'arrival/a1@9', 'departure/d2@8']);
        expect(result.cutoffMs).toBeNull();
        expect(result.tieTypes).toEqual([]);
        expect(result.more).toBe(false);
      });

      it('gives nothing for an empty store', () => {
        expect(cutWindow({ types: { departure: exhausted([]), arrival: exhausted([]) }, cap: 20, low: 0 }))
          .toEqual({ rows: [], cutoffMs: null, tieTypes: [], more: false });
      });

      it('cuts at the time of the cap-th row when it is newer than every frontier', () => {
        const result = cutWindow({
          types: {
            departure: open([d('d1', 10), d('d2', 8), d('d3', 6), d('d4', 4)], 4),
            arrival: exhausted([a('a1', 9), a('a2', 7)]),
          },
          cap: 3,
          low: 0,
        });

        expect(ids(result.rows)).toEqual(['departure/d1@10', 'arrival/a1@9', 'departure/d2@8']);
        expect(result.cutoffMs).toBe(8);
        expect(result.tieTypes).toEqual([]);
        expect(result.more).toBe(true);
      });

      it('keeps the whole tie group at the cut of one type and re-reads that type', () => {
        const result = cutWindow({
          types: {
            departure: open([d('d1', 10), d('d2', 9), d('d3', 9)], 9),
            arrival: exhausted([]),
          },
          cap: 2,
          low: 0,
        });

        expect(ids(result.rows)).toEqual(['departure/d1@10', 'departure/d2@9', 'departure/d3@9']);
        expect(result.cutoffMs).toBe(9);
        expect(result.tieTypes).toEqual(['departure']);
        expect(result.more).toBe(true);
      });

      it('keeps the tie group of both types at the cut and re-reads both', () => {
        const result = cutWindow({
          types: {
            departure: open([d('d1', 10), d('d2', 9), d('d3', 9)], 9),
            arrival: open([a('a1', 9), a('a2', 9), a('a3', 9)], 9),
          },
          cap: 2,
          low: 0,
        });

        expect(ids(result.rows)).toEqual([
          'departure/d1@10',
          'arrival/a1@9', 'arrival/a2@9', 'arrival/a3@9',
          'departure/d2@9', 'departure/d3@9',
        ]);
        expect(result.cutoffMs).toBe(9);
        expect([...result.tieTypes].sort()).toEqual(['arrival', 'departure']);
        expect(result.more).toBe(true);
      });

      it('keeps the rows at the cut of a type that was read in full without re-reading it', () => {
        const result = cutWindow({
          types: {
            departure: exhausted([d('d1', 10), d('d2', 9), d('d3', 9), d('d4', 2)]),
            arrival: exhausted([a('a1', 9)]),
          },
          cap: 2,
          low: 0,
        });

        expect(ids(result.rows)).toEqual(['departure/d1@10', 'arrival/a1@9', 'departure/d2@9', 'departure/d3@9']);
        expect(result.cutoffMs).toBe(9);
        expect(result.tieTypes).toEqual([]);
        expect(result.more).toBe(true);
      });

      it('has more when a kept row is older than the cut, every type read in full', () => {
        const result = cutWindow({
          types: { departure: exhausted([d('d1', 10), d('d2', 8)]), arrival: exhausted([a('a1', 9)]) },
          cap: 2,
          low: 0,
        });

        expect(ids(result.rows)).toEqual(['departure/d1@10', 'arrival/a1@9']);
        expect(result.cutoffMs).toBe(9);
        expect(result.more).toBe(true);
      });

      it('has more when a type was not read in full, although no kept row is older', () => {
        // The third departure read (at 9) was not listable.
        const result = cutWindow({
          types: { departure: open([d('d1', 10), d('d2', 9)], 9), arrival: exhausted([]) },
          cap: 2,
          low: 0,
        });

        expect(ids(result.rows)).toEqual(['departure/d1@10', 'departure/d2@9']);
        expect(result.cutoffMs).toBe(9);
        expect(result.tieTypes).toEqual(['departure']);
        expect(result.more).toBe(true);
      });

      it('takes the cap-th row as the cut when a frontier is older', () => {
        const result = cutWindow({
          types: { departure: open([d('d1', 10), d('d2', 9), d('d3', 8)], 8), arrival: exhausted([]) },
          cap: 2,
          low: 0,
        });

        expect(ids(result.rows)).toEqual(['departure/d1@10', 'departure/d2@9']);
        expect(result.cutoffMs).toBe(9);
        expect(result.tieTypes).toEqual([]);
        expect(result.more).toBe(true);
      });

      it('cuts at the frontier of a type with few kept rows (a short page with more)', () => {
        // The departures returned unlisted rows down to 7; older ones are unread.
        const result = cutWindow({
          types: { departure: open([d('d1', 10)], 7), arrival: exhausted([a('a1', 12), a('a2', 3)]) },
          cap: 3,
          low: 0,
        });

        expect(ids(result.rows)).toEqual(['arrival/a1@12', 'departure/d1@10']);
        expect(result.cutoffMs).toBe(7);
        expect(result.tieTypes).toEqual(['departure']);
        expect(result.more).toBe(true);
      });

      it('gives an empty page with more when the frontier is newer than every kept row', () => {
        const result = cutWindow({
          types: { departure: open([], 50), arrival: exhausted([a('a1', 12)]) },
          cap: 3,
          low: 0,
        });

        expect(result.rows).toEqual([]);
        expect(result.cutoffMs).toBe(50);
        expect(result.tieTypes).toEqual(['departure']);
        expect(result.more).toBe(true);
      });

      it('has no more when the cut is the lowest time of the request', () => {
        const span = cutWindow({
          types: { departure: open([d('d1', 10)], 7), arrival: exhausted([a('a1', 12)]) },
          cap: 3,
          low: 7,
        });
        expect(span.cutoffMs).toBe(7);
        expect(span.more).toBe(false);

        const page = cutWindow({
          types: { departure: open([], 0), arrival: exhausted([a('a1', 5)]) },
          cap: 3,
          low: 0,
        });
        expect(ids(page.rows)).toEqual(['arrival/a1@5']);
        expect(page.cutoffMs === 0).toBe(true);
        expect(page.tieTypes).toEqual(['departure']);
        expect(page.more).toBe(false);
      });

      it('has more above the lowest time', () => {
        const span = cutWindow({
          types: { departure: open([d('d1', 10)], 8), arrival: exhausted([]) },
          cap: 3,
          low: 7,
        });

        expect(span.cutoffMs).toBe(8);
        expect(span.more).toBe(true);
      });

      it('does not change the rows it is given', () => {
        const kept = [d('d2', 8), d('d1', 10)];
        const frozen = Object.freeze(kept.map(r => Object.freeze(r)));

        const result = cutWindow({ types: { departure: exhausted(frozen), arrival: exhausted([]) }, cap: 5, low: 0 });

        expect(ids(result.rows)).toEqual(['departure/d1@10', 'departure/d2@8']);
        expect(ids(frozen)).toEqual(['departure/d2@8', 'departure/d1@10']);
      });
    });

    describe('mergeTies', () => {
      it('adds the re-read rows at the cut once and keeps the order', () => {
        const rows = [d('d1', 10), d('d2', 9)];
        const ties = [d('d2', 9), d('d3', 9), a('a1', 9)];

        expect(ids(mergeTies(rows, ties))).toEqual(['departure/d1@10', 'arrival/a1@9', 'departure/d2@9', 'departure/d3@9']);
      });

      it('keeps the rows without ties', () => {
        expect(ids(mergeTies([d('d1', 10)], []))).toEqual(['departure/d1@10']);
      });

      it('tells departures and arrivals with the same key apart', () => {
        expect(ids(mergeTies([d('k', 9)], [a('k', 9)]))).toEqual(['arrival/k@9', 'departure/k@9']);
      });
    });

    describe('generated stores against a brute-force model', () => {
      // Reads a type as the database does for the first query of a page:
      // newest first, equal times by key, cap + 1 rows older than `before`.
      const readType = (rows, cap, before) => {
        const sorted = rows
          .filter(r => before === null || timeOfRow(r) < before)
          .sort((x, y) => timeOfRow(y) - timeOfRow(x) || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
        const read = sorted.slice(0, cap + 1);
        return read.length < cap + 1
          ? exhausted(read)
          : open(read, timeOfRow(read[read.length - 1]));
      };

      // The page the window must answer, written without the cut: the
      // newest cap rows older than `before` plus every row at the time of
      // the cap-th one.
      const model = (store, cap, before) => {
        const older = [...store.departure, ...store.arrival]
          .filter(r => before === null || timeOfRow(r) < before)
          .sort(byNewest);
        if (older.length <= cap) {
          return { rows: older, cutoffMs: null };
        }
        const cutoffMs = timeOfRow(older[cap - 1]);
        return { rows: older.filter(r => timeOfRow(r) >= cutoffMs), cutoffMs };
      };

      const generate = (next, count, prefix, type) => Array.from({ length: count }, (_, i) =>
        row(type, `${prefix}${String(i).padStart(3, '0')}`, 1 + Math.floor(next() * 12)));

      it('answers every page as the model and pages through every row once', () => {
        for (let seed = 1; seed <= 300; seed += 1) {
          const next = random(seed);
          const cap = 1 + Math.floor(next() * 5);
          const store = {
            departure: generate(next, Math.floor(next() * 14), 'd', 'departure'),
            arrival: generate(next, Math.floor(next() * 14), 'a', 'arrival'),
          };
          const all = [...store.departure, ...store.arrival].sort(byNewest);
          const seen = [];
          let before = null;
          let pages = 0;
          for (;;) {
            pages += 1;
            expect(pages).toBeLessThan(100);
            const types = {
              departure: readType(store.departure, cap, before),
              arrival: readType(store.arrival, cap, before),
            };
            const result = cutWindow({ types, cap, low: 0 });
            const ties = result.tieTypes.flatMap(type =>
              store[type].filter(r => timeOfRow(r) === result.cutoffMs));
            const rows = mergeTies(result.rows, ties);
            const expected = model(store, cap, before);

            expect([seed, ids(rows)]).toEqual([seed, ids(expected.rows)]);
            expect([seed, result.cutoffMs]).toEqual([seed, expected.cutoffMs]);
            seen.push(...rows);
            if (!result.more) {
              break;
            }
            expect(before === null || result.cutoffMs < before).toBe(true);
            before = result.cutoffMs;
          }
          expect([seed, ids(seen)]).toEqual([seed, ids(all)]);
        }
      });
    });

    it('is re-exported by the domain', () => {
      expect(domain.timeOfRow).toBe(timeOfRow);
      expect(domain.byNewest).toBe(byNewest);
      expect(domain.isListable).toBe(isListable);
      expect(domain.isOwnListable).toBe(isOwnListable);
      expect(domain.frontierMs).toBe(frontierMs);
      expect(domain.cutWindow).toBe(cutWindow);
      expect(domain.mergeTies).toBe(mergeTies);
    });
  });
});
