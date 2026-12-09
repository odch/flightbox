/** @jest-environment node */
'use strict';

const { computeDayMatch, ognPurgeHints } = require('./match');
const { detectionId } = require('./model');

// Synthetic data only: registrations HBXYZ/HBTST1/..., addresses 4b0001...
const DATE = '2026-07-14'; // CEST, UTC+2

// Local summer time 'HH:mm[:ss]' on DATE -> stored ISO.
function iso(hhmm, date = DATE) {
  const [h, m, s = '0'] = hhmm.split(':');
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + ((Number(h) - 2) * 60 + Number(m)) * 60000 + Number(s) * 1000)
    .toISOString();
}

const CFG = {
  timeZone: 'Europe/Zurich',
  runways: [{ name: '12', headingDeg: 120 }, { name: '30', headingDeg: 300 }],
  departureSectors: [{ name: 'W', fromDeg: 270, toDeg: 330 }, { name: 'N', fromDeg: 330, toDeg: 45 }, { name: 'O', fromDeg: 45, toDeg: 200 }],
  arrivalSectors: [{ name: 'W', fromDeg: 270, toDeg: 330 }, { name: 'N', fromDeg: 330, toDeg: 45 }, { name: 'O', fromDeg: 45, toDeg: 200 }],
  ogn: { enabled: true, airfieldCode: 'LSZE', maxAgeH: 24 },
  matching: { timeToleranceMin: 30, absorbBeforeMin: 120, absorbAfterMin: 30, duplicateWindowS: 300 },
  gliders: {
    aerotowed: 'not_expected',
    untowed: 'not_expected',
    selfLaunchRegistrations: [],
    towPlanes: 'daily_count',
    towCountTolerance: 1,
    towPlaneRegistrations: [],
  },
  notExpectedCategories: ['other'],
  retentionDays: 90,
  ognRetentionDays: 7,
};

const ADSB_SOURCE = { coverage: { startAt: '2026-07-14T00:00:00.000Z', endAt: '2026-07-14T21:59:59.999Z', complete: true } };

// A detection; `id` is computed like the ingest does.
function det(kind, hhmm, extra = {}) {
  const d = {
    source: 'adsb',
    kind,
    time: iso(hhmm, extra.date),
    address: '4b0001',
    addressType: 'icao',
    registration: 'HBXYZ',
    category: 'unknown',
    ingestedAt: 1,
    ...extra,
  };
  delete d.date;
  if (d.registration === null) delete d.registration;
  const id = extra.id || detectionId(d.source, d.addressType, d.address, d.kind, Date.parse(d.time) / 1000);
  delete d.id;
  return [id, d];
}

const dep = (key, hhmm, extra = {}) => ({ type: 'departure', key, dateTime: iso(hhmm), immatriculation: 'HB-XYZ', ...extra });
const arr = (key, hhmm, extra = {}) => ({ type: 'arrival', key, dateTime: iso(hhmm), immatriculation: 'HB-XYZ', ...extra });

function run({ detections = [], movements = [], sources = { adsb: ADSB_SOURCE }, addressMemory = {}, cfg = CFG, date = DATE }) {
  const result = computeDayMatch({
    date,
    detections: Object.fromEntries(detections),
    sources,
    movements,
    addressMemory,
    cfg,
    icao: 'LSZE',
  });
  // Plain data only: no undefined anywhere (the RTDB rejects it).
  // toStrictEqual: toEqual would ignore properties set to undefined.
  expect(JSON.parse(JSON.stringify(result))).toStrictEqual(result);
  return result;
}

const kinds = result => Object.fromEntries(Object.entries(result.rows).map(([id, row]) => [id, row.kind]));
const idOf = entry => entry[0];

const review = (status, extra = {}) => ({
  status, updatedAt: 1000, updatedBy: { uid: 'admin-uid', email: 'admin@example.ch' }, ...extra,
});

describe('functions', () => {
  describe('movementDetections/match', () => {
    describe('1:1 matching', () => {
      it('matches the nearest detection within 30 minutes', () => {
        const t = det('takeoff', '10:00', { runway: '30', sector: 'W' });
        const result = run({ detections: [t], movements: [dep('d1', '10:20', { runway: '30', departureRoute: 'W' })] });
        expect(kinds(result)).toEqual({ m_departure_d1: 'matched' });
        expect(result.rows.m_departure_d1).toMatchObject({
          status: 'matched',
          resolution: 'auto',
          detectionKind: 'takeoff',
          registration: 'HBXYZ',
          sortTime: iso('10:00'),
          localTime: '10:00',
          sources: { adsb: true },
          detectionIds: { [idOf(t)]: true },
          movement: { type: 'departure', key: 'd1', localTime: '10:20', immatriculation: 'HB-XYZ', runway: '30', route: 'W' },
          deviations: { timeDiffMin: -20 },
        });
        expect(result.movements.departures_d1).toMatchObject({ state: 'matched', rowId: 'm_departure_d1' });
      });

      it('does not match at 31 minutes', () => {
        const t = det('takeoff', '10:00');
        const result = run({ detections: [t], movements: [dep('d1', '10:31')] });
        expect(kinds(result)).toEqual({ [`d_${idOf(t)}`]: 'missing', n_departure_d1: 'not_detected' });
        expect(run({ detections: [t], movements: [dep('d1', '10:30')] }).rows.m_departure_d1).toBeDefined();
      });

      it('prefers the globally closer pair over the time order of the movements', () => {
        const t = det('takeoff', '10:08');
        const result = run({ detections: [t], movements: [dep('a', '10:00'), dep('b', '10:10')] });
        expect(result.rows.m_departure_b).toBeDefined();
        expect(result.rows.n_departure_a).toBeDefined();
      });

      it('assigns two detections to two movements without crossing', () => {
        const t1 = det('takeoff', '10:12');
        const t2 = det('takeoff', '10:25');
        const result = run({ detections: [t1, t2], movements: [dep('a', '10:00'), dep('b', '10:20')] });
        expect(Object.keys(result.rows.m_departure_a.detectionIds)).toEqual([idOf(t1)]);
        expect(Object.keys(result.rows.m_departure_b.detectionIds)).toEqual([idOf(t2)]);
      });

      it('compares normalized registrations', () => {
        const t = det('takeoff', '10:00', { registration: 'HBXYZ' });
        const result = run({ detections: [t], movements: [dep('d1', '10:00', { immatriculation: 'hb-xyz' })] });
        expect(result.rows.m_departure_d1).toBeDefined();
      });

      it('does not match a landing to a departure', () => {
        const l = det('landing', '10:00');
        const result = run({ detections: [l], movements: [dep('d1', '10:00')] });
        expect(kinds(result)).toEqual({ [`d_${idOf(l)}`]: 'missing', n_departure_d1: 'not_detected' });
      });

      it('does not match another registration', () => {
        const t = det('takeoff', '10:00', { registration: 'HBTST1', address: '4b0002' });
        const result = run({ detections: [t], movements: [dep('d1', '10:00')] });
        expect(result.rows[`d_${idOf(t)}`].kind).toBe('missing');
      });
    });

    describe('deviations', () => {
      it('reports runway, route and a positive time difference', () => {
        const l = det('landing', '10:03', { runway: '12', sector: 'N' });
        const result = run({ detections: [l], movements: [arr('a1', '10:00', { runway: '30', arrivalRoute: 'W' })] });
        expect(result.rows.m_arrival_a1.deviations).toEqual({
          timeDiffMin: 3,
          runway: { recorded: '30', detected: '12' },
          route: { recorded: 'W', detected: 'N' },
        });
      });

      it('ignores the route of circuits and equal values', () => {
        const t = det('takeoff', '10:00', { runway: '30', sector: 'N' });
        const result = run({
          detections: [t],
          movements: [dep('d1', '10:00', { runway: '30', departureRoute: 'circuits' })],
        });
        expect(result.rows.m_departure_d1.deviations).toEqual({ timeDiffMin: 0 });
      });

      it('marks a touch-and-go matched with one part only as partial', () => {
        const g = det('touch_and_go', '10:00', { minAglFt: 12 });
        const result = run({ detections: [g], movements: [dep('d1', '10:01')] });
        expect(result.rows.m_departure_d1.deviations).toEqual({ timeDiffMin: -1, partial: 'landing' });
        const arrival = run({ detections: [g], movements: [arr('a1', '10:01')] });
        expect(arrival.rows.m_arrival_a1.deviations.partial).toBe('takeoff');
      });

      it('shows a touch-and-go matched to an arrival and a departure in both rows', () => {
        const g = det('touch_and_go', '10:00');
        const result = run({ detections: [g], movements: [arr('a1', '09:59'), dep('d1', '10:01')] });
        expect(result.rows.m_arrival_a1.detectionIds).toEqual({ [idOf(g)]: true });
        expect(result.rows.m_departure_d1.detectionIds).toEqual({ [idOf(g)]: true });
        expect(result.rows.m_arrival_a1.deviations.partial).toBeUndefined();
        expect(result.summary).toMatchObject({ detected: 1, matched: 1, missing: 0 });
      });
    });

    describe('absorbers (circuits, several landings)', () => {
      it('absorbs takeoff, touch-and-goes and landing of a circuits arrival', () => {
        const dets = [det('takeoff', '10:00'), det('touch_and_go', '10:08'), det('touch_and_go', '10:16'), det('landing', '10:24')];
        const result = run({
          detections: dets,
          movements: [arr('a1', '10:24', { arrivalRoute: 'circuits', landingCount: 3, location: 'LSZE' })],
        });
        expect(kinds(result)).toEqual({ m_arrival_a1: 'matched' });
        expect(result.rows.m_arrival_a1).toMatchObject({
          detectionKind: 'mixed',
          counts: { recordedLandings: 3, detectedLandings: 3 },
          sortTime: iso('10:00'),
        });
        expect(Object.keys(result.rows.m_arrival_a1.detectionIds)).toHaveLength(4);
        expect(result.rows.m_arrival_a1.deviations).toBeUndefined();
      });

      it('counts go-arounds as landings of an absorber', () => {
        const dets = [det('landing', '10:00'), det('landing', '10:10')];
        const result = run({ detections: dets, movements: [arr('a1', '10:10', { landingCount: 1, goAroundCount: 1 })] });
        expect(kinds(result)).toEqual({ m_arrival_a1: 'matched' });
        expect(result.rows.m_arrival_a1.counts).toEqual({ recordedLandings: 2, detectedLandings: 2 });
      });

      it('matches 3 detected landings to an arrival with landingCount 3', () => {
        const dets = [det('landing', '10:00'), det('landing', '10:10'), det('landing', '10:20')];
        const result = run({ detections: dets, movements: [arr('a1', '10:20', { landingCount: 3 })] });
        expect(kinds(result)).toEqual({ m_arrival_a1: 'matched' });
      });

      it('reports extra landings of an absorber as count_differs', () => {
        const dets = [det('landing', '10:00'), det('landing', '10:10'), det('landing', '10:20')];
        const result = run({ detections: dets, movements: [arr('a1', '10:20', { landingCount: 2 })] });
        expect(kinds(result)).toEqual({ m_arrival_a1: 'matched', c_arrival_a1: 'count_differs' });
        expect(result.rows.c_arrival_a1).toMatchObject({
          status: 'open',
          counts: { recordedLandings: 2, detectedLandings: 3 },
          detectionIds: { [idOf(dets[0])]: true },
          movement: { key: 'a1' },
        });
        expect(result.rows.c_arrival_a1.prefill).toBeUndefined();
        expect(result.summary.missing).toBe(1);
      });

      it('leaves a takeoff after a circuits arrival missing when the takeoff capacity is used', () => {
        const dets = [det('takeoff', '10:00'), det('landing', '10:10'), det('takeoff', '10:30')];
        const result = run({
          detections: dets,
          movements: [arr('a1', '10:10', { arrivalRoute: 'circuits', landingCount: 1 })],
        });
        expect(kinds(result)).toEqual({ m_arrival_a1: 'matched', [`d_${idOf(dets[2])}`]: 'missing' });
        expect(result.rows[`d_${idOf(dets[2])}`].prefill.movementType).toBe('departure');
      });

      it('lowers the takeoff capacity of circuits by the matched circuits departure', () => {
        const dets = [
          det('takeoff', '10:00'), det('touch_and_go', '10:08'), det('touch_and_go', '10:16'),
          det('landing', '10:24'), det('takeoff', '10:50'),
        ];
        const result = run({
          detections: dets,
          movements: [
            dep('d1', '10:00', { departureRoute: 'circuits' }),
            arr('a1', '10:24', { arrivalRoute: 'circuits', landingCount: 3 }),
          ],
        });
        expect(kinds(result)).toEqual({
          m_departure_d1: 'matched',
          m_arrival_a1: 'matched',
          [`d_${idOf(dets[4])}`]: 'missing',
        });
        expect(Object.keys(result.rows.m_departure_d1.detectionIds)).toEqual([idOf(dets[0])]);
        expect(Object.keys(result.rows.m_arrival_a1.detectionIds).sort())
          .toEqual([idOf(dets[1]), idOf(dets[2]), idOf(dets[3])].sort());
        expect(result.summary).toMatchObject({ detected: 5, matched: 4, missing: 1 });
      });

      it('reports extra landings around a regular arrival as count_differs (1 recorded, 3 detected)', () => {
        const dets = [det('landing', '10:00'), det('landing', '10:30'), det('landing', '11:02')];
        const result = run({ detections: dets, movements: [arr('a1', '11:00')] });
        expect(kinds(result)).toEqual({ m_arrival_a1: 'matched', c_arrival_a1: 'count_differs' });
        expect(Object.keys(result.rows.m_arrival_a1.detectionIds)).toEqual([idOf(dets[2])]);
        expect(result.rows.c_arrival_a1).toMatchObject({
          counts: { recordedLandings: 1, detectedLandings: 3 },
          detectionIds: { [idOf(dets[0])]: true, [idOf(dets[1])]: true },
        });
        expect(result.summary.missing).toBe(2);
      });

      it('keeps a pure takeoff near a regular arrival as a missing departure', () => {
        const dets = [det('takeoff', '10:40'), det('landing', '11:00')];
        const result = run({ detections: dets, movements: [arr('a1', '11:00')] });
        expect(kinds(result)).toEqual({ m_arrival_a1: 'matched', [`d_${idOf(dets[0])}`]: 'missing' });
      });

      it('assigns two circuits sessions of one aircraft to their own arrivals', () => {
        const dets = [
          det('takeoff', '09:40'), det('touch_and_go', '09:50'), det('landing', '10:00'),
          det('takeoff', '10:15'), det('touch_and_go', '10:20'), det('touch_and_go', '10:25'), det('landing', '10:35'),
        ];
        const result = run({
          detections: dets,
          movements: [
            dep('d1', '09:40', { departureRoute: 'circuits' }),
            arr('a1', '10:00', { arrivalRoute: 'circuits', landingCount: 2 }),
            dep('d2', '10:15', { departureRoute: 'circuits' }),
            arr('a2', '10:35', { arrivalRoute: 'circuits', landingCount: 3 }),
          ],
        });
        expect(kinds(result)).toEqual({
          m_departure_d1: 'matched', m_arrival_a1: 'matched', m_departure_d2: 'matched', m_arrival_a2: 'matched',
        });
        expect(Object.keys(result.rows.m_arrival_a1.detectionIds).sort()).toEqual([idOf(dets[1]), idOf(dets[2])].sort());
        expect(result.rows.m_arrival_a1.counts).toEqual({ recordedLandings: 2, detectedLandings: 2 });
        expect(Object.keys(result.rows.m_arrival_a2.detectionIds).sort())
          .toEqual([idOf(dets[4]), idOf(dets[5]), idOf(dets[6])].sort());
        expect(result.rows.m_arrival_a2.counts).toEqual({ recordedLandings: 3, detectedLandings: 3 });
        expect(result.summary).toMatchObject({ detected: 7, matched: 7, missing: 0, open: 0 });
      });

      it('puts the excess of consecutive absorbers on the nearest one', () => {
        const dets = [
          det('landing', '10:00'), det('landing', '10:10'), det('landing', '10:20'),
          det('landing', '10:40'), det('landing', '10:50'),
        ];
        const result = run({
          detections: dets,
          movements: [arr('a1', '10:10', { landingCount: 2 }), arr('a2', '10:50', { landingCount: 2 })],
        });
        // 10:20 is nearer to a1 (10 min) than to a2 (30 min)
        expect(kinds(result)).toEqual({ m_arrival_a1: 'matched', m_arrival_a2: 'matched', c_arrival_a1: 'count_differs' });
        expect(result.rows.c_arrival_a1).toMatchObject({
          counts: { recordedLandings: 2, detectedLandings: 3 },
          detectionIds: { [idOf(dets[2])]: true },
        });
        expect(Object.keys(result.rows.m_arrival_a2.detectionIds).sort()).toEqual([idOf(dets[3]), idOf(dets[4])].sort());
      });

      it('keeps a takeoff after the final landing of an absorber as a missing departure', () => {
        const dets = [det('takeoff', '09:00'), det('touch_and_go', '09:30'), det('landing', '10:00'), det('takeoff', '10:20')];
        const result = run({
          detections: dets,
          movements: [dep('d1', '09:00'), arr('a1', '10:00', { arrivalRoute: 'W', landingCount: 2 })],
        });
        expect(kinds(result)).toEqual({
          m_departure_d1: 'matched', m_arrival_a1: 'matched', [`d_${idOf(dets[3])}`]: 'missing',
        });
        expect(Object.keys(result.rows.m_arrival_a1.detectionIds).sort()).toEqual([idOf(dets[1]), idOf(dets[2])].sort());
        expect(result.rows[`d_${idOf(dets[3])}`].prefill.movementType).toBe('departure');
        expect(result.summary.missing).toBe(1);
      });

      it('still absorbs a stop-and-go takeoff after the recorded arrival time but before an absorbed landing', () => {
        const dets = [det('landing', '10:00'), det('takeoff', '10:02'), det('landing', '10:10')];
        const result = run({ detections: dets, movements: [arr('a1', '10:01', { landingCount: 2 })] });
        expect(kinds(result)).toEqual({ m_arrival_a1: 'matched' });
        expect(Object.keys(result.rows.m_arrival_a1.detectionIds)).toHaveLength(3);
      });

      it('does not take a landing outside the absorber window', () => {
        const dets = [det('landing', '08:59'), det('landing', '11:00')];
        const result = run({ detections: dets, movements: [arr('a1', '11:00')] });
        expect(kinds(result)).toEqual({ m_arrival_a1: 'matched', [`d_${idOf(dets[0])}`]: 'missing' });
      });
    });

    describe('cross-source groups', () => {
      it('merges an ADS-B touch-and-go with an OGN landing and takeoff', () => {
        const g = det('touch_and_go', '10:00:00');
        const l = det('landing', '09:59:40', { source: 'ogn', addressType: 'flarm', address: 'dd0001', category: 'powered' });
        const t = det('takeoff', '10:00:30', { source: 'ogn', addressType: 'flarm', address: 'dd0001', category: 'powered' });
        const result = run({ detections: [g, l, t] });
        expect(Object.keys(result.rows)).toEqual([`d_${idOf(g)}`]);
        expect(result.rows[`d_${idOf(g)}`]).toMatchObject({
          detectionKind: 'touch_and_go',
          sources: { adsb: true, ogn: true },
          detectionIds: { [idOf(g)]: true, [idOf(l)]: true, [idOf(t)]: true },
        });
        expect(result.groups[idOf(g)].detectionIds).toEqual({ [idOf(g)]: true, [idOf(l)]: true, [idOf(t)]: true });
        expect(result.summary.detected).toBe(1);
      });

      it('merges them as well when both OGN events lie before the ADS-B touch-and-go time', () => {
        const l = det('landing', '10:00:00', { source: 'ogn', addressType: 'flarm', address: 'dd0001', category: 'powered' });
        const t = det('takeoff', '10:00:30', { source: 'ogn', addressType: 'flarm', address: 'dd0001', category: 'powered' });
        const g = det('touch_and_go', '10:00:45');
        const result = run({ detections: [l, t, g], movements: [arr('a1', '10:00')] });
        expect(Object.keys(result.groups)).toEqual([idOf(g)]);
        expect(result.groups[idOf(g)].detectionIds).toEqual({ [idOf(g)]: true, [idOf(l)]: true, [idOf(t)]: true });
        expect(kinds(result)).toEqual({ m_arrival_a1: 'matched' });
        expect(result.summary).toMatchObject({ detected: 1, missing: 0, open: 0 });
      });

      it('does not merge a second OGN landing into a touch-and-go group that has one', () => {
        const ogn = { source: 'ogn', addressType: 'flarm', address: 'dd0001', category: 'powered' };
        const l1 = det('landing', '10:00:00', ogn);
        const l2 = det('landing', '10:01:00', ogn);
        const g = det('touch_and_go', '10:00:40');
        const result = run({ detections: [l1, l2, g] });
        expect(Object.keys(result.groups)).toHaveLength(2);
      });

      it('keeps detections outside the duplicate window apart', () => {
        const g = det('touch_and_go', '10:00:00');
        const l = det('landing', '09:54:59', { source: 'ogn', addressType: 'flarm', address: 'dd0001' });
        const result = run({ detections: [g, l] });
        expect(Object.keys(result.rows)).toHaveLength(2);
      });

      it('joins the nearest eligible group', () => {
        const g1 = det('touch_and_go', '10:00:00');
        const g2 = det('touch_and_go', '10:04:00');
        const l = det('landing', '10:04:30', { source: 'ogn', addressType: 'flarm', address: 'dd0001' });
        const result = run({ detections: [g1, g2, l] });
        expect(result.groups[idOf(g2)].detectionIds).toEqual({ [idOf(g2)]: true, [idOf(l)]: true });
        expect(result.groups[idOf(g1)].detectionIds).toEqual({ [idOf(g1)]: true });
      });

      it('groups ADS-B and OGN of the same ICAO address without registration', () => {
        const a = det('takeoff', '10:00:00', { registration: null });
        const o = det('takeoff', '10:00:20', { source: 'ogn', registration: null });
        const result = run({ detections: [a, o] });
        expect(Object.keys(result.groups)).toEqual([idOf(a)]);
        expect(result.rows[`d_${idOf(a)}`]).toMatchObject({ address: '4b0001', addressType: 'icao' });
        expect(result.rows[`d_${idOf(a)}`].registration).toBeUndefined();
      });

      it('never groups two detections of one source', () => {
        const a = det('takeoff', '10:00:00');
        const b = det('takeoff', '10:01:00', { address: '4b0009' });
        const result = run({ detections: [a, b] });
        expect(Object.keys(result.groups)).toHaveLength(2);
      });

      it('uses the OGN category and the ADS-B primary', () => {
        const a = det('landing', '10:00:00', { runway: '30', sector: 'W' });
        const o = det('landing', '10:00:20', { source: 'ogn', addressType: 'flarm', address: 'dd0001', category: 'other' });
        const result = run({ detections: [a, o] });
        expect(result.rows[`x_${idOf(a)}`]).toMatchObject({ kind: 'not_expected', notExpectedReason: 'category', runway: '30' });
      });
    });

    describe('gliders and expectation', () => {
      const glider = (kind, hhmm, extra = {}) => det(kind, hhmm, {
        source: 'ogn', addressType: 'flarm', address: 'dd1001', registration: 'HB1234', category: 'glider', ...extra,
      });

      it('does not expect towed glider flights', () => {
        const l = glider('landing', '11:00', { towed: true });
        const result = run({ detections: [l] });
        expect(result.rows[`x_${idOf(l)}`]).toMatchObject({
          kind: 'not_expected', status: 'done', resolution: 'not_expected', notExpectedReason: 'aerotowed',
        });
        expect(result.summary).toMatchObject({ detected: 0, notExpected: 1, open: 0, done: 1 });
      });

      it('expects towed glider flights with aerotowed expected', () => {
        const l = glider('landing', '11:00', { towed: true });
        const cfg = { ...CFG, gliders: { ...CFG.gliders, aerotowed: 'expected' } };
        expect(run({ detections: [l], cfg }).rows[`d_${idOf(l)}`].kind).toBe('missing');
      });

      it('does not expect untowed gliders by default', () => {
        const t = glider('takeoff', '11:00');
        expect(run({ detections: [t] }).rows[`x_${idOf(t)}`].notExpectedReason).toBe('untowed_glider');
      });

      it('expects untowed gliders on the self-launch list', () => {
        const t = glider('takeoff', '11:00');
        const cfg = { ...CFG, gliders: { ...CFG.gliders, selfLaunchRegistrations: ['HB1234'] } };
        expect(run({ detections: [t], cfg }).rows[`d_${idOf(t)}`].kind).toBe('missing');
      });

      it('accepts the packinized empty self-launch list', () => {
        const t = glider('takeoff', '11:00');
        const cfg = { ...CFG, gliders: { ...CFG.gliders, selfLaunchRegistrations: {}, towPlaneRegistrations: {} } };
        expect(run({ detections: [t], cfg }).rows[`x_${idOf(t)}`]).toBeDefined();
      });

      it('expects untowed gliders with a movement that day, so an extra flight is missing', () => {
        const t1 = glider('takeoff', '10:00');
        const t2 = glider('takeoff', '15:00');
        const result = run({ detections: [t1, t2], movements: [dep('d1', '10:05', { immatriculation: 'HB-1234' })] });
        expect(kinds(result)).toEqual({ m_departure_d1: 'matched', [`d_${idOf(t2)}`]: 'missing' });
      });

      it('expects untowed gliders with untowed expected', () => {
        const t = glider('takeoff', '11:00');
        const cfg = { ...CFG, gliders: { ...CFG.gliders, untowed: 'expected' } };
        expect(run({ detections: [t], cfg }).rows[`d_${idOf(t)}`].kind).toBe('missing');
      });

      it('matches a recorded towed glider arrival to its not-expected landing (Pass 4)', () => {
        const l = glider('landing', '11:00', { towed: true });
        const result = run({ detections: [l], movements: [arr('a1', '11:04', { immatriculation: 'HB-1234' })] });
        expect(kinds(result)).toEqual({ m_arrival_a1: 'matched' });
        expect(result.rows.m_arrival_a1.resolution).toBe('auto');
        expect(result.summary).toMatchObject({
          detected: 0, matched: 0, notExpected: 0, notDetected: 0, coverage: { recorded: 1, withDetection: 1 },
        });
      });

      it('keeps an unmatched not-expected group as x_ row', () => {
        const l = glider('landing', '11:00', { towed: true });
        const result = run({ detections: [l], movements: [arr('a1', '14:00', { immatriculation: 'HB-1234' })] });
        expect(kinds(result)).toEqual({ [`x_${idOf(l)}`]: 'not_expected', n_arrival_a1: 'not_detected' });
      });

      it('does not expect the configured categories', () => {
        const t = det('takeoff', '11:00', { source: 'ogn', addressType: 'ogn', address: 'ee0001', category: 'other' });
        expect(run({ detections: [t] }).rows[`x_${idOf(t)}`].notExpectedReason).toBe('category');
      });

      it('copies the review of a reopened not-expected row', () => {
        const [id, l] = glider('landing', '11:00', { towed: true });
        l.review = review('open');
        const result = run({ detections: [[id, l]] });
        expect(result.rows[`x_${id}`]).toMatchObject({ kind: 'not_expected', status: 'open' });
        expect(result.summary.open).toBe(1);
      });
    });

    describe('tow planes (daily count)', () => {
      const towFlights = (n, extra = {}) => Array.from({ length: n }, (_, i) => {
        const minute = String(10 + i * 2).padStart(2, '0');
        return det('touch_and_go', `11:${minute}`, {
          source: 'ogn', addressType: 'flarm', address: 'dd2001', registration: 'HBTOW1', category: 'powered',
          towing: true, runway: i === 0 ? '12' : '30', aircraftType: 'Piper PA-25', ...extra,
        });
      });

      it('reports a tow plane without any movement as one missing row with prefill', () => {
        const dets = towFlights(4);
        const result = run({ detections: dets });
        expect(kinds(result)).toEqual({ t_HBTOW1: 'missing' });
        expect(result.rows.t_HBTOW1).toMatchObject({
          status: 'open',
          towPlane: true,
          detectionKind: 'mixed',
          counts: { recordedLandings: 0, detectedLandings: 4 },
          prefill: {
            movementType: 'arrival',
            date: DATE,
            time: '11:16',
            immatriculation: 'HBTOW1',
            aircraftType: 'Piper PA-25',
            runway: '30',
            arrivalRoute: 'circuits',
            location: 'LSZE',
            flightType: 'aerotow',
            landingCount: 4,
          },
        });
        expect(Object.keys(result.rows.t_HBTOW1.detectionIds)).toHaveLength(4);
        expect(result.summary).toMatchObject({ detected: 4, matched: 0, missing: 4, open: 1 });
      });

      it('accepts a recorded count within the tolerance', () => {
        const result = run({
          detections: towFlights(10),
          movements: [arr('a1', '12:00', { immatriculation: 'HB-TOW1', arrivalRoute: 'circuits', landingCount: 9, flightType: 'aerotow' })],
        });
        expect(kinds(result)).toEqual({ t_HBTOW1: 'matched' });
        expect(result.rows.t_HBTOW1).toMatchObject({
          status: 'matched',
          resolution: 'auto',
          counts: { recordedLandings: 9, detectedLandings: 10 },
          movements: { arrivals_a1: { key: 'a1', landingCount: 9 } },
        });
        expect(result.rows.t_HBTOW1.prefill).toBeUndefined();
        expect(result.movements.arrivals_a1).toMatchObject({ state: 'matched', rowId: 't_HBTOW1' });
        expect(result.summary).toMatchObject({ detected: 10, matched: 10, missing: 0, coverage: { withDetection: 1 } });
      });

      it('reports clearly fewer recorded landings as count_differs', () => {
        const result = run({
          detections: towFlights(10),
          movements: [arr('a1', '12:00', { immatriculation: 'HB-TOW1', arrivalRoute: 'circuits', landingCount: 5 })],
        });
        expect(kinds(result)).toEqual({ t_HBTOW1: 'count_differs' });
        expect(result.rows.t_HBTOW1).toMatchObject({ status: 'open', counts: { recordedLandings: 5, detectedLandings: 10 } });
        expect(result.rows.t_HBTOW1.prefill.landingCount).toBe(10);
        expect(result.movements.arrivals_a1.state).toBe('matched');
      });

      it('treats configured tow plane registrations as tow planes', () => {
        const dets = towFlights(2, { towing: false });
        const cfg = { ...CFG, gliders: { ...CFG.gliders, towPlaneRegistrations: ['HBTOW1'] } };
        expect(kinds(run({ detections: dets, cfg }))).toEqual({ t_HBTOW1: 'missing' });
      });

      it('matches tow plane movements per event in per_event mode', () => {
        const dets = towFlights(2);
        const cfg = { ...CFG, gliders: { ...CFG.gliders, towPlanes: 'per_event' } };
        const result = run({
          detections: dets,
          cfg,
          movements: [arr('a1', '11:10', { immatriculation: 'HB-TOW1' }), dep('d1', '11:12', { immatriculation: 'HB-TOW1' })],
        });
        expect(result.rows.t_HBTOW1).toBeUndefined();
        expect(result.rows.m_arrival_a1).toBeDefined();
        expect(result.rows.m_departure_d1).toBeDefined();
      });
    });

    describe('after the OGN purge', () => {
      // A tow plane seen by both sources: ADS-B and OGN (towing) per flight.
      const towDay = () => {
        const adsb = [];
        const ogn = [];
        ['09:00', '11:00', '13:00', '15:00'].forEach(hh => {
          const [h] = hh.split(':');
          [['takeoff', `${h}:00`], ['landing', `${h}:12`]].forEach(([kind, at]) => {
            adsb.push(det(kind, at, { address: '4b0009', registration: 'HBTOW', category: 'unknown' }));
            ogn.push(det(kind, `${at}:20`, {
              source: 'ogn', addressType: 'flarm', address: 'dd2009', registration: 'HBTOW', category: 'powered', towing: true,
            }));
          });
        });
        return { adsb, ogn };
      };
      const circuits = arr('aT', '15:12', { immatriculation: 'HB-TOW', arrivalRoute: 'circuits', landingCount: 4 });
      const purgedSources = retained => ({ adsb: ADSB_SOURCE, ogn: { ingestedAt: 1, purgedAt: 2, retained } });

      it('computes the hints of the remaining members and nothing for lone OGN groups', () => {
        const { adsb, ogn } = towDay();
        const lone = det('landing', '17:00', {
          source: 'ogn', addressType: 'flarm', address: 'dd1001', registration: 'HB1234', category: 'glider', towed: true,
        });
        const detections = Object.fromEntries([...adsb, ...ogn, lone]);
        const hints = ognPurgeHints({
          detections, sources: { adsb: ADSB_SOURCE }, addressMemory: {}, cfg: CFG, purgeIds: [...ogn, lone].map(idOf),
        });
        expect(hints).toEqual(Object.fromEntries(adsb.map(entry => [idOf(entry), { towing: true, category: 'powered' }])));
        // nothing purged: nothing to keep
        expect(ognPurgeHints({ detections, sources: {}, addressMemory: {}, cfg: CFG, purgeIds: [] })).toEqual({});
      });

      it('keeps a tow plane day matched once its OGN detections are gone', () => {
        const { adsb, ogn } = towDay();
        const before = run({ detections: [...adsb, ...ogn], movements: [circuits] });
        expect(kinds(before)).toEqual({ t_HBTOW: 'matched' });

        const hints = ognPurgeHints({
          detections: Object.fromEntries([...adsb, ...ogn]), sources: {}, addressMemory: {}, cfg: CFG, purgeIds: ogn.map(idOf),
        });
        const after = run({ detections: adsb, movements: [circuits], sources: purgedSources(hints) });
        expect(kinds(after)).toEqual({ t_HBTOW: 'matched' });
        expect(after.summary).toMatchObject({ missing: 0, open: 0 });

        // without the hints the ADS-B detections are matched one by one
        const lost = run({ detections: adsb, movements: [circuits], sources: purgedSources(undefined) });
        expect(lost.summary.missing).toBe(5);
      });

      it('keeps a towed glider not expected once its OGN detection is gone', () => {
        const a = det('landing', '11:00', { address: '4b1001', registration: 'HB1234', category: 'unknown' });
        const o = det('landing', '11:00:30', {
          source: 'ogn', addressType: 'flarm', address: 'dd1001', registration: 'HB1234', category: 'glider', towed: true,
        });
        expect(kinds(run({ detections: [a, o] }))).toEqual({ [`x_${idOf(a)}`]: 'not_expected' });

        const hints = ognPurgeHints({
          detections: Object.fromEntries([a, o]), sources: {}, addressMemory: {}, cfg: CFG, purgeIds: [idOf(o)],
        });
        expect(hints).toEqual({ [idOf(a)]: { towed: true, category: 'glider' } });
        const after = run({ detections: [a], sources: purgedSources(hints) });
        expect(after.rows[`x_${idOf(a)}`]).toMatchObject({ kind: 'not_expected', notExpectedReason: 'aerotowed' });
        expect(kinds(run({ detections: [a], sources: purgedSources(undefined) }))).toEqual({ [`d_${idOf(a)}`]: 'missing' });
      });
    });

    describe('manual link and unlink', () => {
      it('matches linked detections beyond the capacity and the time tolerance', () => {
        const [id1, t1] = det('takeoff', '10:00');
        t1.link = { type: 'departure', key: 'd1', by: { uid: 'admin-uid' }, at: 1500 };
        const [id2, t2] = det('takeoff', '14:00');
        t2.link = { type: 'departure', key: 'd1', by: { uid: 'admin-uid' }, at: 2000 };
        t2.review = review('done', { resolution: 'linked', updatedAt: 2000 });
        const result = run({ detections: [[id1, t1], [id2, t2]], movements: [dep('d1', '10:00')] });
        expect(kinds(result)).toEqual({ m_departure_d1: 'matched' });
        expect(result.rows.m_departure_d1).toMatchObject({
          resolution: 'linked',
          detectionIds: { [id1]: true, [id2]: true },
        });
        expect(result.rows.m_departure_d1.deviations).toBeUndefined();
      });

      it('takes the slot of the movement before the automatic matching', () => {
        const t1 = det('takeoff', '10:00');
        const [id2, t2] = det('takeoff', '14:00');
        t2.link = { type: 'departure', key: 'd1', by: { uid: 'admin-uid' }, at: 2000 };
        t2.review = review('done', { resolution: 'linked', updatedAt: 2000 });
        const result = run({ detections: [t1, [id2, t2]], movements: [dep('d1', '10:00')] });
        expect(kinds(result)).toEqual({ m_departure_d1: 'matched', [`d_${idOf(t1)}`]: 'missing' });
        expect(result.rows.m_departure_d1).toMatchObject({
          resolution: 'linked',
          reviewedAt: 2000,
          detectionIds: { [id2]: true },
          deviations: { timeDiffMin: 240 },
        });
      });

      it('links on another registration and kind', () => {
        const [id, l] = det('landing', '09:00', { registration: null, address: 'abcdef' });
        l.link = { type: 'departure', key: 'd1', by: { uid: 'admin-uid' }, at: 2000 };
        l.review = review('done', { resolution: 'recorded', updatedAt: 2000 });
        const result = run({ detections: [[id, l]], movements: [dep('d1', '12:00', { immatriculation: 'HB-TST1' })] });
        expect(result.rows.m_departure_d1).toMatchObject({ resolution: 'recorded', address: 'abcdef', addressType: 'icao' });
      });

      it('expects a linked glider', () => {
        const [id, t] = det('takeoff', '10:00', { source: 'ogn', addressType: 'flarm', address: 'dd1001', category: 'glider', towed: true });
        t.link = { type: 'departure', key: 'd1', by: { uid: 'admin-uid' }, at: 2000 };
        const result = run({ detections: [[id, t]], movements: [dep('d1', '13:00')] });
        expect(kinds(result)).toEqual({ m_departure_d1: 'matched' });
        expect(result.summary.detected).toBe(1);
      });

      it('shows a dangling link as missing with linkLost', () => {
        const [id, t] = det('takeoff', '10:00');
        t.link = { type: 'departure', key: 'gone', by: { uid: 'admin-uid' }, at: 2000 };
        t.review = review('done', { resolution: 'linked', updatedAt: 2000 });
        const result = run({ detections: [[id, t]] });
        expect(result.rows[`d_${id}`]).toMatchObject({ kind: 'missing', status: 'open', linkLost: true });
        expect(result.rows[`d_${id}`].resolution).toBeUndefined();
        expect(result.summary).toMatchObject({ missing: 1, open: 1 });
      });

      it('ignores a dangling link of a group auto-matched to another movement', () => {
        const [id, t] = det('takeoff', '10:00');
        t.link = { type: 'departure', key: 'gone', by: { uid: 'admin-uid' }, at: 2000 };
        t.review = review('done', { resolution: 'linked', updatedAt: 2000 });
        const result = run({ detections: [[id, t]], movements: [dep('d2', '10:05')] });
        expect(result.rows.m_departure_d2.resolution).toBe('auto');
      });

      it('never auto-matches an unlinked pair', () => {
        const [id, t] = det('takeoff', '10:00');
        t.unlinked = { departures_d1: { by: { uid: 'admin-uid' }, at: 2000 } };
        t.review = review('open', { updatedAt: 2000 });
        const result = run({ detections: [[id, t]], movements: [dep('d1', '10:00'), dep('d2', '10:20')] });
        expect(Object.keys(result.rows.m_departure_d2.detectionIds)).toEqual([id]);
        expect(result.rows.n_departure_d1).toBeDefined();
        const alone = run({ detections: [[id, t]], movements: [dep('d1', '10:00')] });
        expect(kinds(alone)).toEqual({ [`d_${id}`]: 'missing', n_departure_d1: 'not_detected' });
      });

      it('keeps the unlink of a member for the whole group', () => {
        const [id, a] = det('takeoff', '10:00:00');
        a.unlinked = { departures_d1: { by: { uid: 'admin-uid' }, at: 2000 } };
        const o = det('takeoff', '10:00:20', { source: 'ogn' });
        const result = run({ detections: [[id, a], o], movements: [dep('d1', '10:00')] });
        expect(result.rows[`d_${id}`].kind).toBe('missing');
      });
    });

    describe('superseded detections', () => {
      it('shows them as s_ rows only, never grouped or matched', () => {
        const [id, t] = det('takeoff', '10:00', { runway: '30' });
        t.superseded = true;
        t.supersededAt = 3000;
        t.review = review('in_clarification', { note: 'Pilot angerufen', history: { '1000_0': { action: 'contact' } } });
        const result = run({ detections: [[id, t]], movements: [dep('d1', '10:00')] });
        expect(kinds(result)).toEqual({ [`s_${id}`]: 'superseded', n_departure_d1: 'not_detected' });
        expect(result.rows[`s_${id}`]).toEqual({
          kind: 'superseded',
          status: 'none',
          sortTime: iso('10:00'),
          localTime: '10:00',
          detectionKind: 'takeoff',
          registration: 'HBXYZ',
          runway: '30',
          sources: { adsb: true },
          detectionIds: { [id]: true },
          review: {
            status: 'in_clarification',
            note: 'Pilot angerufen',
            updatedAt: 1000,
            updatedBy: { uid: 'admin-uid', email: 'admin@example.ch' },
          },
        });
        expect(result.groups).toEqual({});
        expect(result.summary).toMatchObject({ superseded: 1, inClarification: 0, open: 0, detected: 0 });
      });
    });

    describe('registration memory', () => {
      it('resolves an unknown registration from the address memory', () => {
        const t = det('takeoff', '10:00', { registration: null, address: 'abcdef' });
        const result = run({
          detections: [t],
          movements: [dep('d1', '10:02', { immatriculation: 'HB-TST1' })],
          addressMemory: { icao_abcdef: { registration: 'HBTST1', by: { uid: 'admin-uid' }, at: 1, detectionId: 'x' } },
        });
        expect(result.rows.m_departure_d1.registration).toBe('HBTST1');
        expect(result.groups[idOf(t)].registration).toBe('HBTST1');
      });
    });

    describe('coverage', () => {
      it('does not report movements outside the source window as not detected', () => {
        const result = run({ movements: [dep('d1', '01:30'), dep('d2', '02:30')] });
        expect(kinds(result)).toEqual({ n_departure_d2: 'not_detected' });
        expect(result.movements.departures_d1).toEqual(expect.objectContaining({ state: 'not_covered' }));
        expect(result.movements.departures_d1.rowId).toBeUndefined();
        expect(result.summary.coverage).toEqual({ recorded: 1, withDetection: 0 });
      });

      it('ignores purged sources and days without coverage', () => {
        const purged = { ogn: { coverage: ADSB_SOURCE.coverage, purgedAt: 5 } };
        expect(run({ movements: [dep('d1', '10:00')], sources: purged }).movements.departures_d1.state).toBe('not_covered');
        expect(run({ movements: [dep('d1', '10:00')], sources: {} }).rows).toEqual({});
      });

      it('excludes anonymized movements, movements without registration and of other dates', () => {
        const result = run({
          movements: [
            dep('d1', '10:00', { anonymized: true }),
            dep('d2', '10:00', { immatriculation: '' }),
            dep('d3', '10:00', { dateTime: iso('10:00', '2026-07-15') }),
            dep('d4', '10:00', { immatriculation: 'HB-XYZ', firstname: 'Max', email: 'pilot@example.ch' }),
          ],
        });
        expect(Object.keys(result.movements)).toEqual(['departures_d4']);
        expect(JSON.stringify(result)).not.toMatch(/Max|pilot@example/);
      });
    });

    describe('local dates and DST', () => {
      it('uses the Zurich date around midnight', () => {
        // 2026-07-14 23:50 local is 21:50Z; 2026-07-15 00:10 local is 22:10Z on the 14th (UTC).
        const t = det('takeoff', '23:50');
        const movements = [
          dep('late', '23:55'),
          { type: 'departure', key: 'next', dateTime: '2026-07-14T22:10:00.000Z', immatriculation: 'HBXYZ' },
        ];
        const result = run({ detections: [t], movements });
        expect(result.rows.m_departure_late).toMatchObject({ localTime: '23:50' });
        expect(result.movements.departures_next).toBeUndefined();
      });

      it('shows local times on the day clocks go back', () => {
        const sources = { adsb: { coverage: { startAt: '2026-10-25T00:00:00.000Z', endAt: '2026-10-25T22:59:59.999Z' } } };
        const [id, t] = ['adsb_icao_4b0001_T_1', {
          source: 'adsb', kind: 'takeoff', time: '2026-10-25T01:30:00.000Z', address: '4b0001', addressType: 'icao',
          registration: 'HBXYZ', category: 'unknown',
        }];
        const result = run({
          date: '2026-10-25',
          sources,
          detections: [[id, t]],
          movements: [{ type: 'departure', key: 'd1', dateTime: '2026-10-25T22:30:00.000Z', immatriculation: 'HBXYZ' }],
        });
        expect(result.rows[`d_${id}`]).toMatchObject({ localTime: '02:30', prefill: { date: '2026-10-25', time: '02:30' } });
        expect(result.rows.n_departure_d1).toMatchObject({ localTime: '23:30' });
      });
    });

    describe('effective status', () => {
      it('takes the latest review across the members of a group', () => {
        const [ida, a] = det('takeoff', '10:00:00');
        a.review = review('in_clarification', { note: 'alt', updatedAt: 1000 });
        const [ido, o] = det('takeoff', '10:00:20', { source: 'ogn' });
        o.review = review('done', { resolution: 'false_alarm', reason: 'duplicate', updatedAt: 2000 });
        const result = run({ detections: [[ida, a], [ido, o]] });
        expect(result.rows[`d_${ida}`]).toMatchObject({
          status: 'done',
          resolution: 'false_alarm',
          reason: 'duplicate',
          reviewedAt: 2000,
          reviewedBy: { uid: 'admin-uid', email: 'admin@example.ch' },
        });
        expect(result.summary).toMatchObject({ missing: 0, done: 1, open: 0 });
      });

      it('counts rows in clarification', () => {
        const [id, t] = det('takeoff', '10:00');
        t.review = review('in_clarification', { note: 'Pilot angerufen' });
        const result = run({ detections: [[id, t]] });
        expect(result.rows[`d_${id}`]).toMatchObject({ status: 'in_clarification', note: 'Pilot angerufen' });
        expect(result.summary).toMatchObject({ missing: 1, inClarification: 1, open: 0 });
      });
    });

    describe('prefill', () => {
      it('prefills a departure from a takeoff', () => {
        const t = det('takeoff', '10:42', { runway: '30', sector: 'W', aircraftType: 'C172' });
        expect(run({ detections: [t] }).rows[`d_${idOf(t)}`].prefill).toEqual({
          movementType: 'departure', date: DATE, time: '10:42', immatriculation: 'HBXYZ', aircraftType: 'C172',
          runway: '30', departureRoute: 'W',
        });
      });

      it('prefills an arrival from a landing and a touch-and-go', () => {
        const l = det('landing', '10:42', { runway: '12', sector: 'O' });
        expect(run({ detections: [l] }).rows[`d_${idOf(l)}`].prefill).toEqual({
          movementType: 'arrival', date: DATE, time: '10:42', immatriculation: 'HBXYZ', runway: '12',
          arrivalRoute: 'O', landingCount: 1,
        });
        const g = det('touch_and_go', '11:00', { registration: null, aircraftType: 'x'.repeat(21) });
        expect(run({ detections: [g] }).rows[`d_${idOf(g)}`].prefill).toEqual({
          movementType: 'arrival', date: DATE, time: '11:00', landingCount: 1,
        });
      });
    });

    describe('summary', () => {
      it('counts a mixed day', () => {
        const matched = det('takeoff', '09:00');
        const missing = det('landing', '12:00', { address: '4b0002', registration: 'HBTST1' });
        const glider = det('landing', '13:00', { source: 'ogn', addressType: 'flarm', address: 'dd1001', registration: 'HB1234', category: 'glider', towed: true });
        const result = run({
          detections: [matched, missing, glider],
          movements: [dep('d1', '09:05'), arr('a1', '16:00', { immatriculation: 'DE-AAA' })],
        });
        expect(result.summary).toEqual({
          detected: 2,
          matched: 1,
          missing: 1,
          notExpected: 1,
          notDetected: 1,
          superseded: 0,
          open: 1,
          inClarification: 0,
          done: 1,
          coverage: { recorded: 2, withDetection: 1 },
        });
      });

      it('stores zero counts on an empty day', () => {
        expect(run({}).summary).toEqual({
          detected: 0, matched: 0, missing: 0, notExpected: 0, notDetected: 0, superseded: 0,
          open: 0, inClarification: 0, done: 0, coverage: { recorded: 0, withDetection: 0 },
        });
      });
    });
  });
});
