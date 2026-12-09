/** @jest-environment node */
'use strict';

const fs = require('fs');
const path = require('path');
const { detectAircraft } = require('./detect');
const { fromArrays } = require('./testing/traces');

// Expected values come from the Python prototype (see fixtures/parity/README.md).
const DIR = path.join(__dirname, 'fixtures', 'parity');
const FIXTURES = fs.readdirSync(DIR).filter(name => name.endsWith('.json')).sort();
const KEYS = ['kind', 'time', 'runway', 'headingDeg', 'sector', 'bearingDeg', 'minAglFt'];

const pick = det => Object.fromEntries(KEYS.filter(key => det[key] !== undefined).map(key => [key, det[key]]));

describe('tasks', () => {
  describe('movementDetection/parity', () => {
    it('has the fixtures', () => {
      expect(FIXTURES.length).toBeGreaterThanOrEqual(10);
    });

    it.each(FIXTURES)('%s matches the prototype', name => {
      const fixture = JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8'));
      // The prototype has one sector list for departures and arrivals.
      const { sectors, ...rest } = fixture.config;
      const config = { ...rest, departureSectors: sectors, arrivalSectors: sectors };
      const detections = fixture.aircraft.flatMap(aircraft =>
        detectAircraft({ ...aircraft, points: fromArrays(aircraft.points) }, config));
      expect(detections.map(pick)).toEqual(fixture.expected);
    });

    it('covers every posted kind, both runways and every sector', () => {
      const expected = FIXTURES.flatMap(name =>
        JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8')).expected);
      expect(new Set(expected.map(e => e.kind))).toEqual(new Set(['takeoff', 'landing', 'touch_and_go']));
      expect(new Set(expected.map(e => e.runway))).toEqual(new Set(['12', '30']));
      expect(new Set(expected.map(e => e.sector).filter(Boolean))).toEqual(new Set(['N', 'O', 'W']));
    });
  });
});
