/** @jest-environment node */
'use strict';

const {
  METERS_PER_DEGREE,
  distanceM,
  bearingDeg,
  circularMeanDeg,
  angleDiff,
  nearestRunway,
  sectorFor,
} = require('./geo');

const REF = { lat: 47.0137, lon: 9.4845 };
const RUNWAYS = [{ name: '12', headingDeg: 120 }, { name: '30', headingDeg: 300 }];
const SECTORS = [
  { name: 'W', fromDeg: 270, toDeg: 330 },
  { name: 'N', fromDeg: 330, toDeg: 45 },
  { name: 'O', fromDeg: 45, toDeg: 200 },
];
const lonPerMeter = 1 / (METERS_PER_DEGREE * Math.cos(REF.lat * Math.PI / 180));

describe('tasks', () => {
  describe('movementDetection/geo', () => {
    it('measures 1 km north with bearing 0', () => {
      const lat = REF.lat + 1000 / METERS_PER_DEGREE;
      expect(distanceM(REF, lat, REF.lon)).toBeCloseTo(1000, 6);
      expect(bearingDeg(REF, lat, REF.lon)).toBeCloseTo(0, 6);
    });

    it('measures 1 km east with bearing 90', () => {
      const lon = REF.lon + 1000 * lonPerMeter;
      expect(distanceM(REF, REF.lat, lon)).toBeCloseTo(1000, 6);
      expect(bearingDeg(REF, REF.lat, lon)).toBeCloseTo(90, 6);
    });

    it('gives bearings in [0, 360) for south and west', () => {
      expect(bearingDeg(REF, REF.lat - 0.01, REF.lon)).toBeCloseTo(180, 6);
      expect(bearingDeg(REF, REF.lat, REF.lon - 0.01)).toBeCloseTo(270, 6);
      expect(bearingDeg(REF, REF.lat + 0.01, REF.lon - 0.0001)).toBeGreaterThan(359);
    });

    it('averages headings on the circle', () => {
      const mean = circularMeanDeg([350, 10]);
      expect(Math.min(mean, 360 - mean)).toBeCloseTo(0, 9);
      expect(circularMeanDeg([290, 300, 310])).toBeCloseTo(300, 9);
      expect(circularMeanDeg([120])).toBeCloseTo(120, 9);
    });

    it('computes the smallest angle difference', () => {
      expect(angleDiff(350, 10)).toBe(20);
      expect(angleDiff(10, 350)).toBe(20);
      expect(angleDiff(120, 300)).toBe(180);
      expect(angleDiff(-30, 330)).toBe(0);
    });

    it.each([
      [29.9, '30'],
      [30.1, '12'],
      [209.9, '12'],
      [210.1, '30'],
      [0, '30'],
      [359.9, '30'],
      [120, '12'],
    ])('maps heading %s to runway %s', (heading, name) => {
      expect(nearestRunway(RUNWAYS, heading).name).toBe(name);
    });

    it('prefers the first runway on a tie', () => {
      expect(nearestRunway(RUNWAYS, 30).name).toBe('12');
      expect(nearestRunway([...RUNWAYS].reverse(), 30).name).toBe('30');
      expect(nearestRunway([], 30)).toBeNull();
    });

    it('maps bearings to sectors, wrapping through 0', () => {
      expect(sectorFor(SECTORS, 359)).toBe('N');
      expect(sectorFor(SECTORS, 0)).toBe('N');
      expect(sectorFor(SECTORS, 44)).toBe('N');
      expect(sectorFor(SECTORS, 45)).toBe('O');
      expect(sectorFor(SECTORS, 270)).toBe('W');
      expect(sectorFor(SECTORS, 329)).toBe('W');
      expect(sectorFor(SECTORS, 330)).toBe('N');
      expect(sectorFor(SECTORS, 199)).toBe('O');
    });

    it('returns undefined in a sector gap or without sectors', () => {
      expect(sectorFor(SECTORS, 200)).toBeUndefined();
      expect(sectorFor(SECTORS, 269)).toBeUndefined();
      expect(sectorFor([], 10)).toBeUndefined();
      expect(sectorFor(undefined, 10)).toBeUndefined();
    });

    it('rounds 359.6 to bearing 0', () => {
      expect(Math.round(359.6) % 360).toBe(0);
    });
  });
});
