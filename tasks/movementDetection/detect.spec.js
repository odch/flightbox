/** @jest-environment node */
'use strict';

const {
  agl,
  splitSegments,
  classifySegment,
  runwayFor,
  sectorPoint,
  detectAircraft,
} = require('./detect');
const { lszeDetectionConfig } = require('./testing/lszeConfig');
const T = require('./testing/traces');

const cfg = lszeDetectionConfig();

// Hand-made point at [north, east] metres from the reference point.
// `h` is the height above the field (geometric), or use alt/geom directly.
function pt(t, pos, { h, alt, geom, gs = 70, track = 300 } = {}) {
  const { lat, lon } = T.toLatLon(T.REF, pos);
  const p = { t, lat, lon, alt: null, gs, track, geom: null };
  if (h !== undefined) {
    p.alt = T.FIELD_BARO_FT + h;
    p.geom = T.FIELD_GEOM_FT + h;
  }
  if (alt !== undefined) {
    p.alt = alt;
  }
  if (geom !== undefined) {
    p.geom = geom;
  }
  return p;
}

const FAR = [0, 3000];
const NEAR = [0, 200];
const kinds = events => events.map(e => e.kind);

describe('tasks', () => {
  describe('movementDetection/detect', () => {
    describe('agl', () => {
      it('prefers ground over geometric over baro height', () => {
        expect(agl({ alt: 'ground', geom: 2500 }, cfg)).toBe(0);
        expect(agl({ alt: 3000, geom: 1900 }, cfg)).toBe(70);
        expect(agl({ alt: 1700, geom: null }, cfg)).toBe(80);
        expect(agl({ alt: null, geom: null }, cfg)).toBeNull();
        expect(agl({ alt: undefined, geom: undefined }, cfg)).toBeNull();
      });
    });

    describe('splitSegments', () => {
      it('splits only when the gap exceeds the limit', () => {
        const at = times => times.map(t => ({ t }));
        expect(splitSegments(at([0, 600, 1200]), 600)).toHaveLength(1);
        expect(splitSegments(at([0, 601, 1202]), 600).map(s => s.length)).toEqual([1, 1, 1]);
        expect(splitSegments(at([0, 10, 611, 620]), 600).map(s => s.length)).toEqual([2, 2]);
        expect(splitSegments([], 600)).toEqual([]);
      });
    });

    describe('classifySegment', () => {
      it('finds a landing and a take-off around a stop', () => {
        const pts = [
          pt(0, FAR, { h: 800 }),
          pt(10, NEAR, { h: 50 }),
          pt(20, NEAR, { h: 0, gs: 5 }),
          pt(30, NEAR, { h: 40 }),
          pt(40, FAR, { h: 900 }),
        ];
        expect(classifySegment(pts, cfg)).toEqual([
          { kind: 'landing', t: 10 },
          { kind: 'takeoff', t: 30 },
        ]);
      });

      it('treats "ground" as stopped', () => {
        const pts = [
          pt(0, FAR, { h: 800 }),
          pt(10, NEAR, { alt: 'ground', gs: 30 }),
          pt(20, FAR, { h: 900 }),
        ];
        expect(kinds(classifySegment(pts, cfg))).toEqual(['landing', 'takeoff']);
      });

      it('finds a touch-and-go below 120 ft without a stop', () => {
        const pts = [
          pt(0, FAR, { h: 800 }),
          pt(10, NEAR, { h: 300 }),
          pt(20, NEAR, { h: 50 }),
          pt(30, NEAR, { h: 200 }),
          pt(40, FAR, { h: 900 }),
        ];
        expect(classifySegment(pts, cfg)).toEqual([{ kind: 'touch_and_go', t: 10, minAgl: 50 }]);
      });

      it('finds a low pass at 200 ft, which is not posted', () => {
        const pts = [
          pt(0, FAR, { h: 800 }),
          pt(10, NEAR, { h: 200 }),
          pt(20, FAR, { h: 900 }),
        ];
        expect(classifySegment(pts, cfg)).toEqual([{ kind: 'low_pass', t: 10, minAgl: 200 }]);
        const stats = {};
        expect(detectAircraft({ address: '4b0001', points: pts }, cfg, { stats })).toEqual([]);
        expect(stats).toEqual({ low_pass: 1 });
      });

      it('finds a landing at the end of a segment', () => {
        const pts = [pt(0, FAR, { h: 800 }), pt(10, NEAR, { h: 30 }), pt(20, NEAR, { h: 0, gs: 40 })];
        expect(classifySegment(pts, cfg)).toEqual([{ kind: 'landing', t: 10 }]);
      });

      it('finds a take-off at the start of a segment', () => {
        const pts = [pt(0, NEAR, { h: 0 }), pt(10, NEAR, { h: 100 }), pt(20, FAR, { h: 800 })];
        expect(classifySegment(pts, cfg)).toEqual([{ kind: 'takeoff', t: 10 }]);
      });

      it('finds a ground-only segment', () => {
        const pts = [pt(0, NEAR, { alt: 'ground', gs: 0 }), pt(10, NEAR, { alt: 'ground', gs: 3 })];
        expect(classifySegment(pts, cfg)).toEqual([{ kind: 'ground_only', t: 0 }]);
      });

      it('ignores points far away or high', () => {
        const pts = [pt(0, FAR, { h: 0 }), pt(10, NEAR, { h: 500 }), pt(20, FAR, { h: 100 })];
        expect(classifySegment(pts, cfg)).toEqual([]);
      });

      it('applies the Python precedence to a previous point without height', () => {
        const near = [
          pt(0, FAR, { h: 800 }),
          pt(10, [0, 1000], {}),
          pt(20, NEAR, { h: 30 }),
          pt(30, FAR, { h: 900 }),
        ];
        // previous point near the field without height: not "before air"
        expect(classifySegment(near, cfg)).toEqual([]);

        const far = [
          pt(0, FAR, { h: 800 }),
          pt(10, [0, 1600], {}),
          pt(20, NEAR, { h: 30 }),
          pt(30, FAR, { h: 900 }),
        ];
        expect(classifySegment(far, cfg)).toEqual([{ kind: 'touch_and_go', t: 20, minAgl: 30 }]);
      });
    });

    describe('runwayFor', () => {
      // 12 fast, low points near the field: tracks 290, 292, ..., 312.
      const pts = Array.from({ length: 12 }, (_, k) =>
        pt(100 + k * 5, [0, 100], { h: 50, gs: 60, track: 290 + 2 * k }));

      it('takes the first 8 tracks for a take-off', () => {
        expect(runwayFor(pts, { kind: 'takeoff', t: 120 }, cfg)).toEqual({ name: '30', headingDeg: 297 });
      });

      it('takes the last 8 tracks for a landing and a touch-and-go', () => {
        expect(runwayFor(pts, { kind: 'landing', t: 120 }, cfg)).toEqual({ name: '30', headingDeg: 305 });
        expect(runwayFor(pts, { kind: 'touch_and_go', t: 120 }, cfg)).toEqual({ name: '30', headingDeg: 305 });
      });

      it('ignores slow, far, high and out-of-window points', () => {
        const noise = [
          pt(110, [0, 100], { h: 50, gs: 35, track: 120 }),
          pt(111, [0, 950], { h: 50, gs: 60, track: 120 }),
          pt(112, [0, 100], { h: 200, gs: 60, track: 120 }),
          pt(400, [0, 100], { h: 50, gs: 60, track: 120 }),
          pt(113, [0, 100], { h: 50, gs: null, track: 120 }),
          pt(114, [0, 100], { h: 50, gs: 60, track: null }),
        ];
        const mixed = [...noise, pt(115, [0, 100], { h: 50, gs: 60, track: 300 })].sort((a, b) => a.t - b.t);
        expect(runwayFor(mixed, { kind: 'takeoff', t: 120 }, cfg)).toEqual({ name: '30', headingDeg: 300 });
        expect(runwayFor(noise, { kind: 'takeoff', t: 120 }, cfg)).toBeNull();
      });

      it('counts a point without height as 0 ft', () => {
        const p = pt(100, [0, 100], { gs: 60, track: 120 });
        expect(runwayFor([p], { kind: 'landing', t: 100 }, cfg)).toEqual({ name: '12', headingDeg: 120 });
      });
    });

    describe('sectorPoint', () => {
      const pts = [
        pt(0, [5000, 0], { h: 2000 }),
        pt(100, [4500, 0], { h: 1500 }),
        pt(200, [1000, 0], { h: 500 }),
        pt(300, [0, 0], { h: 0 }),
        pt(400, [0, 0], { h: 0 }),
        pt(500, [0, -2000], { h: 800 }),
        pt(600, [0, -4100], { h: 1500 }),
        pt(700, [0, -6000], { h: 2500 }),
      ];

      it('scans forward after a take-off', () => {
        expect(sectorPoint(pts, { kind: 'takeoff', t: 400 }, cfg)).toBe(pts[6]);
      });

      it('scans backward before a landing', () => {
        expect(sectorPoint(pts, { kind: 'landing', t: 300 }, cfg)).toBe(pts[1]);
      });

      it('starts at the first of two equally near points', () => {
        // t 350 is as near to 300 as to 400: start at index 3
        expect(sectorPoint(pts, { kind: 'landing', t: 350 }, cfg)).toBe(pts[1]);
        expect(sectorPoint(pts, { kind: 'takeoff', t: 350 }, cfg)).toBe(pts[6]);
      });

      it('returns null when no point lies beyond the ring', () => {
        expect(sectorPoint(pts.slice(2, 6), { kind: 'takeoff', t: 400 }, cfg)).toBeNull();
        expect(sectorPoint([], { kind: 'takeoff', t: 400 }, cfg)).toBeNull();
      });
    });

    describe('detectAircraft', () => {
      const departure = start => {
        const b = new T.TraceBuilder({ start, at: [-150, 200], seed: 3 });
        b.hold(40);
        T.takeoff(b, '30');
        T.departTo(b, 300);
        return b.points();
      };

      it('builds detections with runway, heading, sector and bearing', () => {
        const start = Date.parse('2026-07-14T08:00:00Z') / 1000;
        const dets = detectAircraft({
          address: '4b0001', registration: 'HBTST1', aircraftType: 'C172', points: departure(start),
        }, cfg, { date: '2026-07-14' });
        expect(dets).toHaveLength(1);
        expect(dets[0]).toEqual({
          kind: 'takeoff',
          time: expect.any(Number),
          address: '4b0001',
          addressType: 'icao',
          registration: 'HBTST1',
          aircraftType: 'C172',
          category: 'unknown',
          runway: '30',
          headingDeg: expect.any(Number),
          sector: 'W',
          bearingDeg: expect.any(Number),
        });
        expect(Number.isInteger(dets[0].time)).toBe(true);
        expect(Math.abs(dets[0].headingDeg - 300)).toBeLessThan(5);
        expect(Math.abs(dets[0].bearingDeg - 300)).toBeLessThan(5);
      });

      // A take-off takes its sector from the departure sectors, a landing
      // from the arrival sectors: here the same bearing has other names.
      it('takes the sector of a take-off and a landing from their own lists', () => {
        const start = Date.parse('2026-07-14T08:00:00Z') / 1000;
        const own = {
          ...cfg,
          departureSectors: [{ name: 'W', fromDeg: 0, toDeg: 360 }],
          arrivalSectors: [{ name: 'N', fromDeg: 0, toDeg: 360 }],
        };
        const b = new T.TraceBuilder({ start, seed: 4 });
        T.arriveFrom(b, 300, '12');
        T.final(b, '12');
        T.fullStop(b, '12');
        const arrival = b.points();
        const [takeoff] = detectAircraft({ address: '4b0001', points: departure(start) }, own);
        const [landing] = detectAircraft({ address: '4b0002', points: arrival }, own);
        expect([takeoff.kind, takeoff.sector]).toEqual(['takeoff', 'W']);
        expect([landing.kind, landing.sector]).toEqual(['landing', 'N']);
        const none = { ...own, arrivalSectors: [] };
        expect(detectAircraft({ address: '4b0002', points: arrival }, none)[0]).not.toHaveProperty('sector');
      });

      it('sorts the points and leaves out unknown fields', () => {
        const start = Date.parse('2026-07-14T08:00:00Z') / 1000;
        const points = departure(start).reverse();
        const [det] = detectAircraft({ address: '4b0002', points }, cfg);
        expect(det.kind).toBe('takeoff');
        expect(det).not.toHaveProperty('registration');
        expect(det).not.toHaveProperty('aircraftType');
      });

      it('adds minAglFt and no sector to touch-and-goes', () => {
        const pts = [
          pt(0, [0, -6000], { h: 2000 }),
          pt(10, FAR, { h: 800 }),
          pt(20, NEAR, { h: 50.4, gs: 60, track: 300 }),
          pt(30, FAR, { h: 900 }),
          pt(40, [0, 6000], { h: 2000 }),
        ];
        const [det] = detectAircraft({ address: '4b0003', points: pts }, cfg);
        expect(det).toEqual({
          kind: 'touch_and_go',
          time: 20,
          address: '4b0003',
          addressType: 'icao',
          category: 'unknown',
          runway: '30',
          headingDeg: 300,
          minAglFt: 50,
        });
      });

      it('drops a touch-and-go whose minAgl the API would reject', () => {
        // faulty encoder: baro altitude stuck at -1000 ft, no geometric height
        const stuck = { alt: -1000, geom: null, gs: 90 };
        const pts = [
          pt(0, [0, -6000], { h: 2000 }),
          pt(10, FAR, { h: 800 }),
          pt(20, NEAR, stuck),
          pt(25, [0, -200], stuck),
          pt(30, FAR, { h: 900 }),
          pt(40, [0, 6000], { h: 2000 }),
        ];
        expect(classifySegment(pts, cfg)[0]).toMatchObject({ kind: 'touch_and_go' });
        const stats = {};
        expect(detectAircraft({ address: '4b0001', points: pts }, cfg, { stats })).toEqual([]);
        expect(stats).toEqual({ invalidAltitude: 1 });
      });

      it('keeps a touch-and-go at the minAgl bound', () => {
        const pts = [
          pt(0, [0, -6000], { h: 2000 }),
          pt(10, FAR, { h: 800 }),
          pt(20, NEAR, { alt: T.FIELD_BARO_FT - 2000, geom: null }),
          pt(30, FAR, { h: 900 }),
          pt(40, [0, 6000], { h: 2000 }),
        ];
        const [det] = detectAircraft({ address: '4b0001', points: pts }, cfg);
        expect(det).toMatchObject({ kind: 'touch_and_go', minAglFt: -2000 });
      });

      it('drops detections of another Zurich date', () => {
        // 22:30Z in summer is 00:30 local on the next day
        const late = Date.parse('2026-07-14T22:30:00Z') / 1000;
        const early = Date.parse('2026-07-14T21:30:00Z') / 1000;
        const aircraft = start => ({ address: '4b0004', points: departure(start) });
        const stats = {};
        expect(detectAircraft(aircraft(late), cfg, { date: '2026-07-14', stats })).toEqual([]);
        expect(stats.otherDate).toBe(1);
        expect(detectAircraft(aircraft(late), cfg, { date: '2026-07-15' })).toHaveLength(1);
        expect(detectAircraft(aircraft(early), cfg, { date: '2026-07-14' })).toHaveLength(1);
      });
    });
  });
});
