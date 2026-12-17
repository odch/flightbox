'use strict';

const { createEngineAirstatReports } = require('./engineAirstatReports');
const {
  generateAirstatReport,
  AirstatConfigError,
  AirstatDataError,
} = require('../airstat');
const { createFakeRtdb } = require('../airstat/testing/fakeRtdb');

const CONFIG = Object.freeze({
  project: 'lsze',
  aerodrome: { ICAO: 'LSZE', runways: [{ name: '12', type: 'A' }, { name: '30', type: 'A' }] },
  memberManagement: true,
});
// 3 October 2026, 10:12 in Zurich: the creation time of the CSV
const NOW = Date.UTC(2026, 9, 3, 8, 12);

const STORE = Object.freeze({
  departures: {
    '-Na1': {
      dateTime: '2026-09-02T06:30:00.000Z', immatriculation: 'HBKOF', aircraftCategory: 'Flugzeug',
      flightType: 'private', location: 'LSZH', runway: '30', departureRoute: 'W', lastname: 'Muster',
      email: 'max@example.com', memberNr: '4711',
    },
  },
  arrivals: {
    '-Nb1': {
      dateTime: '2026-09-02T07:15:00.000Z', immatriculation: 'HBKOF', aircraftCategory: 'Flugzeug',
      flightType: 'instruction', location: 'LSZH', runway: '12', arrivalRoute: 'N', landingCount: 2,
      landingFeeTotal: 20,
    },
  },
  settings: { aircrafts: { club: { HBKOF: true } } },
  aerodromes: { LSZE: { name: 'Bad Ragaz' }, LSZH: { name: 'Zürich' } },
});

const ENGINE_READS = [
  '/departures', '/arrivals', '/settings/aircrafts/club', '/settings/aircrafts/homeBase', '/aerodromes',
];

describe('functions', () => {
  describe('reports/adapters/engineAirstatReports', () => {
    let now;

    beforeEach(() => {
      now = jest.spyOn(Date, 'now').mockReturnValue(NOW);
    });

    afterEach(() => {
      now.mockRestore();
    });

    it.each([
      ['no db', undefined],
      ['a db that is no function', createFakeRtdb(STORE)],
      ['a db of null', null],
    ])('refuses %s', (_, db) => {
      expect(() => createEngineAirstatReports({ db, config: CONFIG })).toThrow(TypeError);
    });

    it('refuses to be created without arguments', () => {
      expect(() => createEngineAirstatReports()).toThrow(TypeError);
    });

    it('does not touch the database when it is created', () => {
      const db = jest.fn();
      createEngineAirstatReports({ db, config: CONFIG });
      expect(db).not.toHaveBeenCalled();
    });

    it('answers the CSV of the engine, its file name and its row count', async () => {
      const fake = createFakeRtdb(STORE);
      const airstatReports = createEngineAirstatReports({ db: () => fake, config: CONFIG });
      const request = { year: 2026, month: 9, internal: true, delimiter: ';' };

      const result = await airstatReports.generate(request);

      const expected = await generateAirstatReport(createFakeRtdb(STORE), CONFIG, request, { now: NOW });
      expect(result).toStrictEqual({ csv: expected.csv, fileName: expected.fileName, rowCount: expected.rowCount });
      expect(result.fileName).toBe('ARP_LSZE_092026_internal.csv');
      expect(result.rowCount).toBe(3);
      expect(result.csv.split('\n')[0]).toBe('ARP;TYPMO;ACREG;TYPTR;NUMMO;ORIDE;PAX;DATMO;TIMMO;PIMO;TYPPI;DIRDE;'
        + 'CID;CDT;CDM;KEY;MEMBERNR;LASTNAME;EMAIL;MTOW;CLUB;HOME_BASE;ORIGINAL_ORIDE;REMARKS;FEES;LDG_COUNT;'
        + 'GA_COUNT;PAYMENT_METHOD;INVOICE_RECIPIENT');
      expect(result.csv.split('\n')[1]).toBe('LSZE;D;HBKOF;42;1;LSZH;0;20260902;0830;30;A;W;LSZE;20261003;1012;'
        + 'NA1;4711;Muster;max@example.com;;1;;;;0;0;0;;');
    });

    it('answers the CSV without the internal columns, with the comma', async () => {
      const fake = createFakeRtdb(STORE);
      const airstatReports = createEngineAirstatReports({ db: () => fake, config: CONFIG });

      const result = await airstatReports.generate({ year: 2026, month: 9, internal: false, delimiter: ',' });

      expect(result.fileName).toBe('ARP_LSZE_092026.csv');
      expect(result.csv.split('\n')).toEqual([
        'ARP,TYPMO,ACREG,TYPTR,NUMMO,ORIDE,PAX,DATMO,TIMMO,PIMO,TYPPI,DIRDE,CID,CDT,CDM',
        'LSZE,D,HBKOF,42,1,LSZH,0,20260902,0830,30,A,W,LSZE,20261003,1012',
        'LSZE,A,HBKOF,43,1,LSZH,0,20260902,0915,12,A,N,LSZE,20261003,1012',
        'LSZE,V,HBKOF,43,2,LSZE,0,20260902,0915,12,A,,LSZE,20261003,1012',
        '',
      ]);
      expect(result.csv).not.toContain('Muster');
    });

    it('reads the month and the reference data of the engine on the database of the moment', async () => {
      const fake = createFakeRtdb(STORE);
      const db = jest.fn(() => fake);
      const airstatReports = createEngineAirstatReports({ db, config: CONFIG });

      await airstatReports.generate({ year: 2026, month: 9, internal: false, delimiter: ',' });

      expect(db).toHaveBeenCalled();
      expect(fake.calls.map(call => call.path)).toEqual(ENGINE_READS);
      expect(fake.calls[0]).toEqual({
        path: '/departures', orderByChild: 'dateTime',
        startAt: '2026-08-31T22:00:00.000Z', endAt: '2026-09-30T21:59:59.999Z',
      });
    });

    it('takes the member number column from the project config', async () => {
      const fake = createFakeRtdb(STORE);
      const airstatReports = createEngineAirstatReports({
        db: () => fake, config: { ...CONFIG, memberManagement: false },
      });

      const { csv } = await airstatReports.generate({ year: 2026, month: 9, internal: true, delimiter: ',' });

      expect(csv.split('\n')[0]).not.toContain('MEMBERNR');
      expect(csv).not.toContain('4711');
    });

    it('rejects with the problems of movements the report cannot render', async () => {
      const store = {
        ...STORE,
        arrivals: { '-Nb1': { ...STORE.arrivals['-Nb1'], flightType: 'bogus' } },
      };
      const airstatReports = createEngineAirstatReports({ db: () => createFakeRtdb(store), config: CONFIG });

      const error = await airstatReports.generate({ year: 2026, month: 9, internal: false, delimiter: ',' })
        .then(() => null, e => e);

      expect(error).toBeInstanceOf(AirstatDataError);
      expect(error.problems).toEqual([
        { code: 'unknown_flight_type', list: 'arrivals', key: '-Nb1', reference: 'NB1', value: 'bogus' },
      ]);
    });

    it('rejects a project config without an aerodrome before reading anything', async () => {
      const fake = createFakeRtdb(STORE);
      const airstatReports = createEngineAirstatReports({ db: () => fake, config: {} });

      await expect(airstatReports.generate({ year: 2026, month: 9, internal: false, delimiter: ',' }))
        .rejects.toBeInstanceOf(AirstatConfigError);
      expect(fake.calls).toEqual([]);
    });

    it('passes a failure of the database on', async () => {
      const failure = new Error('database down');
      const airstatReports = createEngineAirstatReports({
        db: () => ({ ref: () => { throw failure; } }), config: CONFIG,
      });

      await expect(airstatReports.generate({ year: 2026, month: 9, internal: false, delimiter: ',' }))
        .rejects.toBe(failure);
    });
  });
});
