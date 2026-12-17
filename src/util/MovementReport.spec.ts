// The airstat CSV comes from the server's engine (GET /api/reports/airstat):
// the report asks for it with the admin's ID token and starts its download
// under the file name it always had. MovementReport reads __CONF__ at module
// load time. Use jest.resetModules() + require() so that global.__CONF__ is
// set before any module executes.

const SERVER_CSV = 'ARP,TYPMO,ACREG,TYPTR,NUMMO,ORIDE,PAX,DATMO,TIMMO,PIMO,TYPPI,DIRDE,CID,CDT,CDM\n'
  + 'LSZT,D,HBKOF,42,1,LSZB,0,20230602,1000,10,A,N,LSZT,20230703,0912\n';

describe('util', () => {
  describe('MovementReport', () => {
    let MovementReport;
    let loadAirstatCsv;
    let getIdToken;

    beforeEach(() => {
      global.__CONF__ = {
        aerodrome: {
          ICAO: 'LSZT',
          runways: {
            0: {name: '10', type: 'A'},
            1: {name: '28', type: 'A'},
          },
        },
        enabledFlightTypes: {0: 'private', 1: 'instruction'},
        memberManagement: false,
      };

      jest.resetModules();
      jest.mock('./firebase');
      jest.mock('../modules/reports/remote');

      ({getIdToken} = require('./firebase'));
      getIdToken.mockResolvedValue('id-token');
      ({loadAirstatCsv} = require('../modules/reports/remote'));
      loadAirstatCsv.mockResolvedValue(SERVER_CSV);
      MovementReport = require('./MovementReport').default;
    });

    describe('getFileName', () => {
      it('returns CSV filename based on ICAO and month', () => {
        const report = new MovementReport(2023, 6);
        expect(report.getFileName()).toBe('ARP_LSZT_062023.csv');
      });

      it('appends _internal when options.internal is true', () => {
        const report = new MovementReport(2023, 6, {internal: true});
        expect(report.getFileName()).toBe('ARP_LSZT_062023_internal.csv');
      });

      it('pads the month and keeps a two-digit one', () => {
        expect(new MovementReport(2023, 3).getFileName()).toBe('ARP_LSZT_032023.csv');
        expect(new MovementReport(2023, 11).getFileName()).toBe('ARP_LSZT_112023.csv');
      });

      it('appends _internal only for the boolean true', () => {
        expect(new MovementReport(2023, 6, {internal: 'true'}).getFileName()).toBe('ARP_LSZT_062023.csv');
      });
    });

    describe('generate', () => {
      it('asks the API for the CSV of the month with the ID token', async () => {
        await new MovementReport(2023, 6).generate();

        expect(loadAirstatCsv.mock.calls).toEqual([[2023, 6, {internal: false, delimiter: ','}, 'id-token']]);
      });

      it('asks for the internal columns and the delimiter of the form', async () => {
        await new MovementReport(2023, 12, {internal: true, delimiter: ';'}).generate();
        await new MovementReport(2023, 12, {internal: 'true', delimiter: ','}).generate();

        expect(loadAirstatCsv.mock.calls).toEqual([
          [2023, 12, {internal: true, delimiter: ';'}, 'id-token'],
          [2023, 12, {internal: false, delimiter: ','}, 'id-token'],
        ]);
      });

      it('starts the download of the CSV of the server under the file name of the report', async () => {
        const download = await new MovementReport(2023, 6).generate();

        expect(download.filename).toBe('ARP_LSZT_062023.csv');
        expect(download.mimeType).toBe('text/csv;charset=utf-8;');
        expect(download.content).toBe(`data:text/csv;charset=utf-8,${SERVER_CSV}`);
        expect(typeof download.start).toBe('function');
      });

      it('names the download of the internal columns as before', async () => {
        const download = await new MovementReport(2023, 6, {internal: true}).generate();

        expect(download.filename).toBe('ARP_LSZT_062023_internal.csv');
      });

      it('builds no CSV of its own: the download holds the CSV of the server as it is', async () => {
        const csv = 'whatever,the,server,answers\n';
        loadAirstatCsv.mockResolvedValue(csv);

        const download = await new MovementReport(2023, 6).generate();

        expect(download.content).toBe(`data:text/csv;charset=utf-8,${csv}`);
      });

      it('rejects with the error of the API', async () => {
        const failure = new Error('Failed to GET reports/airstat?year=2023&month=6&internal=false&delimiter=comma: 403');
        loadAirstatCsv.mockRejectedValue(failure);

        await expect(new MovementReport(2023, 6).generate()).rejects.toBe(failure);
      });

      it('does not ask the API without an ID token', async () => {
        const failure = new Error('no user');
        getIdToken.mockRejectedValue(failure);

        await expect(new MovementReport(2023, 6).generate()).rejects.toBe(failure);
        expect(loadAirstatCsv).not.toHaveBeenCalled();
      });
    });
  });
});
