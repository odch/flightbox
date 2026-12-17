// LandingsReport imports firebase and movements; set __CONF__ before loading modules.
// Globals must be set via jest.resetModules() + require() because ES imports are hoisted.

describe('util', () => {
  describe('LandingsReport', () => {
    let LandingsReport;
    let firebase;
    let loadLandingArrivals;
    let getIdToken;
    let fetchAircrafts;

    beforeEach(() => {
      global.__CONF__ = {
        aerodrome: {
          ICAO: 'LSZT',
          runways: [
            {name: '10', type: 'A'},
            {name: '28', type: 'A'},
          ],
        },
        enabledFlightTypes: {0: 'private', 1: 'instruction'},
        memberManagement: false,
      };

      jest.resetModules();
      jest.mock('./firebase');
      jest.mock('./aircrafts');
      jest.mock('../modules/reports/remote');

      firebase = require('./firebase').default;
      ({getIdToken} = require('./firebase'));
      getIdToken.mockResolvedValue('id-token');
      ({loadLandingArrivals} = require('../modules/reports/remote'));
      loadLandingArrivals.mockResolvedValue([]);
      fetchAircrafts = require('./aircrafts').fetch;
      fetchAircrafts.mockResolvedValue({club: {}, homeBase: {}});
      LandingsReport = require('./LandingsReport').default;
    });

    // Helper: build a fake Firebase snapshot with an array of plain movement objects.
    // Each object has local date+time; we convert to UTC dateTime for firebaseToLocal.
    function makeArrivalsSnapshot(movementObjects) {
      return {
        forEach: (fn) => {
          movementObjects.forEach((mov, i) => {
            const dateTime = new Date(`${mov.date}T${mov.time}:00`).toISOString();
            fn({
              key: `key-${i}`,
              val: () => ({
                dateTime,
                immatriculation: mov.immatriculation,
                mtow: mov.mtow,
                landingCount: mov.landingCount,
              }),
            });
          });
        },
      };
    }

    function makeMockRef() {
      return {
        orderByChild: jest.fn().mockReturnThis(),
        startAt: jest.fn().mockReturnThis(),
        endAt: jest.fn().mockReturnThis(),
        once: jest.fn(),
      };
    }

    describe('constructor', () => {
      it('pads single-digit month with leading zero', () => {
        const report = new LandingsReport(2023, 3);
        expect(report.startDate).toBe('2023-03-01');
      });

      it('does not double-pad two-digit month', () => {
        const report = new LandingsReport(2023, 11);
        expect(report.startDate).toBe('2023-11-01');
      });

      it('computes endDate as last day of month', () => {
        const report = new LandingsReport(2023, 2);
        expect(report.endDate).toBe('2023-02-28');
      });

      it('uses comma as default delimiter', () => {
        const report = new LandingsReport(2023, 1);
        expect(report.delimiter).toBe(',');
      });

      it('keeps year and month as numbers for the request', () => {
        const report = new LandingsReport(2023, 6);
        expect(report.year).toBe(2023);
        expect(report.month).toBe(6);
        expect(report.startDate).toBe('2023-06-01');
      });

      it('uses custom delimiter when provided', () => {
        const report = new LandingsReport(2023, 1, {delimiter: ';'});
        expect(report.delimiter).toBe(';');
      });
    });

    describe('getAircraftsSummary', () => {
      it('aggregates landings by immatriculation', () => {
        const report = new LandingsReport(2023, 6);

        const arrivals = makeArrivalsSnapshot([
          {date: '2023-06-01', time: '10:00', immatriculation: 'HB-KOF', mtow: 750, landingCount: 2},
          {date: '2023-06-02', time: '11:00', immatriculation: 'HB-KOF', mtow: 750, landingCount: 3},
        ]);

        const summary = report.getAircraftsSummary(arrivals);
        expect(summary).toHaveLength(1);
        expect(summary[0].immatriculation).toBe('HB-KOF');
        expect(summary[0].landingCount).toBe(5);
      });

      it('handles a __proto__ immatriculation without corrupting the summary', () => {
        const report = new LandingsReport(2023, 6);

        const arrivals = makeArrivalsSnapshot([
          {date: '2023-06-01', time: '10:00', immatriculation: '__proto__', mtow: 750, landingCount: 2},
        ]);

        const summary = report.getAircraftsSummary(arrivals);
        expect(summary).toHaveLength(1);
        expect(summary[0].immatriculation).toBe('__proto__');
        expect(summary[0].landingCount).toBe(2);
      });

      it('marks invalidMtow when mtow differs across records', () => {
        const report = new LandingsReport(2023, 6);

        const arrivals = makeArrivalsSnapshot([
          {date: '2023-06-01', time: '10:00', immatriculation: 'HB-KOF', mtow: 750, landingCount: 1},
          {date: '2023-06-02', time: '11:00', immatriculation: 'HB-KOF', mtow: 800, landingCount: 1},
        ]);

        const summary = report.getAircraftsSummary(arrivals);
        expect(summary[0].invalidMtow).toBe(true);
      });

      it('does not mark invalidMtow when mtow is consistent', () => {
        const report = new LandingsReport(2023, 6);

        const arrivals = makeArrivalsSnapshot([
          {date: '2023-06-01', time: '10:00', immatriculation: 'HB-KOF', mtow: 750, landingCount: 1},
          {date: '2023-06-02', time: '11:00', immatriculation: 'HB-KOF', mtow: 750, landingCount: 1},
        ]);

        const summary = report.getAircraftsSummary(arrivals);
        expect(summary[0].invalidMtow).toBe(false);
      });

      it('handles missing landingCount (non-number) gracefully', () => {
        const report = new LandingsReport(2023, 6);

        const snapshot = {
          forEach: (fn) => {
            fn({
              key: 'k1',
              val: () => ({
                dateTime: '2023-06-01T08:00:00.000Z',
                immatriculation: 'HB-KOF',
                mtow: 750,
                // landingCount omitted
              }),
            });
          },
        };

        const summary = report.getAircraftsSummary(snapshot);
        expect(summary[0].landingCount).toBe(0);
      });

      it('sorts results alphabetically by immatriculation', () => {
        const report = new LandingsReport(2023, 6);

        const arrivals = makeArrivalsSnapshot([
          {date: '2023-06-01', time: '10:00', immatriculation: 'HB-ZZZ', mtow: 750, landingCount: 1},
          {date: '2023-06-01', time: '11:00', immatriculation: 'HB-AAA', mtow: 750, landingCount: 1},
        ]);

        const summary = report.getAircraftsSummary(arrivals);
        expect(summary[0].immatriculation).toBe('HB-AAA');
        expect(summary[1].immatriculation).toBe('HB-ZZZ');
      });

      // The landings data of the API has no dateTime: the summary needs none
      it('sums records without a dateTime', () => {
        const report = new LandingsReport(2023, 6);
        const records = [
          {key: '-Na1', val: () => ({immatriculation: 'HBKOF', mtow: 750, landingCount: 2})},
          {key: '-Na2', val: () => ({immatriculation: 'HBKOF', mtow: 750, landingCount: 1})},
          {key: '-Na3', val: () => ({immatriculation: 'HBXAB', mtow: 980})},
        ];

        expect(report.getAircraftsSummary(records)).toEqual([
          {immatriculation: 'HBKOF', mtow: 750, landingCount: 3, invalidMtow: false},
          {immatriculation: 'HBXAB', mtow: 980, landingCount: 0, invalidMtow: false},
        ]);
      });

      it('handles empty arrivals snapshot', () => {
        const report = new LandingsReport(2023, 6);
        const arrivals = {forEach: () => {}};
        const summary = report.getAircraftsSummary(arrivals);
        expect(summary).toHaveLength(0);
      });

      it('tracks multiple distinct aircraft', () => {
        const report = new LandingsReport(2023, 6);
        const arrivals = makeArrivalsSnapshot([
          {date: '2023-06-01', time: '10:00', immatriculation: 'HB-AAA', mtow: 600, landingCount: 1},
          {date: '2023-06-01', time: '11:00', immatriculation: 'HB-BBB', mtow: 750, landingCount: 2},
        ]);
        const summary = report.getAircraftsSummary(arrivals);
        expect(summary).toHaveLength(2);
      });
    });

    describe('getRecordString', () => {
      it('builds CSV row with all fields', () => {
        const report = new LandingsReport(2023, 6);
        const aircrafts = {
          club: {'HB-KOF': true},
          homeBase: {'HB-KOF': true},
        };
        const record = {immatriculation: 'HB-KOF', mtow: 750, landingCount: 5, invalidMtow: false};

        const row = report.getRecordString(record, aircrafts);
        expect(row).toContain('HB-KOF');
        expect(row).toContain('750');
        expect(row).toContain('5');
      });

      it('sets Club to 1 when in club list', () => {
        const report = new LandingsReport(2023, 6);
        const aircrafts = {club: {'HB-KOF': true}, homeBase: {}};
        const record = {immatriculation: 'HB-KOF', mtow: 750, landingCount: 1, invalidMtow: false};

        const row = report.getRecordString(record, aircrafts);
        const parts = row.split(',');
        expect(parts[3]).toBe('1'); // Club
      });

      it('sets Club undefined when not in club list', () => {
        const report = new LandingsReport(2023, 6);
        const aircrafts = {club: {}, homeBase: {}};
        const record = {immatriculation: 'HB-KOF', mtow: 750, landingCount: 1, invalidMtow: false};

        const row = report.getRecordString(record, aircrafts);
        const parts = row.split(',');
        expect(parts[3]).toBe(''); // Club undefined -> empty
        expect(parts[4]).toBe(''); // HomeBase undefined -> empty
      });

      it('HomeBase column is always empty due to key mismatch (Homebase vs HomeBase)', () => {
        // LandingsReport.header has 'Homebase' (lowercase b) but csvRecord uses 'HomeBase',
        // so csvRecord['Homebase'] is always undefined -> always empty in CSV output.
        const report = new LandingsReport(2023, 6);
        const aircrafts = {club: {}, homeBase: {'HB-KOF': true}};
        const record = {immatriculation: 'HB-KOF', mtow: 750, landingCount: 1, invalidMtow: false};

        const row = report.getRecordString(record, aircrafts);
        const parts = row.split(',');
        expect(parts[4]).toBe(''); // always empty due to case mismatch in source
      });

      it('sets InvalidMTOW to 1 when invalidMtow is true', () => {
        const report = new LandingsReport(2023, 6);
        const aircrafts = {club: {}, homeBase: {}};
        const record = {immatriculation: 'HB-KOF', mtow: 750, landingCount: 1, invalidMtow: true};

        const row = report.getRecordString(record, aircrafts);
        const parts = row.split(',');
        expect(parts[5]).toBe('1');
      });

      it('sets InvalidMTOW undefined when invalidMtow is false', () => {
        const report = new LandingsReport(2023, 6);
        const aircrafts = {club: {}, homeBase: {}};
        const record = {immatriculation: 'HB-KOF', mtow: 750, landingCount: 1, invalidMtow: false};

        const row = report.getRecordString(record, aircrafts);
        const parts = row.split(',');
        expect(parts[5]).toBe('');
      });

      it('uses custom delimiter', () => {
        const report = new LandingsReport(2023, 6, {delimiter: ';'});
        const aircrafts = {club: {}, homeBase: {}};
        const record = {immatriculation: 'HB-KOF', mtow: 750, landingCount: 1, invalidMtow: false};

        const row = report.getRecordString(record, aircrafts);
        expect(row).toContain(';');
      });
    });

    describe('buildContent', () => {
      it('produces CSV with header and data rows', () => {
        const report = new LandingsReport(2023, 6);
        const aircrafts = {club: {}, homeBase: {}};

        const arrivals = makeArrivalsSnapshot([
          {date: '2023-06-01', time: '10:00', immatriculation: 'HB-KOF', mtow: 750, landingCount: 2},
        ]);

        const content = report.buildContent(arrivals, aircrafts);
        expect(content).toContain('Registration');
        expect(content).toContain('MTOW');
        expect(content).toContain('HB-KOF');
      });

      it('produces only header row when no arrivals', () => {
        const report = new LandingsReport(2023, 6);
        const aircrafts = {club: {}, homeBase: {}};
        const arrivals = {forEach: () => {}};

        const content = report.buildContent(arrivals, aircrafts);
        const lines = content.split('\n');
        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain('Registration');
      });
    });

    describe('build', () => {
      it('returns a Download object containing CSV content', () => {
        const report = new LandingsReport(2023, 6);
        const arrivals = {forEach: () => {}};
        const aircrafts = {club: {}, homeBase: {}};

        const download = report.build(arrivals, aircrafts);

        expect(download.filename).toContain('landings_');
        expect(download.content).toContain('data:text/csv');
      });

      it('includes start and end dates in filename', () => {
        const report = new LandingsReport(2023, 6);
        const arrivals = {forEach: () => {}};
        const aircrafts = {club: {}, homeBase: {}};

        const download = report.build(arrivals, aircrafts);

        expect(download.filename).toBe('landings_2023-06-01_2023-06-30.csv');
      });
    });

    describe('static header', () => {
      it('contains the expected column names', () => {
        expect(LandingsReport.header).toEqual([
          'Registration',
          'MTOW',
          'Landings',
          'Club',
          'Homebase',
          'InvalidMTOW',
        ]);
      });
    });

    describe('readArrivals', () => {
      it('reads the arrivals of the month through the API with the ID token', async () => {
        const records = [{key: '-Na1', val: () => ({immatriculation: 'HBKOF', mtow: 750, landingCount: 1})}];
        loadLandingArrivals.mockResolvedValue(records);

        const report = new LandingsReport(2023, 6);

        await expect(report.readArrivals()).resolves.toBe(records);
        expect(loadLandingArrivals.mock.calls).toEqual([[2023, 6, 'id-token']]);
      });

      it('rejects with the error of the API', async () => {
        const failure = new Error('Failed to GET reports/landings/arrivals?year=2023&month=6: 403');
        loadLandingArrivals.mockRejectedValue(failure);

        await expect(new LandingsReport(2023, 6).readArrivals()).rejects.toBe(failure);
      });

      it('does not ask the API without an ID token', async () => {
        const failure = new Error('no user');
        getIdToken.mockRejectedValue(failure);

        await expect(new LandingsReport(2023, 6).readArrivals()).rejects.toBe(failure);
        expect(loadLandingArrivals).not.toHaveBeenCalled();
      });
    });

    describe('generate', () => {
      it('resolves with a Download after fetching arrivals and aircrafts', async () => {
        loadLandingArrivals.mockResolvedValue([
          {key: '-Na1', val: () => ({immatriculation: 'HBKOF', mtow: 750, landingCount: 2})},
          {key: '-Na2', val: () => ({immatriculation: 'HBKOF', mtow: 750, landingCount: 1})},
        ]);
        fetchAircrafts.mockResolvedValue({club: {HBKOF: true}, homeBase: {}});

        const download = await new LandingsReport(2023, 6).generate();

        expect(download.filename).toBe('landings_2023-06-01_2023-06-30.csv');
        expect(download.content).toContain('\nHBKOF,750,3,1,');
        expect(fetchAircrafts).toHaveBeenCalledTimes(1);
      });

      it('rejects when the API rejects', async () => {
        const failure = new Error('Failed to GET reports/landings/arrivals?year=2023&month=6: 500');
        loadLandingArrivals.mockRejectedValue(failure);

        await expect(new LandingsReport(2023, 6).generate()).rejects.toBe(failure);
      });

      it('rejects when the aircraft lists cannot be read', async () => {
        const failure = new Error('aircrafts down');
        fetchAircrafts.mockRejectedValue(failure);

        await expect(new LandingsReport(2023, 6).generate()).rejects.toBe(failure);
      });
    });
  });
});
