/** @jest-environment node */
'use strict';

const { createRtdbDetectionDayStore } = require('./rtdbDetectionDayStore');
const { createFakeDb } = require('../testing/fakeDb');

// Synthetic data only.
const DATE = '2026-07-14';
const DAY = `/movementDetections/days/${DATE}`;
const ROW = { kind: 'missing', status: 'open', sortTime: '2026-07-14T08:05:00.000Z', localTime: '10:05' };
const STORED = {
  movementDetections: {
    days: {
      [DATE]: {
        sources: { adsb: { count: 1 } },
        detections: { adsb_icao_4b0001_T_1: { source: 'adsb' } },
        match: { seq: 42, rows: { d_x: ROW }, summary: { detected: 1 } },
      },
    },
  },
};

// Sync throws and rejections alike.
const attempt = fn => Promise.resolve().then(fn);

describe('functions', () => {
  describe('movementDetections/adapters/rtdbDetectionDayStore', () => {
    let db;
    let store;

    beforeEach(() => {
      db = createFakeDb(STORED);
      store = createRtdbDetectionDayStore(db);
    });

    it('reads the match of the day, nothing else', async () => {
      expect(await store.loadMatch(DATE)).toEqual(STORED.movementDetections.days[DATE].match);
      expect(db.log.reads).toEqual([`${DAY}/match`]);
    });

    it('reads the sources of the day', async () => {
      expect(await store.loadSources(DATE)).toEqual({ adsb: { count: 1 } });
      expect(db.log.reads).toEqual([`${DAY}/sources`]);
    });

    it('reads the sequence of the match', async () => {
      expect(await store.loadSeq(DATE)).toBe(42);
      expect(db.log.reads).toEqual([`${DAY}/match/seq`]);
    });

    it('reads one row', async () => {
      expect(await store.loadRow(DATE, 'd_x')).toEqual(ROW);
      expect(db.log.reads).toEqual([`${DAY}/match/rows/d_x`]);
    });

    it('answers null for a day without data', async () => {
      expect(await store.loadMatch('2026-07-13')).toBeNull();
      expect(await store.loadSources('2026-07-13')).toBeNull();
      expect(await store.loadSeq('2026-07-13')).toBeNull();
      expect(await store.loadRow(DATE, 'x_missing')).toBeNull();
    });

    it('never reads the detections and never writes', async () => {
      await store.loadMatch(DATE);
      await store.loadSources(DATE);
      await store.loadSeq(DATE);
      await store.loadRow(DATE, 'd_x');
      expect(db.log.reads.some(path => path.includes('detections/'))).toBe(false);
      expect(db.log.reads.every(path => path.startsWith(`${DAY}/`))).toBe(true);
      expect(db.log.writes).toEqual([]);
      expect(db.log.queries).toEqual([]);
    });

    it.each([['2026-02-30'], ['2026-7-14'], ['../x'], [''], [undefined], ['2026-07-14/match']])(
      'refuses the date %p before any read', async date => {
        await expect(attempt(() => store.loadMatch(date))).rejects.toThrow(TypeError);
        await expect(attempt(() => store.loadSources(date))).rejects.toThrow(TypeError);
        await expect(attempt(() => store.loadSeq(date))).rejects.toThrow(TypeError);
        await expect(attempt(() => store.loadRow(date, 'd_x'))).rejects.toThrow(TypeError);
        expect(db.log.reads).toEqual([]);
      });

    it.each([['a/b'], ['a.b'], ['a$b'], ['..'], [''], ['a'.repeat(201)], [undefined]])(
      'refuses the row id %p before any read', async rowId => {
        await expect(attempt(() => store.loadRow(DATE, rowId))).rejects.toThrow(TypeError);
        expect(db.log.reads).toEqual([]);
      });
  });
});
