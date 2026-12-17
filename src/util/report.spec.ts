global.__CONF__ = {
  aerodrome: {
    ICAO: 'LSZT',
    runways: [{name: '10', type: 'A'}, {name: '28', type: 'A'}],
  },
  enabledFlightTypes: {0: 'private', 1: 'instruction'},
  memberManagement: false,
};

// Each report class is replaced by one whose generate() returns the promise
// the test sets; the constructor arguments are recorded.
function mockReportClass() {
  const construct = jest.fn();
  const generate = jest.fn();
  const MockReport = jest.fn().mockImplementation(function (this: any, ...args: any[]) {
    construct(...args);
    this.generate = generate;
  });
  (MockReport as any).__construct = construct;
  (MockReport as any).__generate = generate;
  return {__esModule: true, default: MockReport};
}

jest.mock('./MovementReport', () => mockReportClass());
jest.mock('./LandingsReport', () => mockReportClass());
jest.mock('./YearlySummaryReport', () => mockReportClass());
jest.mock('./InvoicesReport', () => mockReportClass());
jest.mock('./InvoicesExcelReport', () => mockReportClass());

import * as report from './report';

// A rejected promise that code which drops it cannot turn into an unhandled
// rejection, which would end the whole test run; awaiting it still rejects
function rejectionOf(failure: unknown): Promise<never> {
  const rejected = Promise.reject(failure);
  rejected.catch(() => undefined);
  return rejected;
}

const classOf = (name: string) => require(`./${name}`).default as any;

// A report that never settles fails fast instead of waiting for the jest
// timeout
function settledWithin<T>(promise: Promise<T>, ms = 1000): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error('The report promise did not settle')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const CASES: Array<[string, string, () => Promise<unknown>, unknown[]]> = [
  ['airstat', 'MovementReport', () => report.airstat(2024, 11, {internal: true}), [2024, 11, {internal: true}]],
  ['landings', 'LandingsReport', () => report.landings(2024, 11, {}), [2024, 11, {}]],
  ['yearlySummary', 'YearlySummaryReport', () => report.yearlySummary(2024, {}), [2024, {}]],
  ['invoices', 'InvoicesReport', () => report.invoices(2024, 11, {}), [2024, 11, {}]],
  ['invoicesExcel', 'InvoicesExcelReport', () => report.invoicesExcel(2024, 11, {format: 'excel'}),
    [2024, 11, {format: 'excel'}]],
];

describe('util', () => {
  describe('report', () => {
    beforeEach(() => {
      CASES.forEach(([, name]) => {
        classOf(name).__construct.mockClear();
        classOf(name).__generate.mockReset();
      });
    });

    describe.each(CASES)('%s', (_, name, run, args) => {
      it('forwards its arguments to the report and resolves with what generate() resolves', async () => {
        const result = {the: `${name} result`};
        classOf(name).__generate.mockResolvedValue(result);

        await expect(settledWithin(run())).resolves.toBe(result);

        expect(classOf(name).__construct).toHaveBeenCalledTimes(1);
        expect(classOf(name).__construct).toHaveBeenCalledWith(...args);
        expect(classOf(name).__generate).toHaveBeenCalledTimes(1);
        expect(classOf(name).__generate).toHaveBeenCalledWith();
      });

      // The saga ends the loading state and shows a message only when the
      // report rejects
      it('rejects with the rejection of generate()', async () => {
        const failure = new Error(`${name} failed`);
        classOf(name).__generate.mockImplementation(() => rejectionOf(failure));

        await expect(settledWithin(run())).rejects.toBe(failure);
      });
    });
  });
});
