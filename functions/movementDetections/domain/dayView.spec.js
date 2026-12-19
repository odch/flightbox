/** @jest-environment node */
'use strict';

const { toDayView, versionOf, versionOfSeq, toRowView, toRowPrefillView } = require('./dayView');
const { computeDayMatch } = require('../match');
const { detectionId, DETECTION_ID_RE } = require('../model');
const { DETECTION_CONFIG } = require('../testing/fixtures');

// Synthetic data only.
const DATE = '2026-07-14'; // CEST, UTC+2
const ID = 'adsb_icao_4b0001_T_29000000';
const ID2 = 'ogn_flarm_dd0001_L_29000060_1';
const BY = { uid: 'admin-uid', email: 'admin@example.ch' };

const clone = value => JSON.parse(JSON.stringify(value));

// Local summer time 'HH:mm' on DATE -> stored ISO.
const iso = hhmm => {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(Date.parse(`${DATE}T00:00:00.000Z`) + ((h - 2) * 60 + m) * 60000).toISOString();
};

const det = (kind, hhmm, extra = {}) => {
  const d = {
    source: 'adsb', kind, time: iso(hhmm), address: '4b0001', addressType: 'icao', registration: 'HBXYZ',
    category: 'unknown', ingestedAt: 1, ...extra,
  };
  return [detectionId(d.source, d.addressType, d.address, d.kind, Date.parse(d.time) / 1000), d];
};
const dep = (key, hhmm, extra = {}) => ({ type: 'departure', key, dateTime: iso(hhmm), immatriculation: 'HB-XYZ', ...extra });
const arr = (key, hhmm, extra = {}) => ({ type: 'arrival', key, dateTime: iso(hhmm), immatriculation: 'HB-XYZ', ...extra });

// A day with a row of every kind match.js writes: matched (with
// deviations), count_differs, missing (with a review), not_expected,
// tow plane (count_differs, with movements and prefill), superseded (with a
// review history) and not_detected.
function fullMatch() {
  const tow = i => det('touch_and_go', `11:${String(10 + i * 2).padStart(2, '0')}`, {
    source: 'ogn', addressType: 'flarm', address: 'dd2001', registration: 'HBTOW1', category: 'powered',
    towing: true, runway: '30', aircraftType: 'Piper PA-25',
  });
  const [missingId, missing] = det('takeoff', '14:00', {
    address: '4b0003', registration: 'HBTST3', runway: '30', sector: 'W', aircraftType: 'C172',
  });
  missing.review = {
    status: 'in_clarification', note: 'Angerufen', updatedAt: 1000, updatedBy: BY,
    history: { '1000_0': { action: 'contact', status: 'in_clarification', at: 1000, by: BY } },
  };
  const [supersededId, superseded] = det('takeoff', '16:00', { address: '4b0005', registration: 'HBTST5' });
  superseded.superseded = true;
  superseded.supersededAt = 3000;
  superseded.review = {
    status: 'done', resolution: 'false_alarm', reason: 'no_movement', updatedAt: 2000, updatedBy: BY,
    history: { '2000_0': { action: 'close', status: 'done', at: 2000, by: BY } },
  };
  const detections = [
    det('landing', '10:03', { runway: '12', sector: 'N' }),
    det('landing', '08:00', { address: '4b0002', registration: 'HBTST2' }),
    det('landing', '08:30', { address: '4b0002', registration: 'HBTST2' }),
    det('landing', '09:02', { address: '4b0002', registration: 'HBTST2' }),
    [missingId, missing],
    det('landing', '13:00', {
      source: 'ogn', addressType: 'flarm', address: 'dd1001', registration: 'HB1234', category: 'glider', towed: true,
    }),
    tow(0), tow(1), tow(2), tow(3),
    [supersededId, superseded],
  ];
  const movements = [
    arr('a1', '10:00', { runway: '30', arrivalRoute: 'W', landingCount: 1 }),
    arr('a2', '09:00', { immatriculation: 'HB-TST2' }),
    dep('d9', '12:00', { immatriculation: 'HB-ABC', flightType: 'private', aircraftType: 'DR40' }),
    // Clearly fewer landings than the tow plane flew: a count_differs tow
    // row with its movements and a prefill
    arr('aTow', '11:20', { immatriculation: 'HB-TOW1', landingCount: 1 }),
  ];
  const coverage = { startAt: '2026-07-13T22:00:00.000Z', endAt: '2026-07-14T21:59:59.999Z', complete: true };
  return computeDayMatch({
    date: DATE,
    detections: Object.fromEntries(detections),
    sources: { adsb: { coverage }, ogn: { coverage } },
    movements,
    addressMemory: {},
    cfg: DETECTION_CONFIG,
    icao: 'LSZE',
  });
}

const SUMMARY = {
  detected: 5, matched: 3, missing: 1, notExpected: 0, notDetected: 1, superseded: 0,
  open: 1, inClarification: 0, done: 0, coverage: { recorded: 4, withDetection: 3 },
};

const ROW = {
  kind: 'missing',
  status: 'open',
  sortTime: '2026-07-14T08:05:00.000Z',
  localTime: '10:05',
  detectionKind: 'takeoff',
  registration: 'HBXYZ',
  sources: { adsb: true },
  detectionIds: { [ID]: true },
  prefill: { movementType: 'departure', date: DATE, time: '10:05', immatriculation: 'HBXYZ', runway: '36' },
};

const REF = {
  type: 'arrival', key: '-Narr1', dateTime: '2026-07-14T08:40:00.000Z', localTime: '10:40',
  immatriculation: 'HBXYZ', runway: '36', route: 'west', flightType: 'private', aircraftType: 'C172',
  landingCount: 3, goAroundCount: 1,
};

describe('functions', () => {
  describe('movementDetections/domain/dayView', () => {
    describe('the rows of match.js', () => {
      const match = fullMatch();

      it('covers every row kind', () => {
        const prefixes = new Set(Object.keys(match.rows).map(id => id.slice(0, 2)));
        expect([...prefixes].sort()).toEqual(['c_', 'd_', 'm_', 'n_', 's_', 't_', 'x_']);
        // Sanity of the fixture: the fields the whitelists must keep are there
        const all = JSON.stringify(match.rows);
        ['deviations', 'counts', 'towPlane', 'prefill', 'review', 'reviewedBy', 'movements', 'movement',
          'notExpectedReason', 'detectionIds', 'sources', 'aircraftType', 'sector'].forEach(field => {
          expect(all).toContain(`"${field}"`);
        });
      });

      it('passes every row unchanged', () => {
        Object.entries(match.rows).forEach(([id, row]) => {
          expect([id, toRowView(clone(row))]).toEqual([id, row]);
        });
      });

      it('answers the rows and the summary of the day, nothing else of the match', () => {
        const stored = clone({ ...match, computedAt: 5000, seq: 42 });
        const view = toDayView({ match: stored, sources: null });
        expect(view).toEqual({ version: 42, day: { match: { rows: match.rows, summary: match.summary } } });
        const json = JSON.stringify(view);
        expect(json).not.toContain('"groups"');
        expect(json).not.toContain('"computedAt"');
        expect(json).not.toContain('"seq"');
        expect(json).not.toContain('"history"');
        expect(json).not.toContain('"state"');
      });
    });

    describe('toDayView', () => {
      it('whitelists the sources meta', () => {
        const sources = {
          adsb: {
            ingestedAt: 1, ingestedBy: { job: 'movement-detection' }, schemaVersion: 1, count: 47,
            coverage: {
              startAt: '2026-07-13T21:31:05.000Z', endAt: '2026-07-14T19:31:05.000Z',
              complete: true, scannedTraces: 61234, aircraft: 9, flights: 3, devicesDropped: 2,
            },
          },
          ogn: { count: 0, purgedAt: 1784160000000, ingestedBy: { uid: 'admin-uid' } },
          flarmnet: { count: 3 },
        };
        expect(toDayView({ match: null, sources })).toEqual({
          version: null,
          day: {
            sources: {
              adsb: { count: 47, coverage: { startAt: '2026-07-13T21:31:05.000Z', endAt: '2026-07-14T19:31:05.000Z' } },
              ogn: { count: 0, purgedAt: 1784160000000 },
            },
          },
        });
      });

      it('drops source fields of the wrong type and coverage without its times', () => {
        const sources = {
          adsb: { count: '47', purgedAt: 5, coverage: { startAt: 1, complete: true } },
          ogn: { count: 5, coverage: { endAt: '2026-07-14T19:31:05.000Z' } },
        };
        expect(toDayView({ match: null, sources }).day).toEqual({
          sources: { adsb: { purgedAt: 5 }, ogn: { count: 5, coverage: { endAt: '2026-07-14T19:31:05.000Z' } } },
        });
      });

      it('drops a source meta that is not an object and omits empty sources', () => {
        expect(toDayView({ match: { rows: {} }, sources: { adsb: true, ogn: [1] } })).toEqual({
          version: null, day: { match: { rows: {} } },
        });
      });

      it('whitelists the summary', () => {
        const summary = {
          ...SUMMARY, extra: 1, coverage: { ...SUMMARY.coverage, notCovered: 2 },
        };
        expect(toDayView({ match: { summary, rows: {} }, sources: null }).day.match.summary).toEqual(SUMMARY);
      });

      it('drops summary counts of the wrong type and a summary that is not an object', () => {
        const summary = { ...SUMMARY, detected: '5' };
        const { detected, ...rest } = SUMMARY;
        expect(toDayView({ match: { summary, rows: {} } }).day.match.summary).toEqual(rest);
        expect(toDayView({ match: { summary: 'x', rows: {} } }).day.match).toEqual({ rows: {} });
      });

      it('answers rows: {} for a match without rows', () => {
        expect(toDayView({ match: { summary: SUMMARY, seq: 3 } })).toEqual({
          version: 3, day: { match: { summary: SUMMARY, rows: {} } },
        });
      });

      it.each([
        ['nothing', {}],
        ['null values', { match: null, sources: null }],
        ['no objects', { match: 'x', sources: [1] }],
      ])('answers day null for %s', (label, input) => {
        expect(toDayView(input)).toEqual({ version: null, day: null });
      });

      it('drops match.groups, match.movements, computedAt and seq', () => {
        const day = toDayView({
          match: {
            rows: { d_x: ROW }, summary: SUMMARY, groups: { g: { kind: 'takeoff' } },
            movements: { departures_d1: { state: 'matched' } }, computedAt: 1, seq: 9,
          },
          sources: { adsb: { count: 1 } },
        });
        expect(day).toEqual({
          version: 9,
          day: { sources: { adsb: { count: 1 } }, match: { rows: { d_x: ROW }, summary: SUMMARY } },
        });
      });

      it('drops rows whose id or required fields are invalid', () => {
        const rows = {
          d_ok: ROW,
          'd ok': ROW,
          ['a'.repeat(201)]: ROW,
          d_noKind: { ...ROW, kind: undefined },
          d_noStatus: { ...ROW, status: 3 },
          d_noSortTime: { ...ROW, sortTime: undefined },
          d_noLocalTime: { ...ROW, localTime: null },
          d_notObject: 'x',
        };
        expect(Object.keys(toDayView({ match: { rows } }).day.match.rows)).toEqual(['d_ok']);
      });
    });

    describe('versionOf and versionOfSeq', () => {
      it.each([
        [7, 7],
        [1, 1],
        [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
        [0, null],
        [-1, null],
        [1.5, null],
        ['7', null],
        [2 ** 53, null],
        [null, null],
        [undefined, null],
        [{}, null],
      ])('reads %p as %p', (seq, version) => {
        expect(versionOfSeq(seq)).toBe(version);
        expect(versionOf(seq === undefined ? {} : { seq })).toBe(version);
      });

      it('answers null for a match that is not an object', () => {
        expect(versionOf(null)).toBeNull();
        expect(versionOf(undefined)).toBeNull();
        expect(versionOf(7)).toBeNull();
        expect(versionOf([7])).toBeNull();
      });
    });

    describe('toRowView', () => {
      it('keeps every documented field', () => {
        const row = {
          ...ROW,
          resolution: 'recorded', reason: 'other', note: 'Notiz', address: '4b0001', addressType: 'icao',
          aircraftType: 'C172', runway: '36', sector: 'W', notExpectedReason: 'category', reviewedAt: 5,
          reviewedBy: BY, linkLost: true, towPlane: true,
          sources: { adsb: true, ogn: true },
          detectionIds: { [ID]: true, [ID2]: true },
          review: { status: 'done', resolution: 'false_alarm', reason: 'other', note: 'n', updatedAt: 4, updatedBy: BY },
          movement: REF,
          movements: { 'arrivals_-Narr1': REF, 'departures_-Ndep1': { ...REF, type: 'departure', key: '-Ndep1' } },
          counts: { recordedLandings: 1, detectedLandings: 3 },
          deviations: {
            timeDiffMin: -3, runway: { recorded: '36', detected: '18' }, route: { recorded: 'W', detected: 'N' },
            partial: 'landing',
          },
        };
        expect(toRowView(clone(row))).toEqual(row);
      });

      it('drops unknown fields at every level', () => {
        const row = {
          ...ROW,
          groups: ['g1'],
          phone: '+41790000000',
          reviewedBy: { ...BY, name: 'Ada' },
          review: { status: 'open', history: { '1_0': { by: BY } }, ip: '1.2.3.4' },
          movement: { ...REF, firstname: 'Erika', phone: '+41790000000', state: 'matched' },
          prefill: { ...ROW.prefill, email: 'pilot@example.ch' },
          counts: { recordedLandings: 1, detectedLandings: 3, extra: 1 },
          deviations: { timeDiffMin: 1, extra: true },
        };
        expect(toRowView(row)).toEqual({
          ...ROW,
          reviewedBy: BY,
          review: { status: 'open' },
          movement: REF,
          counts: { recordedLandings: 1, detectedLandings: 3 },
          deviations: { timeDiffMin: 1 },
        });
      });

      it('drops fields of the wrong type', () => {
        const row = {
          ...ROW,
          note: 5, linkLost: 'yes', towPlane: false, reviewedAt: '5', registration: ['HBXYZ'],
          counts: { recordedLandings: '1', detectedLandings: 3 },
          reviewedBy: { email: 'admin@example.ch' },
          review: { resolution: 'linked' },
        };
        const { registration, ...withoutRegistration } = ROW;
        expect(toRowView(row)).toEqual(withoutRegistration);
      });

      it('keeps only valid detection ids, sources and movement refs', () => {
        const row = {
          ...ROW,
          detectionIds: { [ID]: true, 'not an id': true, [ID2]: 'yes', ADSB_ICAO_4B0001_T_1: true },
          sources: { adsb: true, ogn: 1, flarm: true },
          movements: {
            'arrivals_-Narr1': REF,
            'flights_-Nx': REF,
            'departures_-Nbad': { ...REF, type: 'flight' },
            'departures_-Nkey': { ...REF, key: 'a/b' },
            'departures_-Nnotime': { ...REF, dateTime: undefined },
          },
          movement: { ...REF, localTime: 10 },
        };
        expect(toRowView(clone(row))).toEqual({
          ...ROW,
          detectionIds: { [ID]: true },
          sources: { adsb: true },
          movements: { 'arrivals_-Narr1': REF },
        });
      });

      it('omits maps that are empty after filtering', () => {
        const row = { ...ROW, detectionIds: { x: true }, sources: { flarm: true }, movements: { x: REF } };
        const { detectionIds, sources, ...rest } = ROW;
        expect(toRowView(row)).toEqual(rest);
      });

      it('drops an invalid prefill', () => {
        [
          { ...ROW.prefill, movementType: 'flight' },
          { ...ROW.prefill, time: undefined },
          { ...ROW.prefill, date: 20260714 },
          'x',
        ].forEach(prefill => {
          const { prefill: dropped, ...rest } = ROW;
          expect(toRowView({ ...ROW, prefill })).toEqual(rest);
        });
      });

      it('keeps the documented prefill fields only, each of its type', () => {
        const prefill = {
          movementType: 'arrival', date: DATE, time: '11:16', immatriculation: 'HBTOW1', aircraftType: 'PA25',
          runway: '30', departureRoute: 'W', arrivalRoute: 'circuits', location: 'LSZE', flightType: 'aerotow',
          landingCount: 4,
        };
        expect(toRowView({ ...ROW, prefill: { ...prefill, phone: '+41', mtow: 900 } }).prefill).toEqual(prefill);
        const { landingCount, ...withoutCount } = prefill;
        expect(toRowView({ ...ROW, prefill: { ...prefill, landingCount: '4' } }).prefill).toEqual(withoutCount);
      });

      it('answers null for a row that is not an object or lacks a required field', () => {
        expect(toRowView(null)).toBeNull();
        expect(toRowView('x')).toBeNull();
        expect(toRowView({ ...ROW, kind: undefined })).toBeNull();
      });
    });

    describe('toRowPrefillView', () => {
      it('answers the detection ids and the prefill only', () => {
        const row = { ...ROW, review: { status: 'open' }, note: 'n', movement: REF, detectionIds: { [ID]: true, [ID2]: true } };
        expect(toRowPrefillView(clone(row))).toEqual({ detectionIds: { [ID]: true, [ID2]: true }, prefill: ROW.prefill });
      });

      it('answers detectionIds {} without ids and no prefill without a valid one', () => {
        expect(toRowPrefillView({ kind: 'missing' })).toEqual({ detectionIds: {} });
        expect(toRowPrefillView({ detectionIds: { bad: true }, prefill: { movementType: 'x' } })).toEqual({ detectionIds: {} });
      });

      it('answers null for a row that is not an object', () => {
        [null, undefined, 'x', 3, ['a']].forEach(row => expect(toRowPrefillView(row)).toBeNull());
      });
    });

    it('uses the detection id pattern of the action route', () => {
      expect(DETECTION_ID_RE.test(ID)).toBe(true);
      expect(DETECTION_ID_RE.test(ID2)).toBe(true);
    });
  });
});
