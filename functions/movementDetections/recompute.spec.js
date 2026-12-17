/** @jest-environment node */
'use strict';

const { recomputeDay } = require('./recompute');
const { createFakeDb } = require('./testing/fakeDb');
const { projectConfig, DISABLED_CONFIG } = require('./testing/fixtures');

const NOW = Date.parse('2026-07-15T06:00:00.000Z');

const detection = (extra = {}) => ({
  source: 'adsb',
  kind: 'takeoff',
  time: '2026-07-14T08:00:00.000Z',
  localTime: '10:00',
  address: '4b0001',
  addressType: 'icao',
  registration: 'HBXYZ',
  category: 'unknown',
  ingestedAt: 1,
  ...extra,
});

const SOURCES = {
  adsb: {
    ingestedAt: 1,
    ingestedBy: { job: 'movement-detection' },
    schemaVersion: 1,
    count: 1,
    coverage: { startAt: '2026-07-14T00:00:00.000Z', endAt: '2026-07-14T21:59:59.999Z', complete: true },
  },
};

// Flightbox movements carry pilot data; the match must never contain it.
const departure = (extra = {}) => ({
  dateTime: '2026-07-14T08:05:00.000Z',
  immatriculation: 'HB-XYZ',
  firstname: 'Max',
  lastname: 'Muster',
  email: 'pilot@example.ch',
  phone: '+41000000000',
  remarks: 'private remark',
  runway: '30',
  departureRoute: 'W',
  aircraftType: 'C172',
  negativeTimestamp: -1,
  ...extra,
});

describe('functions', () => {
  describe('movementDetections/recompute', () => {
    it('writes nothing for a day without ingest metadata', async () => {
      const db = createFakeDb({ movementDetections: { days: { '2026-07-14': { detections: { a: detection() } } } } });
      expect(await recomputeDay(db, '2026-07-14', projectConfig(), { now: NOW })).toBe(null);
      expect(db.log.writes).toEqual([]);
      expect(await recomputeDay(db, '2026-07-13', projectConfig(), { now: NOW })).toBe(null);
      expect(db.read('/movementDetections/days/2026-07-13')).toBe(null);
    });

    it('does nothing when the feature is disabled', async () => {
      const db = createFakeDb({ movementDetections: { days: { '2026-07-14': { sources: SOURCES } } } });
      expect(await recomputeDay(db, '2026-07-14', DISABLED_CONFIG, { now: NOW })).toBe(null);
      expect(db.log.reads).toEqual([]);
      expect(db.log.writes).toEqual([]);
    });

    it('stores the match with whitelisted movement fields only', async () => {
      const db = createFakeDb({
        departures: { d1: departure(), d2: departure({ dateTime: '2026-07-15T08:00:00.000Z' }) },
        arrivals: { a1: { dateTime: '2026-07-14T12:00:00.000Z', immatriculation: 'HB-TST1', email: 'pilot@example.ch', landingCount: 1, arrivalRoute: 'N' } },
        movementDetections: {
          days: { '2026-07-14': { sources: SOURCES, detections: { adsb_icao_4b0001_T_29733600: detection() } } },
        },
      });
      const result = await recomputeDay(db, '2026-07-14', projectConfig(), { now: NOW });

      const match = db.read('/movementDetections/days/2026-07-14/match');
      expect(match.computedAt).toBe(NOW);
      expect(match.rows.m_departure_d1.movement).toEqual({
        type: 'departure',
        key: 'd1',
        dateTime: '2026-07-14T08:05:00.000Z',
        localTime: '10:05',
        immatriculation: 'HB-XYZ',
        runway: '30',
        route: 'W',
        aircraftType: 'C172',
      });
      expect(match.rows.n_arrival_a1).toBeDefined();
      expect(match.movements.departures_d2).toBeUndefined();
      expect(match.summary).toEqual(result.summary);
      const text = JSON.stringify(match);
      ['Max', 'Muster', 'pilot@example.ch', '+41000000000', 'private remark', 'negativeTimestamp'].forEach(value => {
        expect(text).not.toContain(value);
      });
    });

    it('excludes anonymized movements', async () => {
      const db = createFakeDb({
        departures: { d1: { dateTime: '2026-07-14T08:05:00.000Z', anonymized: true, runway: '30' } },
        movementDetections: { days: { '2026-07-14': { sources: SOURCES } } },
      });
      await recomputeDay(db, '2026-07-14', projectConfig(), { now: NOW });
      const match = db.read('/movementDetections/days/2026-07-14/match');
      expect(match.movements).toBeUndefined();
      expect(match.rows).toBeUndefined();
      expect(match.summary.coverage).toEqual({ recorded: 0, withDetection: 0 });
    });

    it.each([
      ['2026-07-14', '2026-07-13T22:00:00.000Z', '2026-07-14T21:59:59.999Z'],
      ['2026-03-29', '2026-03-28T23:00:00.000Z', '2026-03-29T21:59:59.999Z'],
      ['2026-10-25', '2026-10-24T22:00:00.000Z', '2026-10-25T22:59:59.999Z'],
    ])('queries the movements of the local day %s', async (date, startAt, endAt) => {
      const db = createFakeDb({ movementDetections: { days: { [date]: { sources: SOURCES } } } });
      await recomputeDay(db, date, projectConfig(), { now: NOW });
      expect(db.log.queries).toEqual([
        { path: '/departures', orderBy: 'dateTime', startAt, endAt },
        { path: '/arrivals', orderBy: 'dateTime', startAt, endAt },
      ]);
    });

    it('includes a movement at 00:30 local on the day clocks go back and the last minute of the day', async () => {
      const date = '2026-10-25';
      const db = createFakeDb({
        departures: {
          early: departure({ dateTime: '2026-10-24T22:30:00.000Z' }),
          late: departure({ dateTime: '2026-10-25T22:59:00.000Z' }),
          next: departure({ dateTime: '2026-10-25T23:00:00.000Z' }),
        },
        movementDetections: {
          days: {
            [date]: {
              sources: { adsb: { ...SOURCES.adsb, coverage: { startAt: '2026-10-24T22:00:00.000Z', endAt: '2026-10-25T22:59:59.999Z' } } },
            },
          },
        },
      });
      await recomputeDay(db, date, projectConfig(), { now: NOW });
      const match = db.read(`/movementDetections/days/${date}/match`);
      expect(Object.keys(match.movements).sort()).toEqual(['departures_early', 'departures_late']);
      expect(match.movements.departures_early.localTime).toBe('00:30');
      expect(match.movements.departures_late.localTime).toBe('23:59');
    });

    it('reads the address memory once per unknown address', async () => {
      const db = createFakeDb({
        departures: { d1: departure({ immatriculation: 'HB-TST1' }) },
        movementDetections: {
          aircraftAddresses: { icao_abcdef: { registration: 'HBTST1', by: { uid: 'admin-uid' }, at: 1, detectionId: 'x' } },
          days: {
            '2026-07-14': {
              sources: SOURCES,
              detections: {
                a: detection({ address: 'abcdef', registration: undefined }),
                b: detection({ address: 'abcdef', registration: undefined, kind: 'landing', time: '2026-07-14T09:00:00.000Z' }),
              },
            },
          },
        },
      });
      await recomputeDay(db, '2026-07-14', projectConfig(), { now: NOW });
      expect(db.log.reads.filter(path => path.includes('aircraftAddresses'))).toEqual(['/movementDetections/aircraftAddresses/icao_abcdef']);
      expect(db.read('/movementDetections/days/2026-07-14/match/rows/m_departure_d1/registration')).toBe('HBTST1');
    });
    it('a recompute that read earlier never overwrites the match of one that read later', async () => {
      const db = createFakeDb({
        movementDetections: {
          days: { '2026-07-14': { sources: SOURCES, detections: { adsb_icao_4b0001_T_29733600: detection() } } },
        },
      });
      // A reads everything while there is no departure, then stalls
      // before it writes the match.
      let release;
      const stalled = new Promise(resolve => {
        release = resolve;
      });
      const realRef = db.ref;
      let stallNext = true;
      db.ref = path => {
        const ref = realRef(path);
        if (!String(path).endsWith('/match') || !stallNext) {
          return ref;
        }
        stallNext = false;
        const later = method => async (...args) => {
          await stalled;
          return ref[method](...args);
        };
        return { ...ref, set: later('set'), transaction: later('transaction') };
      };
      const a = recomputeDay(db, '2026-07-14', projectConfig(), { now: NOW + 1 });
      for (let i = 0; i < 20; i += 1) {
        await new Promise(resolve => setImmediate(resolve));
      }
      expect(stallNext).toBe(false); // A is waiting to write

      // B runs after the departure was written and stores the newer match.
      await realRef('/departures/d1').set(departure());
      await recomputeDay(db, '2026-07-14', projectConfig(), { now: NOW + 2 });
      expect(db.read('/movementDetections/days/2026-07-14/match/rows/m_departure_d1')).toMatchObject({ kind: 'matched' });

      release();
      await a;
      const match = db.read('/movementDetections/days/2026-07-14/match');
      expect(match.computedAt).toBe(NOW + 2);
      expect(match.rows.m_departure_d1).toMatchObject({ kind: 'matched', resolution: 'auto' });
      expect(match.seq).toBe(2);
      expect(db.read('/movementDetections/recomputeSeq')).toBe(2);
    });
  });
});
