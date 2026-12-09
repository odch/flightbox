/** @jest-environment node */
'use strict';

const { fetchLogbook, runwayFromQ, ognToDetections } = require('./ogn');
const { lszeDetectionConfig } = require('./testing/lszeConfig');
const { response, recordingFetch } = require('./testing/fakeFetch');

const cfg = lszeDetectionConfig();
const DATE = '2026-07-14';
const NOW = Date.parse('2026-07-14T21:10:00Z');
const at = hhmm => Date.parse(`${DATE}T${hhmm}:00Z`) / 1000;

const device = (overrides = {}) => ({
  address: 'DD1234',
  aircraft: 'ASK 21',
  aircraft_type: 1,
  device_type: 'F',
  identified: true,
  tracked: true,
  registration: 'HB-TST2',
  competition: 'XY',
  ...overrides,
});

const flight = (overrides = {}) => ({
  device: 0,
  start: '10h00',
  start_tsp: at('10:00'),
  start_q: 30,
  stop: '10h30',
  stop_tsp: at('10:30'),
  stop_q: 30,
  tow: null,
  towing: false,
  ...overrides,
});

function logbook() {
  return {
    airfield: { code: 'LSZE', elevation: 494, latlng: [47.01, 9.48], time_info: { tz_name: 'Europe/Zurich' } },
    date: DATE,
    devices: [
      device(),
      device({ address: 'DD5555', registration: 'HB-UNTR', tracked: false }),
      device({ address: 'DD6666', registration: 'HB-UNID', identified: false }),
      device({ address: 'DD7777', device_type: 'U', registration: 'HB-UNKN' }),
      device({ address: '4B0001', device_type: 'I', aircraft_type: 2, aircraft: ' Robin DR 400 ', registration: 'HB-TST4' }),
      device({ address: '0A1B2C', device_type: 'O', aircraft_type: 4, aircraft: '', registration: '' }),
      device({ address: 'xyz', registration: 'HB-BAD1' }),
      device({ address: 'DD8888', aircraft_type: 9, registration: 'HBCAT1', aircraft: 'X'.repeat(50) }),
    ],
    flights: [
      flight({ device: 0, tow: 2, start_q: 12, stop_q: 26 }),
      flight({ device: 1 }),
      flight({ device: 2 }),
      flight({ device: 3 }),
      flight({ device: 4, towing: true, start_q: null, stop_code: 'LSZR' }),
      flight({ device: 5, start_code: 'LSZT', stop_q: 0 }),
      flight({ device: 6 }),
      flight({ device: 7, start_tsp: null, stop_tsp: at('19:00') }),
      flight({ device: 99 }),
    ],
  };
}

describe('tasks', () => {
  describe('movementDetection/ogn', () => {
    describe('fetchLogbook', () => {
      it('requests the airfield logbook of the date', async () => {
        const fetch = recordingFetch(() => response(200, { text: JSON.stringify(logbook()) }));
        const result = await fetchLogbook({ code: 'LSZE', date: DATE, fetch });
        expect(result.flights).toHaveLength(9);
        expect(fetch.calls[0].url).toBe('https://flightbook.glidernet.org/api/logbook/LSZE/2026-07-14');
        expect(fetch.calls[0].init.headers['User-Agent']).toBe('flightbox-movement-detection');
      });

      it('throws on HTTP errors and invalid JSON', async () => {
        const failing = recordingFetch(() => response(502, { text: 'bad gateway' }));
        await expect(fetchLogbook({ code: 'LSZE', date: DATE, fetch: failing })).rejects.toThrow(/HTTP 502/);
        const garbage = recordingFetch(() => response(200, { text: '<html>' }));
        await expect(fetchLogbook({ code: 'LSZE', date: DATE, fetch: garbage })).rejects.toThrow(/invalid JSON/);
        const list = recordingFetch(() => response(200, { text: '[]' }));
        await expect(fetchLogbook({ code: 'LSZE', date: DATE, fetch: list })).rejects.toThrow(/unexpected/);
      });
    });

    describe('runwayFromQ', () => {
      it.each([
        [30, { runway: '30', headingDeg: 300 }],
        [12, { runway: '12', headingDeg: 120 }],
        [26, { runway: '30', headingDeg: 260 }],
        [36, { runway: '30', headingDeg: 0 }],
        [null, {}],
        [0, {}],
        [37, {}],
        [12.5, {}],
        ['30', {}],
      ])('maps q %p', (q, expected) => {
        expect(runwayFromQ(q, cfg.runways)).toEqual(expected);
      });
    });

    describe('ognToDetections', () => {
      const result = ognToDetections(logbook(), { date: DATE, cfg, now: NOW });

      it('converts the flights of identified, tracked devices', () => {
        expect(result.detections).toEqual([
          {
            kind: 'takeoff', time: at('10:00'), address: 'dd1234', addressType: 'flarm', registration: 'HBTST2',
            aircraftType: 'ASK 21', category: 'glider', towed: true, towing: false, runway: '12', headingDeg: 120,
          },
          {
            kind: 'landing', time: at('10:30'), address: 'dd1234', addressType: 'flarm', registration: 'HBTST2',
            aircraftType: 'ASK 21', category: 'glider', towed: true, towing: false, runway: '30', headingDeg: 260,
          },
          {
            kind: 'takeoff', time: at('10:00'), address: '4b0001', addressType: 'icao', registration: 'HBTST4',
            aircraftType: 'Robin DR 400', category: 'powered', towed: false, towing: true,
          },
          {
            kind: 'landing', time: at('10:30'), address: '0a1b2c', addressType: 'ogn',
            category: 'helicopter', towed: false, towing: false,
          },
          {
            kind: 'landing', time: at('19:00'), address: 'dd8888', addressType: 'flarm', registration: 'HBCAT1',
            aircraftType: 'X'.repeat(40), category: 'unknown', towed: false, towing: false, runway: '30', headingDeg: 300,
          },
        ]);
      });

      // Case-insensitive: a leak of a raw dropped device would be upper case.
      const leaks = values => {
        const text = JSON.stringify(result).toLowerCase();
        return values.filter(value => text.includes(value.toLowerCase()));
      };

      it('drops untracked and unidentified devices entirely', () => {
        expect(leaks(['HBUNTR', 'HB-UNTR', 'DD5555', 'HBUNID', 'HB-UNID', 'DD6666'])).toEqual([]);
        expect(result.coverage.devicesDropped).toBe(2);
      });

      it('skips unknown device types and invalid addresses', () => {
        expect(leaks(['DD7777', 'HB-UNKN', 'HBUNKN', 'HB-BAD1', 'HBBAD1'])).toEqual([]);
      });

      it('has no null or undefined values', () => {
        result.detections.forEach(det => {
          Object.values(det).forEach(value => {
            expect(value).not.toBeNull();
            expect(value).not.toBeUndefined();
          });
          expect(det).not.toHaveProperty('sector');
          expect(det).not.toHaveProperty('bearingDeg');
        });
      });

      it('reports the coverage', () => {
        expect(result.coverage).toEqual({
          kind: 'fetched',
          fetchedAt: '2026-07-14T21:10:00.000Z',
          complete: true,
          flights: 9,
          devicesDropped: 2,
        });
      });

      it('drops events older than maxAgeH, in the future or on another date', () => {
        const book = {
          devices: [device()],
          flights: [
            flight({ start_tsp: at('00:05'), stop_tsp: at('01:00') }),
            flight({ start_tsp: at('21:00'), stop_tsp: at('21:20') }),
            flight({ start_tsp: at('21:55'), stop_tsp: at('22:30') }),
          ],
        };
        const now = Date.parse('2026-07-15T00:30:00Z');
        const kept = ognToDetections(book, { date: DATE, cfg, now }).detections;
        // 00:05Z is older than 24 h; 22:30Z (00:30 local) is on 07-15
        expect(kept.map(d => [d.kind, d.time])).toEqual([
          ['landing', at('01:00')],
          ['takeoff', at('21:00')],
          ['landing', at('21:20')],
          ['takeoff', at('21:55')],
        ]);
        const early = ognToDetections(book, { date: DATE, cfg, now: Date.parse('2026-07-14T21:10:00Z') });
        expect(early.detections.map(d => d.time)).not.toContain(at('21:20'));
      });

      it('copes with an empty logbook', () => {
        expect(ognToDetections({}, { date: DATE, cfg, now: NOW })).toEqual({
          detections: [],
          coverage: { kind: 'fetched', fetchedAt: '2026-07-14T21:10:00.000Z', complete: true, flights: 0, devicesDropped: 0 },
        });
      });
    });
  });
});
