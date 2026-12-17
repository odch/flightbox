/** @jest-environment node */
'use strict';

const { buildPayload, normalizeRegistration } = require('./payload');

const hasNull = value => {
  if (value === null || value === undefined) {
    return true;
  }
  if (typeof value === 'object') {
    return Object.values(value).some(hasNull);
  }
  return false;
};

describe('tasks', () => {
  describe('movementDetection/payload', () => {
    describe('normalizeRegistration', () => {
      it.each([
        ['HB-XYZ', 'HBXYZ'],
        ['hb-xyz', 'HBXYZ'],
        [' D-EAAA ', 'DEAAA'],
        ['HB 1234', 'HB1234'],
        ['-', ''],
        ['', ''],
        [null, ''],
        [undefined, ''],
        [42, ''],
      ])('normalizes %p to %p', (input, expected) => {
        expect(normalizeRegistration(input)).toBe(expected);
      });
    });

    describe('buildPayload', () => {
      it('builds the ADS-B payload of the spec', () => {
        const payload = buildPayload({
          icao: 'LSZE',
          date: '2026-07-14',
          source: 'adsb',
          coverage: { kind: 'utc_day', utcDay: '2026-07-14', complete: true, scannedTraces: 61234, aircraft: 9 },
          detections: [
            {
              kind: 'touch_and_go', time: 1784028900, address: '4b1a2c', addressType: 'icao',
              registration: 'HBXYZ', category: 'unknown', runway: '30', headingDeg: 301, minAglFt: 12,
            },
            {
              kind: 'takeoff', time: 1784027640, address: '4b1a2c', addressType: 'icao',
              registration: 'HB-XYZ', aircraftType: 'C172', category: 'unknown',
              runway: '30', headingDeg: 297, sector: 'W', bearingDeg: 316, minAglFt: 99, towed: true,
            },
          ],
        });
        expect(payload).toEqual({
          schemaVersion: 1,
          aerodrome: 'LSZE',
          date: '2026-07-14',
          source: 'adsb',
          coverage: { kind: 'utc_day', utcDay: '2026-07-14', complete: true, scannedTraces: 61234, aircraft: 9 },
          detections: [
            {
              kind: 'takeoff', time: 1784027640, address: '4b1a2c', addressType: 'icao',
              registration: 'HBXYZ', aircraftType: 'C172', category: 'unknown',
              runway: '30', headingDeg: 297, sector: 'W', bearingDeg: 316,
            },
            {
              kind: 'touch_and_go', time: 1784028900, address: '4b1a2c', addressType: 'icao',
              registration: 'HBXYZ', category: 'unknown', runway: '30', headingDeg: 301, minAglFt: 12,
            },
          ],
        });
        expect(Object.keys(payload)).toEqual(['schemaVersion', 'aerodrome', 'date', 'source', 'coverage', 'detections']);
      });

      it('builds the OGN payload without sector and bearing', () => {
        const payload = buildPayload({
          icao: 'LSZE',
          date: '2026-07-14',
          source: 'ogn',
          coverage: {
            kind: 'fetched', fetchedAt: '2026-07-14T21:31:05.000Z', complete: true, flights: 42, devicesDropped: 3,
          },
          detections: [{
            kind: 'landing', time: 1784028900, address: 'dd1234', addressType: 'flarm', registration: 'HB1234',
            aircraftType: 'ASK 21', category: 'glider', towed: true, towing: false, runway: '30',
            headingDeg: 300, sector: 'W', bearingDeg: 280,
          }],
        });
        expect(payload.coverage).toEqual({
          kind: 'fetched', fetchedAt: '2026-07-14T21:31:05.000Z', complete: true, flights: 42, devicesDropped: 3,
        });
        expect(payload.detections).toEqual([{
          kind: 'landing', time: 1784028900, address: 'dd1234', addressType: 'flarm', registration: 'HB1234',
          aircraftType: 'ASK 21', category: 'glider', towed: true, towing: false, runway: '30', headingDeg: 300,
        }]);
      });

      it('drops null, undefined, unknown and invalid values', () => {
        const payload = buildPayload({
          icao: 'LSZE',
          date: '2026-07-14',
          source: 'adsb',
          coverage: { kind: 'utc_day', utcDay: '2026-07-14', complete: true, scannedTraces: undefined, extra: 1 },
          detections: [
            {
              kind: 'landing', time: 1784028900, address: 'abcdef', addressType: 'icao', category: 'unknown',
              registration: '--', aircraftType: '  ', runway: null, sector: undefined, secret: 'x',
            },
            {
              kind: 'landing', time: 1784028901, address: 'abcdef', addressType: 'icao', category: 'unknown',
              registration: 'A'.repeat(21), aircraftType: 'T'.repeat(45),
            },
          ],
        });
        expect(hasNull(payload)).toBe(false);
        expect(payload.coverage).toEqual({ kind: 'utc_day', utcDay: '2026-07-14', complete: true });
        expect(payload.detections[0]).toEqual({
          kind: 'landing', time: 1784028900, address: 'abcdef', addressType: 'icao', category: 'unknown',
        });
        expect(payload.detections[1]).not.toHaveProperty('registration');
        expect(payload.detections[1].aircraftType).toHaveLength(40);
      });

      it('omits a minAglFt the API would reject', () => {
        const det = minAglFt => ({
          kind: 'touch_and_go', time: 1784028900, address: 'abcdef', addressType: 'icao', category: 'unknown', minAglFt,
        });
        const payload = buildPayload({
          icao: 'LSZE',
          date: '2026-07-14',
          source: 'adsb',
          coverage: { kind: 'utc_day' },
          detections: [det(-2620), det(2001), det(12.5), det(-2000), det(2000)],
        });
        expect(payload.detections.map(d => d.minAglFt)).toEqual([undefined, undefined, undefined, -2000, 2000]);
      });

      it('sorts by time, kind and address', () => {
        const det = (time, kind, address) => ({ kind, time, address, addressType: 'icao', category: 'unknown' });
        const payload = buildPayload({
          icao: 'LSZE',
          date: '2026-07-14',
          source: 'adsb',
          coverage: { kind: 'utc_day' },
          detections: [det(2, 'takeoff', 'b'), det(2, 'takeoff', 'a'), det(2, 'landing', 'c'), det(1, 'touch_and_go', 'd')],
        });
        expect(payload.detections.map(d => `${d.time}${d.kind[0]}${d.address}`)).toEqual(['1td', '2lc', '2ta', '2tb']);
      });

      it('rejects an unknown source', () => {
        expect(() => buildPayload({ icao: 'LSZE', date: '2026-07-14', source: 'x', coverage: {}, detections: [] }))
          .toThrow(/unknown source/);
      });
    });
  });
});
