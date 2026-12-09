/** @jest-environment node */
'use strict';

const { buildDetections, mergeDetections, ingestDay, parseIngestRequest } = require('./ingest');
const { createFakeDb } = require('./testing/fakeDb');
const { projectConfig, epochS } = require('./testing/fixtures');

const NOW = Date.parse('2026-07-15T06:00:00.000Z');
const WINDOW = { startAt: Date.parse('2026-07-14T00:00:00.000Z'), endAt: Date.parse('2026-07-14T21:59:59.999Z') };

const stored = (source, kind, time, extra = {}) => ({
  source, kind, time, localTime: 'xx', address: '4b0001', addressType: 'icao', category: 'unknown', ingestedAt: 1, ...extra,
});

const REVIEW = { status: 'in_clarification', note: 'Pilot angerufen', updatedAt: 5, updatedBy: { uid: 'admin-uid' } };

const request = (detections, extra = {}) => ({
  date: '2026-07-14', source: 'adsb', coverage: { scannedTraces: 10, aircraft: 1 }, window: WINDOW, detections, ...extra,
});

const item = (kind, iso, extra = {}) => ({
  kind, time: epochS(iso), address: '4b0001', addressType: 'icao', category: 'unknown', ...extra,
});

describe('functions', () => {
  describe('movementDetections/ingest', () => {
    describe('buildDetections', () => {
      it('adds the server fields and stable ids', () => {
        const result = buildDetections(request([
          item('touch_and_go', '2026-07-14T08:15:30.000Z', { registration: 'HBXYZ', runway: '30', headingDeg: 301, minAglFt: 12 }),
        ]), NOW);
        expect(result).toEqual({
          [`adsb_icao_4b0001_G_${Math.floor(epochS('2026-07-14T08:15:30.000Z') / 60)}`]: {
            source: 'adsb',
            kind: 'touch_and_go',
            time: '2026-07-14T08:15:30.000Z',
            localTime: '10:15',
            address: '4b0001',
            addressType: 'icao',
            registration: 'HBXYZ',
            category: 'unknown',
            runway: '30',
            headingDeg: 301,
            minAglFt: 12,
            ingestedAt: NOW,
          },
        });
      });

      it('suffixes id collisions within one payload in time order', () => {
        const ids = Object.keys(buildDetections(request([
          item('takeoff', '2026-07-14T08:00:40.000Z'),
          item('takeoff', '2026-07-14T08:00:10.000Z'),
          item('takeoff', '2026-07-14T08:00:20.000Z'),
        ]), NOW));
        const base = `adsb_icao_4b0001_T_${Math.floor(epochS('2026-07-14T08:00:00.000Z') / 60)}`;
        expect(ids).toEqual([base, `${base}_2`, `${base}_3`]);
      });
    });

    describe('mergeDetections', () => {
      const merge = (old, items, extra = {}) => mergeDetections(old, items, { source: 'adsb', window: WINDOW, now: NOW, ...extra });

      it('stores new detections and replaces stateless ones of the window', () => {
        const fresh = { b: stored('adsb', 'takeoff', '2026-07-14T09:00:00.000Z') };
        const { next, stats } = merge({ a: stored('adsb', 'landing', '2026-07-14T08:00:00.000Z') }, fresh);
        expect(next).toEqual(fresh);
        expect(stats).toEqual({ stored: 1, carried: 0, superseded: 0, removed: 1 });
      });

      it('keeps other sources untouched', () => {
        const other = { o: stored('ogn', 'landing', '2026-07-14T08:00:00.000Z', { review: REVIEW }) };
        const { next } = merge(other, {});
        expect(next).toEqual(other);
      });

      it('carries the operator state by id and drops superseded', () => {
        const link = { type: 'departure', key: 'd1', by: { uid: 'admin-uid' }, at: 4 };
        const unlinked = { departures_d2: { by: { uid: 'admin-uid' }, at: 3 } };
        const old = { a: stored('adsb', 'takeoff', '2026-07-14T08:00:00.000Z', { review: REVIEW, link, unlinked, superseded: true, supersededAt: 2, ingestedAt: 1 }) };
        const fresh = { a: stored('adsb', 'takeoff', '2026-07-14T08:00:00.000Z', { ingestedAt: NOW }) };
        const { next, stats } = merge(old, fresh);
        expect(next.a).toEqual({ ...fresh.a, review: REVIEW, link, unlinked });
        expect(stats).toEqual({ stored: 1, carried: 1, superseded: 0, removed: 0 });
      });

      it('carries the state to a detection shifted across a minute boundary (fuzzy, 120 s)', () => {
        const old = { 'adsb_icao_4b0001_T_100': stored('adsb', 'takeoff', '2026-07-14T08:00:50.000Z', { review: REVIEW }) };
        const fresh = { 'adsb_icao_4b0001_T_101': stored('adsb', 'takeoff', '2026-07-14T08:01:35.000Z') };
        const { next, stats } = merge(old, fresh);
        expect(Object.keys(next)).toEqual(['adsb_icao_4b0001_T_101']);
        expect(next.adsb_icao_4b0001_T_101.review).toEqual(REVIEW);
        expect(stats).toEqual({ stored: 1, carried: 1, superseded: 0, removed: 0 });
      });

      it('does not carry beyond 120 s, to another address or another kind', () => {
        const old = { a: stored('adsb', 'takeoff', '2026-07-14T08:00:00.000Z', { review: REVIEW }) };
        [
          stored('adsb', 'takeoff', '2026-07-14T08:02:01.000Z'),
          stored('adsb', 'takeoff', '2026-07-14T08:00:10.000Z', { address: '4b0002' }),
          stored('adsb', 'landing', '2026-07-14T08:00:10.000Z'),
        ].forEach(detection => {
          const { next, stats } = merge(old, { b: detection });
          expect(next.b.review).toBeUndefined();
          expect(next.a.superseded).toBe(true);
          expect(stats.superseded).toBe(1);
        });
      });

      it('carries to the nearest new detection only once', () => {
        const old = { a: stored('adsb', 'takeoff', '2026-07-14T08:00:00.000Z', { review: REVIEW }) };
        const fresh = {
          b: stored('adsb', 'takeoff', '2026-07-14T08:00:30.000Z'),
          c: stored('adsb', 'takeoff', '2026-07-14T08:01:00.000Z'),
        };
        const { next } = merge(old, fresh);
        expect(next.b.review).toEqual(REVIEW);
        expect(next.c.review).toBeUndefined();
      });

      it('keeps an empty re-ingest from deleting detections with operator state (adsb)', () => {
        const old = {
          reviewed: stored('adsb', 'takeoff', '2026-07-14T08:00:00.000Z', { review: REVIEW }),
          linked: stored('adsb', 'landing', '2026-07-14T09:00:00.000Z', { link: { type: 'arrival', key: 'a1', by: { uid: 'u' }, at: 1 } }),
          unlinked: stored('adsb', 'landing', '2026-07-14T10:00:00.000Z', { unlinked: { arrivals_a2: { by: { uid: 'u' }, at: 1 } } }),
          plain: stored('adsb', 'landing', '2026-07-14T11:00:00.000Z'),
        };
        const { next, stats } = merge(old, {});
        expect(Object.keys(next).sort()).toEqual(['linked', 'reviewed', 'unlinked']);
        Object.values(next).forEach(d => {
          expect(d).toMatchObject({ superseded: true, supersededAt: NOW });
        });
        expect(next.reviewed.review).toEqual(REVIEW);
        expect(stats).toEqual({ stored: 0, carried: 0, superseded: 3, removed: 1 });
      });

      it('keeps the first supersededAt of a detection superseded again', () => {
        const old = { a: stored('adsb', 'takeoff', '2026-07-14T08:00:00.000Z', { review: REVIEW, superseded: true, supersededAt: 7 }) };
        const { next, stats } = merge(old, {});
        expect(next.a.supersededAt).toBe(7);
        expect(stats.superseded).toBe(0);
      });

      it('un-supersedes a detection that reappears within 120 s', () => {
        const old = { a: stored('adsb', 'takeoff', '2026-07-14T08:00:00.000Z', { review: REVIEW, superseded: true, supersededAt: 7 }) };
        const { next, stats } = merge(old, { b: stored('adsb', 'takeoff', '2026-07-14T08:01:00.000Z') });
        expect(Object.keys(next)).toEqual(['b']);
        expect(next.b.superseded).toBeUndefined();
        expect(next.b.supersededAt).toBeUndefined();
        expect(next.b.review).toEqual(REVIEW);
        expect(stats.carried).toBe(1);
      });

      describe('ogn windows', () => {
        const ognWindow = { startAt: Date.parse('2026-07-14T12:00:00.000Z'), endAt: Date.parse('2026-07-14T21:07:00.000Z') };
        const mergeOgn = (old, items) => mergeDetections(old, items, { source: 'ogn', window: ognWindow, now: NOW });

        it('keeps an old detection before the new window unchanged with its state', () => {
          const old = { early: stored('ogn', 'takeoff', '2026-07-14T07:00:00.000Z', { addressType: 'flarm', review: REVIEW }) };
          const { next, stats } = mergeOgn(old, {});
          expect(next).toEqual(old);
          expect(stats).toEqual({ stored: 0, carried: 0, superseded: 0, removed: 0 });
        });

        it('removes an old detection inside the window without state', () => {
          const old = { late: stored('ogn', 'takeoff', '2026-07-14T15:00:00.000Z', { addressType: 'flarm' }) };
          const { next, stats } = mergeOgn(old, {});
          expect(next).toEqual({});
          expect(stats.removed).toBe(1);
        });

        it('keeps reviewed detections of an empty re-ingest as superseded', () => {
          const old = { late: stored('ogn', 'landing', '2026-07-14T15:00:00.000Z', { addressType: 'flarm', review: REVIEW }) };
          const { next } = mergeOgn(old, {});
          expect(next.late).toMatchObject({ superseded: true, review: REVIEW });
        });
      });

      it('returns no undefined values', () => {
        const old = { a: stored('adsb', 'takeoff', '2026-07-14T08:00:00.000Z', { review: REVIEW }) };
        const { next } = merge(old, { b: stored('adsb', 'landing', '2026-07-14T09:00:00.000Z') });
        // toStrictEqual: toEqual would ignore properties set to undefined
        expect(JSON.parse(JSON.stringify(next))).toStrictEqual(next);
      });

      it('drops nodes without source or time (partial nodes left by a raced write)', () => {
        const old = {
          ghost: { review: REVIEW },
          noTime: { source: 'adsb', kind: 'landing', review: REVIEW },
          ognKept: stored('ogn', 'landing', '2026-07-14T15:00:00.000Z', { addressType: 'flarm' }),
        };
        const { next } = merge(old, { b: stored('adsb', 'landing', '2026-07-14T09:00:00.000Z') });
        expect(Object.keys(next).sort()).toEqual(['b', 'ognKept']);
      });
    });

    describe('parseIngestRequest around DST', () => {
      const body = (date, detections) => ({
        schemaVersion: 1, aerodrome: 'LSZE', date, source: 'adsb',
        coverage: { kind: 'utc_day', utcDay: date, complete: true }, detections,
      });

      it('covers 00:00Z to the end of the 25 h local day when clocks go back', () => {
        const date = '2026-10-25';
        const now = Date.parse('2026-10-26T06:00:00.000Z');
        const result = parseIngestRequest({ date, source: 'adsb' },
          body(date, [item('landing', '2026-10-25T22:30:00.000Z')]), projectConfig(), now);
        expect(result.window).toEqual({ startAt: Date.parse('2026-10-25T00:00:00.000Z'), endAt: Date.parse('2026-10-25T22:59:59.999Z') });
        expect(result.detections).toHaveLength(1);
        expect(buildDetections(result, now)[Object.keys(buildDetections(result, now))[0]].localTime).toBe('23:30');
        expect(() => parseIngestRequest({ date, source: 'adsb' },
          body(date, [item('landing', '2026-10-25T23:00:00.000Z')]), projectConfig(), now)).toThrow('local date');
      });

      it('ends the local day at 22:00Z on the 23 h day when clocks go forward', () => {
        const date = '2026-03-29';
        const now = Date.parse('2026-03-30T06:00:00.000Z');
        const result = parseIngestRequest({ date, source: 'adsb' }, body(date, []), projectConfig(), now);
        expect(result.window).toEqual({ startAt: Date.parse('2026-03-29T00:00:00.000Z'), endAt: Date.parse('2026-03-29T21:59:59.999Z') });
        expect(() => parseIngestRequest({ date, source: 'adsb' },
          body(date, [item('landing', '2026-03-29T22:00:00.000Z')]), projectConfig(), now)).toThrow('local date');
      });
    });

    describe('parseIngestRequest sectors', () => {
      const date = '2026-07-14';
      const now = Date.parse('2026-07-15T06:00:00.000Z');
      // Departures leave to the west or south, arrivals come from the north.
      const config = () => {
        const cfg = projectConfig();
        cfg.movementDetection.departureSectors = [{ name: 'W', fromDeg: 200, toDeg: 330 }];
        cfg.movementDetection.arrivalSectors = [{ name: 'N', fromDeg: 330, toDeg: 45 }];
        return cfg;
      };
      const parse = detections => parseIngestRequest({ date, source: 'adsb' }, {
        schemaVersion: 1, aerodrome: 'LSZE', date, source: 'adsb',
        coverage: { kind: 'utc_day', utcDay: date, complete: true }, detections,
      }, config(), now);

      it('accepts a departure sector for a take-off and an arrival sector for a landing', () => {
        const result = parse([
          item('takeoff', '2026-07-14T08:00:00.000Z', { sector: 'W' }),
          item('landing', '2026-07-14T09:00:00.000Z', { sector: 'N' }),
        ]);
        expect(result.detections.map(d => d.sector)).toEqual(['W', 'N']);
      });

      it('rejects an arrival sector for a take-off and a departure sector for a landing', () => {
        expect(() => parse([item('takeoff', '2026-07-14T08:00:00.000Z', { sector: 'N' })]))
          .toThrow('sector of a takeoff must be one of W');
        expect(() => parse([item('landing', '2026-07-14T08:00:00.000Z', { sector: 'W' })]))
          .toThrow('sector of a landing must be one of N');
      });

      it('rejects a sector for a touch-and-go', () => {
        expect(() => parse([item('touch_and_go', '2026-07-14T08:00:00.000Z', { sector: 'W' })]))
          .toThrow('sector is not allowed for touch_and_go');
      });
    });

    describe('ingestDay', () => {
      const config = projectConfig();
      const body = (detections, extra = {}) => ({
        schemaVersion: 1,
        aerodrome: 'LSZE',
        date: '2026-07-14',
        source: 'adsb',
        coverage: { kind: 'utc_day', utcDay: '2026-07-14', complete: true, scannedTraces: 61234, aircraft: 9 },
        detections,
        ...extra,
      });

      it('reports the stats of the last transaction run (null first, then the stored value)', async () => {
        const db = createFakeDb({
          movementDetections: {
            days: {
              '2026-07-14': {
                sources: { adsb: { ingestedAt: 1 } },
                detections: {
                  old: stored('adsb', 'landing', '2026-07-14T09:00:00.000Z'),
                  kept: stored('adsb', 'landing', '2026-07-14T10:00:00.000Z', { review: REVIEW }),
                },
              },
            },
          },
        });
        const parsed = parseIngestRequest({ date: '2026-07-14', source: 'adsb' },
          body([item('takeoff', '2026-07-14T08:00:00.000Z', { registration: 'HBXYZ' })]), config, NOW);
        const result = await ingestDay(db, { request: parsed, projectConfig: config, caller: { job: 'movement-detection' }, now: NOW });
        expect(result).toMatchObject({ date: '2026-07-14', source: 'adsb', stored: 1, carried: 0, superseded: 1, removed: 1 });
        expect(result.summary).toBeDefined();
        const transactions = db.log.writes
          .filter(write => write.type === 'transaction' && write.path.endsWith('/detections'));
        expect(transactions).toHaveLength(1);
      });

      it('creates the day, the sources meta and the match', async () => {
        const db = createFakeDb();
        const parsed = parseIngestRequest({ date: '2026-07-14', source: 'adsb' },
          body([item('takeoff', '2026-07-14T08:00:00.000Z', { registration: 'HBXYZ' })]), config, NOW);
        await ingestDay(db, { request: parsed, projectConfig: config, caller: { job: 'movement-detection' }, now: NOW });
        const day = db.read('/movementDetections/days/2026-07-14');
        expect(day.sources.adsb).toEqual({
          ingestedAt: NOW,
          ingestedBy: { job: 'movement-detection' },
          schemaVersion: 1,
          count: 1,
          coverage: {
            scannedTraces: 61234,
            aircraft: 9,
            complete: true,
            startAt: '2026-07-14T00:00:00.000Z',
            endAt: '2026-07-14T21:59:59.999Z',
          },
        });
        expect(Object.keys(day.match.rows)).toHaveLength(1);
        expect(db.read('/movementDetections/ognDays')).toBe(null);
      });
    });
  });
});
