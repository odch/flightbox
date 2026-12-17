// YearlySummaryReport reads __CONF__ at module load time. Use jest.resetModules()
// + require() so global.__CONF__ is set before any module executes.
// The summary is made of the twelve airstat CSVs of the server's engine
// (GET /api/reports/airstat), each without the internal columns.

describe('util', () => {
  describe('YearlySummaryReport', () => {
    let YearlySummaryReport;
    let loadAirstatCsv;
    let getIdToken;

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
      jest.mock('../modules/reports/remote');

      ({getIdToken} = require('./firebase'));
      getIdToken.mockResolvedValue('id-token');
      ({loadAirstatCsv} = require('../modules/reports/remote'));
      loadAirstatCsv.mockResolvedValue(buildCsv([]));
      YearlySummaryReport = require('./YearlySummaryReport').default;
    });

    // Build a minimal CSV line that getMonthSummary can parse.
    // Column indices: 0=ARP, 1=TYPMO, 2=ACREG, 3=TYPTR, 4=NUMMO, 5=ORIDE, 6=PAX, 9=PIMO
    function buildCsvLine({
      typmo = 'A',
      typtr = 42,
      nummo = 1,
      oride = 'LSZT',
      pax = 0,
      rwy = '10',
    } = {}) {
      return `LSZT,${typmo},HB-KOF,${typtr},${nummo},${oride},${pax},20230601,1000,${rwy}`;
    }

    // A report that never settles fails fast instead of waiting for the jest
    // timeout
    function settledWithin<T>(promise: Promise<T>, ms = 1000): Promise<T> {
      let timer;
      const timeout = new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error('The report promise did not settle')), ms);
      });
      return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
    }

    // A rejected promise that code which drops it cannot turn into an
    // unhandled rejection, which would end the whole test run; awaiting it
    // still rejects
    function rejectionOf(failure: unknown): Promise<never> {
      const rejected = Promise.reject(failure);
      rejected.catch(() => undefined);
      return rejected;
    }

    function buildCsv(lines) {
      const header = 'ARP,TYPMO,ACREG,TYPTR,NUMMO,ORIDE,PAX,DATMO,TIMMO,PIMO,TYPPI,DIRDE,CID,CDT,CDM';
      return [header, ...lines].join('\n');
    }

    describe('constructor', () => {
      it('stores year and options', () => {
        const report = new YearlySummaryReport(2023, {delimiter: ';'});
        expect(report.year).toBe(2023);
        expect(report.delimiter).toBe(';');
      });

      it('defaults delimiter to comma', () => {
        const report = new YearlySummaryReport(2023, {});
        expect(report.delimiter).toBe(',');
      });
    });

    describe('buildContent', () => {
      it('includes header row as first line', () => {
        const report = new YearlySummaryReport(2023, {});
        const emptyCsv = buildCsv([]);
        const monthsData = Array(12).fill(emptyCsv);
        const content = report.buildContent(monthsData);
        const firstLine = content.split('\n')[0];
        expect(firstLine).toContain('Month');
        expect(firstLine).toContain('RWY10');
        expect(firstLine).toContain('RWY28');
      });

      it('produces 13 lines total (1 header + 12 months)', () => {
        const report = new YearlySummaryReport(2023, {});
        const emptyCsv = buildCsv([]);
        const monthsData = Array(12).fill(emptyCsv);
        const content = report.buildContent(monthsData);
        expect(content.split('\n')).toHaveLength(13);
      });

      it('uses custom delimiter in header', () => {
        const report = new YearlySummaryReport(2023, {delimiter: ';'});
        const emptyCsv = buildCsv([]);
        const monthsData = Array(12).fill(emptyCsv);
        const content = report.buildContent(monthsData);
        expect(content.split('\n')[0]).toContain(';');
      });
    });

    describe('getMonthSummary', () => {
      it('returns a comma-delimited string with month number as first field', () => {
        const report = new YearlySummaryReport(2023, {});
        const result = report.getMonthSummary(3, buildCsv([]));
        expect(result.startsWith('3,')).toBe(true);
      });

      it('counts private arrival into PrivateAway when ORIDE is not local ICAO', () => {
        const report = new YearlySummaryReport(2023, {});
        const csv = buildCsv([buildCsvLine({typmo: 'A', typtr: 42, nummo: 1, oride: 'LSZB', pax: 0})]);
        const result = report.getMonthSummary(1, csv);
        const values = result.split(',');
        const header = YearlySummaryReport.header;
        expect(parseInt(values[header.indexOf('PrivateAway')])).toBe(1);
      });

      it('counts private arrival into PrivateLocal when ORIDE matches local ICAO', () => {
        const report = new YearlySummaryReport(2023, {});
        const csv = buildCsv([buildCsvLine({typmo: 'A', typtr: 42, nummo: 1, oride: 'LSZT', pax: 0})]);
        const result = report.getMonthSummary(1, csv);
        const values = result.split(',');
        const header = YearlySummaryReport.header;
        expect(parseInt(values[header.indexOf('PrivateLocal')])).toBe(1);
      });

      it('counts private departure into PrivateAway', () => {
        const report = new YearlySummaryReport(2023, {});
        const csv = buildCsv([buildCsvLine({typmo: 'D', typtr: 42, nummo: 1, oride: 'LSZB', pax: 0})]);
        const result = report.getMonthSummary(1, csv);
        const values = result.split(',');
        const header = YearlySummaryReport.header;
        expect(parseInt(values[header.indexOf('PrivateAway')])).toBe(1);
      });

      it('counts circuit movements (V) into PrivateCircuits', () => {
        const report = new YearlySummaryReport(2023, {});
        const csv = buildCsv([buildCsvLine({typmo: 'V', typtr: 42, nummo: 4, oride: 'LSZT', pax: 0})]);
        const result = report.getMonthSummary(1, csv);
        const values = result.split(',');
        const header = YearlySummaryReport.header;
        expect(parseInt(values[header.indexOf('PrivateCircuits')])).toBe(4);
      });

      it('counts private pax', () => {
        const report = new YearlySummaryReport(2023, {});
        const csv = buildCsv([buildCsvLine({typmo: 'A', typtr: 42, nummo: 1, oride: 'LSZB', pax: 3})]);
        const result = report.getMonthSummary(1, csv);
        const values = result.split(',');
        const header = YearlySummaryReport.header;
        expect(parseInt(values[header.indexOf('PrivatePax')])).toBe(3);
      });

      it('counts instruction arrival into InstructionAway when ORIDE != local ICAO', () => {
        const report = new YearlySummaryReport(2023, {});
        // typtr=43 (instruction aircraft)
        const csv = buildCsv([buildCsvLine({typmo: 'A', typtr: 43, nummo: 1, oride: 'LSZB', pax: 0})]);
        const result = report.getMonthSummary(1, csv);
        const values = result.split(',');
        const header = YearlySummaryReport.header;
        expect(parseInt(values[header.indexOf('InstructionAway')])).toBe(1);
      });

      it('counts instruction arrival into InstructionLocal when ORIDE matches local ICAO', () => {
        const report = new YearlySummaryReport(2023, {});
        const csv = buildCsv([buildCsvLine({typmo: 'A', typtr: 43, nummo: 1, oride: 'LSZT', pax: 0})]);
        const result = report.getMonthSummary(1, csv);
        const values = result.split(',');
        const header = YearlySummaryReport.header;
        expect(parseInt(values[header.indexOf('InstructionLocal')])).toBe(1);
      });

      it('counts instruction circuits into InstructionCircuits', () => {
        const report = new YearlySummaryReport(2023, {});
        const csv = buildCsv([buildCsvLine({typmo: 'V', typtr: 43, nummo: 6, oride: 'LSZT', pax: 0})]);
        const result = report.getMonthSummary(1, csv);
        const values = result.split(',');
        const header = YearlySummaryReport.header;
        expect(parseInt(values[header.indexOf('InstructionCircuits')])).toBe(6);
      });

      it('counts instruction pax', () => {
        const report = new YearlySummaryReport(2023, {});
        const csv = buildCsv([buildCsvLine({typmo: 'A', typtr: 43, nummo: 1, oride: 'LSZB', pax: 2})]);
        const result = report.getMonthSummary(1, csv);
        const values = result.split(',');
        const header = YearlySummaryReport.header;
        expect(parseInt(values[header.indexOf('InstructionPax')])).toBe(2);
      });

      it('counts helicopter movements into Helicopter', () => {
        const report = new YearlySummaryReport(2023, {});
        // typtr=64 (private helicopter)
        const csv = buildCsv([buildCsvLine({typmo: 'A', typtr: 64, nummo: 1, oride: 'LSZB', pax: 0})]);
        const result = report.getMonthSummary(1, csv);
        const values = result.split(',');
        const header = YearlySummaryReport.header;
        expect(parseInt(values[header.indexOf('Helicopter')])).toBe(1);
      });

      it('counts private helicopter circuits into PrivateCircuits', () => {
        const report = new YearlySummaryReport(2023, {});
        // typtr=64 (private helicopter), typmo=V (circuits)
        const csv = buildCsv([buildCsvLine({typmo: 'V', typtr: 64, nummo: 4, oride: 'LSZT', pax: 0})]);
        const result = report.getMonthSummary(1, csv);
        const values = result.split(',');
        const header = YearlySummaryReport.header;
        expect(parseInt(values[header.indexOf('PrivateCircuits')])).toBe(4);
      });

      it('counts runway usage into the appropriate RWY column', () => {
        const report = new YearlySummaryReport(2023, {});
        const csv = buildCsv([buildCsvLine({typmo: 'A', typtr: 42, nummo: 1, oride: 'LSZB', pax: 0, rwy: '28'})]);
        const result = report.getMonthSummary(1, csv);
        const values = result.split(',');
        const header = YearlySummaryReport.header;
        expect(parseInt(values[header.indexOf('RWY28')])).toBe(1);
        expect(parseInt(values[header.indexOf('RWY10')])).toBe(0);
      });

      it('calculates Total as sum of both runways', () => {
        const report = new YearlySummaryReport(2023, {});
        const csv = buildCsv([
          buildCsvLine({typmo: 'A', typtr: 42, nummo: 1, oride: 'LSZB', pax: 0, rwy: '10'}),
          buildCsvLine({typmo: 'A', typtr: 42, nummo: 1, oride: 'LSZB', pax: 0, rwy: '28'}),
        ]);
        const result = report.getMonthSummary(1, csv);
        const values = result.split(',');
        const header = YearlySummaryReport.header;
        expect(parseInt(values[header.indexOf('Total')])).toBe(2);
      });

      it('calculates TotalCircuits as sum of private and instruction circuits', () => {
        const report = new YearlySummaryReport(2023, {});
        const csv = buildCsv([
          buildCsvLine({typmo: 'V', typtr: 42, nummo: 2, oride: 'LSZT', pax: 0}),
          buildCsvLine({typmo: 'V', typtr: 43, nummo: 3, oride: 'LSZT', pax: 0}),
        ]);
        const result = report.getMonthSummary(1, csv);
        const values = result.split(',');
        const header = YearlySummaryReport.header;
        expect(parseInt(values[header.indexOf('TotalCircuits')])).toBe(5);
      });

      it('handles arrival with nummo > 1 (splits into arrival + circuits)', () => {
        const report = new YearlySummaryReport(2023, {});
        // nummo=3 means 1 real arrival + 2 circuits
        const csv = buildCsv([buildCsvLine({typmo: 'A', typtr: 42, nummo: 3, oride: 'LSZB', pax: 0})]);
        const result = report.getMonthSummary(1, csv);
        const values = result.split(',');
        const header = YearlySummaryReport.header;
        expect(parseInt(values[header.indexOf('PrivateAway')])).toBe(1);
        expect(parseInt(values[header.indexOf('PrivateCircuits')])).toBe(2);
      });

      it('handles instruction arrival with nummo > 1 (splits into arrival + circuits)', () => {
        const report = new YearlySummaryReport(2023, {});
        const csv = buildCsv([buildCsvLine({typmo: 'A', typtr: 43, nummo: 3, oride: 'LSZB', pax: 0})]);
        const result = report.getMonthSummary(1, csv);
        const values = result.split(',');
        const header = YearlySummaryReport.header;
        expect(parseInt(values[header.indexOf('InstructionAway')])).toBe(1);
        expect(parseInt(values[header.indexOf('InstructionCircuits')])).toBe(2);
      });

      it('ignores other flight types (aerotow) without throwing', () => {
        const report = new YearlySummaryReport(2023, {});
        // typtr=52 (aerotow - neither private nor instruction)
        const csv = buildCsv([buildCsvLine({typmo: 'A', typtr: 52, nummo: 1, oride: 'LSZB', pax: 0})]);
        expect(() => report.getMonthSummary(1, csv)).not.toThrow();
      });

      it('handles empty CSV (no data rows) producing zero totals', () => {
        const report = new YearlySummaryReport(2023, {});
        const result = report.getMonthSummary(1, buildCsv([]));
        const values = result.split(',');
        const header = YearlySummaryReport.header;
        expect(values[header.indexOf('Total')]).toBe('0');
        expect(values[header.indexOf('TotalCircuits')]).toBe('0');
      });

      it('uses semicolon delimiter when set', () => {
        const report = new YearlySummaryReport(2023, {delimiter: ';'});
        const result = report.getMonthSummary(1, buildCsv([]));
        expect(result).toContain(';');
      });

      it('accumulates circuit runway counts', () => {
        const report = new YearlySummaryReport(2023, {});
        // Circuits (V) on RWY28
        const csv = buildCsv([buildCsvLine({typmo: 'V', typtr: 42, nummo: 4, oride: 'LSZT', pax: 0, rwy: '28'})]);
        const result = report.getMonthSummary(1, csv);
        const values = result.split(',');
        const header = YearlySummaryReport.header;
        expect(parseInt(values[header.indexOf('RWY28')])).toBe(4);
      });

      it('throws for private movement with unexpected traffic type (not A or V) and nummo > 1', () => {
        const report = new YearlySummaryReport(2023, {});
        // typmo=D (departure) with nummo=3 and private flight type: should throw
        const csv = buildCsv([buildCsvLine({typmo: 'D', typtr: 42, nummo: 3, oride: 'LSZB', pax: 0})]);
        expect(() => report.getMonthSummary(1, csv)).toThrow('Unexpected traffic type: D');
      });

      it('throws for private movement with even nummo (not odd) when nummo > 1', () => {
        const report = new YearlySummaryReport(2023, {});
        // typmo=A, nummo=4 (even) -> unexpected count
        const csv = buildCsv([buildCsvLine({typmo: 'A', typtr: 42, nummo: 4, oride: 'LSZB', pax: 0})]);
        expect(() => report.getMonthSummary(1, csv)).toThrow('Unexpected mov count: 4');
      });

      it('throws for instruction movement with unexpected traffic type when nummo > 1', () => {
        const report = new YearlySummaryReport(2023, {});
        // typmo=D, typtr=43 (instruction), nummo=3 -> unexpected type
        const csv = buildCsv([buildCsvLine({typmo: 'D', typtr: 43, nummo: 3, oride: 'LSZB', pax: 0})]);
        expect(() => report.getMonthSummary(1, csv)).toThrow('Unexpected traffic type: D');
      });

      it('throws for instruction movement with even nummo when nummo > 1', () => {
        const report = new YearlySummaryReport(2023, {});
        // typmo=A, typtr=43 (instruction), nummo=4 -> unexpected count
        const csv = buildCsv([buildCsvLine({typmo: 'A', typtr: 43, nummo: 4, oride: 'LSZB', pax: 0})]);
        expect(() => report.getMonthSummary(1, csv)).toThrow('Unexpected mov count: 4');
      });
    });

    describe('build', () => {
      it('returns a Download object', () => {
        const report = new YearlySummaryReport(2023, {});
        const emptyCsv = buildCsv([]);
        const monthsData = Array(12).fill(emptyCsv);

        const download = report.build(monthsData);

        expect(download.filename).toBe('summary_2023.csv');
        expect(download.content).toContain('data:text/csv');
      });
    });

    // A row of the engine's CSV without the internal columns
    function serverRow(typmo, typtr, nummo, oride, pax, rwy, day) {
      return `LSZT,${typmo},HBKOF,${typtr},${nummo},${oride},${pax},2023${day},1000,${rwy},A,N,LSZT,20240103,0912`;
    }

    // Twelve months as the server answers them: the header, the rows, and
    // the line break that ends the file
    function serverMonths() {
      const header = 'ARP,TYPMO,ACREG,TYPTR,NUMMO,ORIDE,PAX,DATMO,TIMMO,PIMO,TYPPI,DIRDE,CID,CDT,CDM';
      const months = Array.from({length: 12}, () => `${header}\n`);
      months[0] = [header,
        serverRow('D', 42, 1, 'LSZB', 1, '10', '0102'),
        serverRow('A', 42, 1, 'LSZT', 2, '28', '0102'),
        serverRow('A', 42, 1, 'LSZB', 0, '28', '0103'),
        serverRow('V', 42, 4, 'LSZT', 0, '28', '0103'),
        ''].join('\n');
      months[2] = [header,
        serverRow('A', 43, 1, 'LSZB', 1, '10', '0305'),
        serverRow('V', 43, 2, 'LSZT', 1, '10', '0305'),
        serverRow('D', 43, 1, 'LSZT', 0, '10', '0306'),
        serverRow('D', 64, 1, 'LSZB', 2, '28', '0307'),
        ''].join('\n');
      months[6] = [header,
        serverRow('D', 21, 1, 'LSZT', 3, '10', '0710'),
        serverRow('A', 11, 1, 'LSZB', 1, '28', '0711'),
        serverRow('D', 77, 1, 'LSZB', 0, '28', '0712'),
        ''].join('\n');
      return months;
    }

    // The summary getMonthSummary makes of serverMonths(); the aggregation
    // did not change when the CSVs started to come from the server
    const SUMMARY = [
      'Month,RWY10,RWY28,PrivatePax,PrivateLocal,PrivateAway,PrivateCircuits,InstructionPax,InstructionLocal,'
        + 'InstructionAway,InstructionCircuits,CommercialPax,CommercialLocal,Helicopter,Total,TotalCircuits',
      '1,1,6,3,1,2,4,0,0,0,0,0,0,0,7,4',
      '2,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0',
      '3,4,1,2,0,1,0,2,1,1,2,0,0,1,5,2',
      '4,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0',
      '5,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0',
      '6,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0',
      '7,1,2,0,0,0,0,0,0,0,0,0,0,0,3,0',
      '8,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0',
      '9,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0',
      '10,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0',
      '11,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0',
      '12,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0',
    ].join('\n');

    const answerMonths = months => {
      loadAirstatCsv.mockImplementation((year, month) => Promise.resolve(months[month - 1]));
    };

    const byMonth = calls => [...calls].sort((a, b) => a[1] - b[1]);

    describe('generate', () => {
      it('asks the API for the CSV of every month of the year, without the internal columns', async () => {
        await settledWithin(new YearlySummaryReport(2023, {}).generate());

        expect(loadAirstatCsv).toHaveBeenCalledTimes(12);
        expect(byMonth(loadAirstatCsv.mock.calls)).toEqual(
          Array.from({length: 12}, (_, i) => [2023, i + 1, {internal: false, delimiter: ','}, 'id-token']));
      });

      // The summary reads the columns of the CSVs at their commas
      it('asks for the comma also when the summary has the semicolon', async () => {
        await settledWithin(new YearlySummaryReport(2023, {delimiter: ';'}).generate());

        expect(loadAirstatCsv.mock.calls.map(call => call[2]))
          .toEqual(Array.from({length: 12}, () => ({internal: false, delimiter: ','})));
      });

      it('summarises the twelve CSVs of the server as before', async () => {
        answerMonths(serverMonths());

        const download: any = await settledWithin(new YearlySummaryReport(2023, {}).generate());

        expect(download.filename).toBe('summary_2023.csv');
        expect(download.mimeType).toBe('text/csv;charset=utf-8;');
        expect(download.content).toBe(`data:text/csv;charset=utf-8,${SUMMARY}`);
      });

      it('summarises with the semicolon of the form as before', async () => {
        answerMonths(serverMonths());

        const download: any = await settledWithin(new YearlySummaryReport(2023, {delimiter: ';'}).generate());

        expect(download.content).toBe(`data:text/csv;charset=utf-8,${SUMMARY.replace(/,/g, ';')}`);
      });

      it('puts every month in its line, whatever order the answers arrive in', async () => {
        const months = serverMonths();
        loadAirstatCsv.mockImplementation((year, month) =>
          new Promise(resolve => setTimeout(() => resolve(months[month - 1]), (12 - month) * 2)));

        const download: any = await settledWithin(new YearlySummaryReport(2023, {}).generate());

        expect(download.content).toBe(`data:text/csv;charset=utf-8,${SUMMARY}`);
      });

      it('rejects when one month rejects', async () => {
        const failure = new Error('Failed to GET reports/airstat?year=2023&month=7&internal=false&delimiter=comma: 422');
        loadAirstatCsv.mockImplementation((year, month) =>
          (month === 7 ? rejectionOf(failure) : Promise.resolve(buildCsv([]))));

        await expect(settledWithin(new YearlySummaryReport(2023, {}).generate())).rejects.toBe(failure);
      });

      it('does not ask the API without an ID token', async () => {
        const failure = new Error('no user');
        getIdToken.mockRejectedValue(failure);

        await expect(settledWithin(new YearlySummaryReport(2023, {}).generate())).rejects.toBe(failure);
        expect(loadAirstatCsv).not.toHaveBeenCalled();
      });
    });

    describe('static header', () => {
      it('starts with Month', () => {
        expect(YearlySummaryReport.header[0]).toBe('Month');
      });

      it('contains runway columns matching config', () => {
        expect(YearlySummaryReport.header).toContain('RWY10');
        expect(YearlySummaryReport.header).toContain('RWY28');
      });

      it('contains private flight summary columns', () => {
        expect(YearlySummaryReport.header).toContain('PrivatePax');
        expect(YearlySummaryReport.header).toContain('PrivateLocal');
        expect(YearlySummaryReport.header).toContain('PrivateAway');
        expect(YearlySummaryReport.header).toContain('PrivateCircuits');
      });

      it('contains Total and TotalCircuits', () => {
        expect(YearlySummaryReport.header).toContain('Total');
        expect(YearlySummaryReport.header).toContain('TotalCircuits');
      });
    });
  });
});
