/** @jest-environment node */
'use strict';

const { circuitEvents } = require('./circuit');
const { detectAircraft } = require('./detect');
const { lszeDetectionConfig } = require('./testing/lszeConfig');

// A synthetic aerodrome with a runway 06/24 (true 063/243) and the circuit
// on the right of 063 (south): left-hand for 24, right-hand for 06. Not
// real data.
const REF = { lat: 47.5, lon: 9.0 };
const GEOM_FT = 1700;
const AXIS = 63;
const cfg = {
  ...lszeDetectionConfig(),
  referencePoint: REF,
  fieldElevationGeomFt: GEOM_FT,
  fieldElevationBaroFt: 1500,
  runways: [{ name: '06', headingDeg: 63 }, { name: '24', headingDeg: 243 }],
  departureSectors: [
    { name: 'N', fromDeg: 315, toDeg: 45 },
    { name: 'O', fromDeg: 45, toDeg: 135 },
    { name: 'S', fromDeg: 135, toDeg: 225 },
    { name: 'W', fromDeg: 225, toDeg: 315 },
  ],
  arrivalSectors: [
    { name: 'N', fromDeg: 315, toDeg: 45 },
    { name: 'O', fromDeg: 45, toDeg: 135 },
    { name: 'S', fromDeg: 135, toDeg: 225 },
    { name: 'W', fromDeg: 225, toDeg: 315 },
  ],
  circuit: {
    axisDeg: AXIS,
    side: 'right',
    runwayHalfLengthM: 275,
    downwind: { minOffsetM: 350, maxOffsetM: 2300, maxAlongM: 3000, minAglFt: 450, maxAglFt: 1400 },
  },
};

const T0 = Date.parse('2026-07-14T09:00:00Z') / 1000;
const DEG = Math.PI / 180;

// Points in the circuit frame: x along 063 from the runway middle, y to
// the south (the circuit side). geom carries the height; baro is 150 ft
// lower (a pressure altitude, not corrected for the QNH).
function trace(start = T0) {
  const points = [];
  let t = start;
  let at = null;
  const toLatLon = (x, y) => {
    const e = x * Math.sin(AXIS * DEG) + y * Math.cos(AXIS * DEG);
    const n = x * Math.cos(AXIS * DEG) - y * Math.sin(AXIS * DEG);
    return { lat: REF.lat + n / 110540, lon: REF.lon + e / (111320 * Math.cos(REF.lat * DEG)) };
  };
  const builder = {
    from(x, y, agl) {
      at = { x, y, agl };
      return builder;
    },
    // A straight leg to (x, y, agl) in `seconds`, one point every 5 s.
    to(x, y, agl, seconds, { gs = 80 } = {}) {
      const dx = x - at.x;
      const dy = y - at.y;
      const e = dx * Math.sin(AXIS * DEG) + dy * Math.cos(AXIS * DEG);
      const n = dx * Math.cos(AXIS * DEG) - dy * Math.sin(AXIS * DEG);
      const track = Math.round(((Math.atan2(e, n) / DEG) + 360) % 360);
      const steps = Math.max(1, Math.round(seconds / 5));
      for (let k = 1; k <= steps; k += 1) {
        const f = k / steps;
        const px = at.x + dx * f;
        const py = at.y + dy * f;
        const height = at.agl + (agl - at.agl) * f;
        t += seconds / steps;
        points.push({
          t: Math.round(t),
          ...toLatLon(px, py),
          alt: Math.round(GEOM_FT - 150 + height),
          geom: Math.round(GEOM_FT + height),
          gs,
          track,
        });
      }
      at = { x, y, agl };
      return builder;
    },
    wait(seconds) {
      t += seconds;
      return builder;
    },
    points: () => points,
  };
  return builder;
}

const kinds = events => events.map(e => [e.kind, e.runway.name]);

// Overhead join from the north at 3000 ft (1300 ft above the field), the
// descent to the downwind on the south side, then the downwind leg along
// `downwindX` (from -> to) at 600 ft.
const joinAndDownwind = (b, [fromX, toX]) => b
  .from(-200, -4000, 1300)
  .to(0, 0, 1300, 60)
  .to(fromX, 1475, 600, 60)
  .to(toX, 1475, 600, 60);

describe('tasks', () => {
  describe('movementDetection/circuit', () => {
    it('detects a take-off from the first point, low and climbing', () => {
      const pts = trace()
        .from(-300, 0, 150)
        .to(-1500, 0, 500, 40)
        .to(-3500, -500, 1000, 60)
        .points();
      const events = circuitEvents(pts, cfg);
      expect(kinds(events)).toEqual([['takeoff', '24']]);
      // Back to the ground at 600 ft/min from the first point.
      expect(events[0].t).toBeCloseTo(pts[0].t - (pts[0].geom - GEOM_FT) / 600 * 60, 5);
    });

    it('takes the runway of a crosswind climb from the runway end', () => {
      const pts = trace()
        .from(600, 300, 200)
        .to(700, 1300, 600, 50)
        .points();
      expect(kinds(circuitEvents(pts, cfg))).toEqual([['takeoff', '06']]);
    });

    it('detects a landing on 24 after an overhead join, without a 06 approach from the join', () => {
      const pts = joinAndDownwind(trace(), [-1500, 1300])
        .to(1800, 1000, 550, 30)
        .to(1800, 0, 400, 40)
        .to(500, 0, 80, 40, { gs: 65 })
        .points();
      const events = circuitEvents(pts, cfg);
      expect(kinds(events)).toEqual([['landing', '24']]);
      // The end of the final, or 60 s after the aircraft was lost after its
      // downwind (the later one).
      expect(events[0].t).toBe(pts[pts.length - 1].t + 60);
    });

    it('detects a touch-and-go on 06 when the aircraft flies again', () => {
      const pts = joinAndDownwind(trace(), [1500, -1300])
        .to(-1800, 1000, 550, 30)
        .to(-1800, 0, 400, 40)
        .to(-300, 0, 30, 40, { gs: 65 })
        .to(300, 0, 30, 8, { gs: 65 })
        .to(1500, 0, 450, 45)
        .to(5000, 0, 1500, 90, { gs: 90 })
        .points();
      expect(kinds(circuitEvents(pts, cfg))).toEqual([['touch_and_go', '06']]);
    });

    it('detects a landing when the aircraft is lost after the downwind', () => {
      const pts = joinAndDownwind(trace(), [-1500, 1500]).points();
      const events = circuitEvents(pts, cfg);
      expect(kinds(events)).toEqual([['landing', '24']]);
      expect(events[0].t).toBe(pts[pts.length - 1].t + 60);
    });

    it('ignores an overflight and a downwind that is left climbing', () => {
      const overflight = trace().from(-4000, -2000, 1500).to(4000, 2000, 1500, 200).points();
      expect(circuitEvents(overflight, cfg)).toEqual([]);
      const away = trace()
        .from(-6000, 1475, 600)
        .to(1500, 1475, 600, 180)
        .to(6000, 6000, 2500, 120)
        .points();
      expect(circuitEvents(away, cfg)).toEqual([]);
    });

    it('drops points without a usable height and a baro-only trace', () => {
      const pts = trace().from(-300, 0, 150).to(-1500, 0, 500, 40).to(-3500, -500, 1000, 60).points();
      const baroOnly = pts.map(p => ({ ...p, geom: null }));
      expect(circuitEvents(baroOnly, cfg)).toEqual([]);
      // With the geom of some points, the baro of the others is corrected.
      const mixed = pts.map((p, i) => (i % 2 === 0 ? { ...p, geom: null } : p));
      expect(kinds(circuitEvents(mixed, cfg))).toEqual([['takeoff', '24']]);
    });

    describe('detectAircraft with a circuit block', () => {
      const aircraft = points => ({ address: '4b0001', registration: 'HBTST1', points });

      it('posts the circuit detections with the runway heading and the sector', () => {
        const pts = trace()
          .from(-300, 0, 150)
          .to(-1500, 0, 500, 40)
          .to(-5500, -500, 1000, 120)
          .points();
        const [det] = detectAircraft(aircraft(pts), cfg);
        expect(det).toMatchObject({
          kind: 'takeoff', runway: '24', headingDeg: 243, sector: 'W', registration: 'HBTST1', addressType: 'icao',
        });
        expect(Number.isInteger(det.time)).toBe(true);
      });

      it('posts a touch-and-go without minAglFt', () => {
        const pts = joinAndDownwind(trace(), [1500, -1300])
          .to(-1800, 1000, 550, 30)
          .to(-1800, 0, 400, 40)
          .to(-300, 0, 30, 40, { gs: 65 })
          .to(300, 0, 30, 8, { gs: 65 })
          .to(1500, 0, 450, 45)
          .to(5000, 0, 1500, 90, { gs: 90 })
          .points();
        const dets = detectAircraft(aircraft(pts), cfg);
        expect(dets.map(d => d.kind)).toEqual(['touch_and_go']);
        expect(dets[0]).not.toHaveProperty('minAglFt');
        expect(dets[0]).toMatchObject({ runway: '06', headingDeg: 63 });
      });

      it('uses the generic detection without a circuit block', () => {
        const { circuit, ...generic } = cfg;
        // Lost after the downwind: only the circuit detection sees a landing.
        const pts = joinAndDownwind(trace(), [-1500, 1500]).points();
        expect(circuit).toBeDefined();
        expect(detectAircraft(aircraft(pts), generic)).toEqual([]);
        expect(detectAircraft(aircraft(pts), cfg).map(d => d.kind)).toEqual(['landing']);
      });
    });
  });
});
