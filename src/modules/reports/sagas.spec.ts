import {call, put, select} from 'redux-saga/effects';
import * as actions from './actions';
import * as sagas from './sagas';
import {error} from '../../util/log';
import {AppApiError} from '../../util/appApi';

jest.mock('../../util/report', () => ({
  airstat: jest.fn(),
  invoices: jest.fn(),
  invoicesExcel: jest.fn(),
  landings: jest.fn(),
  yearlySummary: jest.fn(),
}));

jest.mock('../../util/downloadBlob', () => jest.fn());

jest.mock('../../util/log', () => ({error: jest.fn()}));

// Runs the saga of `report` up to the call of generate(), with the date and
// parameters of the form
function untilGenerate(report: string, parameters: Record<string, unknown> = {}) {
  const generator = sagas.generateReport(actions.generateReport(report));
  generator.next();
  generator.next();
  expect(generator.next({date: {year: 2024, month: 11}, parameters}).value).toMatchObject({type: 'CALL'});
  return generator;
}

describe('modules', () => {
  describe('reports', () => {
    describe('sagas', () => {
      beforeEach(() => {
        (error as jest.Mock).mockClear();
      });

      describe('selectReport', () => {
        it('should select the correct report from state', () => {
          const state = {
            reports: {
              airstat: {date: {year: 2024, month: 11}, parameters: {}}
            }
          };
          expect(sagas.selectReport('airstat')(state)).toEqual(state.reports.airstat);
        });
      });

      describe('generateReport (csv path - airstat)', () => {
        it('should generate and download a csv report', () => {
          const report = 'airstat';
          const action = actions.generateReport(report);
          const generator = sagas.generateReport(action);

          expect(generator.next().value).toEqual(
            put(actions.setReportGenerationInProgress(report, true))
          );

          const selectEffect = generator.next().value;
          const state = {reports: {airstat: {date: {year: 2024, month: 11}, parameters: {}}}};
          expect((selectEffect as any).payload.selector(state)).toEqual(state.reports.airstat);

          const reportState = {
            date: {year: 2024, month: 11},
            parameters: {includeInactive: false}
          };

          const downloadResult = {start: jest.fn()};
          const download = {type: 'csv', result: downloadResult};

          expect(generator.next(reportState).value).toMatchObject({
            type: 'CALL'
          });

          expect(generator.next(download).value).toEqual(
            put(actions.setReportGenerationInProgress(report, false))
          );

          expect(generator.next().value).toMatchObject({
            type: 'CALL'
          });

          expect(generator.next().done).toEqual(true);
        });
      });

      describe('generateReport (pdf path - invoices)', () => {
        it('should generate and download a pdf report', () => {
          const report = 'invoices';
          const action = actions.generateReport(report);
          const generator = sagas.generateReport(action);

          expect(generator.next().value).toEqual(
            put(actions.setReportGenerationInProgress(report, true))
          );

          const selectEffect = generator.next().value;
          const state = {
            reports: {
              invoices: {date: {year: 2024, month: 11}, parameters: {}}
            }
          };
          expect((selectEffect as any).payload.selector(state)).toEqual(state.reports.invoices);

          const reportState = {
            date: {year: 2024, month: 11},
            parameters: {}
          };

          const pdfResult = {download: jest.fn()};
          const download = {
            type: 'pdf',
            filename: 'invoice_recipients_2024_11.pdf',
            result: pdfResult
          };

          expect(generator.next(reportState).value).toMatchObject({
            type: 'CALL'
          });

          expect(generator.next(download).value).toEqual(
            put(actions.setReportGenerationInProgress(report, false))
          );

          // The download runs in a call effect, so the saga waits for it
          expect(generator.next().value).toEqual(
            call(sagas.startPdfDownload, pdfResult, 'invoice_recipients_2024_11.pdf')
          );

          expect(generator.next().done).toEqual(true);
          expect(pdfResult.download).not.toHaveBeenCalled();
        });
      });

      describe('generateReport (xlsx path - invoices)', () => {
        it('should generate and download an xlsx report when format is excel', () => {
          const report = 'invoices';
          const action = actions.generateReport(report);
          const generator = sagas.generateReport(action);

          expect(generator.next().value).toEqual(
            put(actions.setReportGenerationInProgress(report, true))
          );

          // select
          generator.next();

          const reportState = {
            date: {year: 2024, month: 11},
            parameters: {format: 'excel'}
          };

          const blob = {size: 1234};
          const download = {
            type: 'xlsx',
            filename: 'invoice_recipients_2024_11.xlsx',
            result: blob
          };

          expect(generator.next(reportState).value).toMatchObject({
            type: 'CALL'
          });

          expect(generator.next(download).value).toEqual(
            put(actions.setReportGenerationInProgress(report, false))
          );

          const downloadEffect = generator.next().value;
          expect(downloadEffect).toMatchObject({type: 'CALL'});
          expect((downloadEffect as any).payload.args).toEqual([
            'invoice_recipients_2024_11.xlsx',
            blob
          ]);

          expect(generator.next().done).toEqual(true);
        });

        it('drives the inner generator to an xlsx descriptor for format=excel', () => {
          // The two tests above simulate generate()'s return value; this one
          // actually runs generate()'s switch/case to the end, so the filename
          // template and the excel/pdf branch choice are genuinely exercised.
          const {invoices, invoicesExcel} = require('../../util/report');
          const blob = {size: 1};
          const generator = sagas.generateReport(actions.generateReport('invoices'));

          generator.next();
          generator.next();

          const callEffect = generator.next({
            date: {year: 2024, month: 11},
            parameters: {format: 'excel'}
          }).value;

          const inner = (callEffect as any).payload.fn(
            'invoices', 2024, 11, {format: 'excel'}
          );
          const innerCallEffect = inner.next().value;
          expect(innerCallEffect.payload.fn).toBe(invoicesExcel);
          expect(innerCallEffect.payload.args).toEqual([2024, 11, {format: 'excel'}]);

          const {value: result, done} = inner.next(blob);
          expect(done).toBe(true);
          expect(result).toEqual({
            type: 'xlsx',
            filename: 'invoice_recipients_2024_11.xlsx',
            result: blob
          });
          expect(invoices).not.toHaveBeenCalled();
        });

        it('drives the inner generator to a pdf descriptor when no format is set', () => {
          const {invoices, invoicesExcel} = require('../../util/report');
          const pdfResult = {download: jest.fn()};
          const generator = sagas.generateReport(actions.generateReport('invoices'));

          generator.next();
          generator.next();

          const callEffect = generator.next({
            date: {year: 2024, month: 11},
            parameters: {}
          }).value;

          const inner = (callEffect as any).payload.fn('invoices', 2024, 11, {});
          const innerCallEffect = inner.next().value;
          expect(innerCallEffect.payload.fn).toBe(invoices);

          const {value: result, done} = inner.next(pdfResult);
          expect(done).toBe(true);
          expect(result).toEqual({
            type: 'pdf',
            filename: 'invoice_recipients_2024_11.pdf',
            result: pdfResult
          });
          expect(invoicesExcel).not.toHaveBeenCalled();
        });
      });

      describe('generateReport (failure)', () => {
        it('clears the in-progress flag when generation fails', () => {
          const report = 'invoices';
          const generator = sagas.generateReport(actions.generateReport(report));

          expect(generator.next().value).toEqual(
            put(actions.setReportGenerationInProgress(report, true))
          );

          // select
          generator.next();

          // generate call
          generator.next({date: {year: 2024, month: 11}, parameters: {format: 'excel'}});

          const err = new Error('customs down');
          expect(generator.throw(err).value).toEqual(
            put(actions.setReportGenerationFailure(report, 'failed'))
          );

          // A failure must not leave the form disabled forever.
          expect(generator.next().value).toEqual(
            put(actions.setReportGenerationInProgress(report, false))
          );

          // Ends here: a rethrow would stop the root saga and every other one
          expect(generator.next()).toEqual({done: true, value: undefined});
          expect(error).toHaveBeenCalledTimes(1);
          expect(error).toHaveBeenCalledWith('Failed to generate the report', err);
        });

        it.each([
          [403, 'admin-required', 'forbidden'],
          [400, 'validation-failed', 'invalidDate'],
          [401, null, 'failed'],
          [500, null, 'failed'],
        ] as const)('tells an API error %s on the form as %s', (status, reason, failure) => {
          const generator = untilGenerate('landings');
          const err = new AppApiError(`Failed to GET reports/landings/arrivals?year=2024&month=11: ${status}`,
            status, reason);

          expect(generator.throw(err).value).toEqual(put(actions.setReportGenerationFailure('landings', failure)));
          expect(generator.next().value).toEqual(put(actions.setReportGenerationInProgress('landings', false)));
          expect(generator.next().done).toBe(true);
          expect(error).toHaveBeenCalledWith('Failed to generate the report', err);
        });

        it('tells movements of the airstat CSV that cannot be reported on the form', () => {
          const generator = untilGenerate('airstat');
          const err = new AppApiError('Failed to GET reports/airstat?year=2024&month=11&internal=false&delimiter=comma: 422',
            422, 'invalid-movement-data');

          expect(generator.throw(err).value).toEqual(put(actions.setReportGenerationFailure('airstat',
            {kind: 'invalidMovements', references: []})));
          expect(generator.next().value).toEqual(put(actions.setReportGenerationInProgress('airstat', false)));
          expect(generator.next().done).toBe(true);
          expect(error).toHaveBeenCalledWith('Failed to generate the report', err);
        });

        it('tells a refusal of the customs data as forbidden', () => {
          const generator = untilGenerate('invoices');
          const err = new AppApiError('Failed to fetch customs invoices: 403', 403, null);

          expect(generator.throw(err).value).toEqual(put(actions.setReportGenerationFailure('invoices', 'forbidden')));
          expect(generator.next().value).toEqual(put(actions.setReportGenerationInProgress('invoices', false)));
          expect(generator.next().done).toBe(true);
        });

        it('tells a failed csv download on the form', () => {
          const generator = untilGenerate('airstat');
          const downloadResult = {start: jest.fn()};
          generator.next({type: 'csv', result: downloadResult});

          expect(generator.next().value).toMatchObject({type: 'CALL'});
          const err = new Error('blocked');
          expect(generator.throw(err).value).toEqual(put(actions.setReportGenerationFailure('airstat', 'failed')));
          expect(generator.next()).toEqual({done: true, value: undefined});
          expect(error).toHaveBeenCalledWith('Failed to start the report download', err);
        });

        it('tells a failed pdf download on the form', () => {
          const generator = untilGenerate('invoices');
          const pdfResult = {download: jest.fn()};
          generator.next({type: 'pdf', filename: 'invoice_recipients_2024_11.pdf', result: pdfResult});

          expect(generator.next().value).toEqual(
            call(sagas.startPdfDownload, pdfResult, 'invoice_recipients_2024_11.pdf')
          );
          const err = new Error('font missing');
          expect(generator.throw(err).value).toEqual(put(actions.setReportGenerationFailure('invoices', 'failed')));
          expect(generator.next()).toEqual({done: true, value: undefined});
          expect(error).toHaveBeenCalledWith('Failed to start the report download', err);
        });

        it('tells a failed xlsx download on the form', () => {
          const generator = untilGenerate('invoices', {format: 'excel'});
          const blob = {size: 1};
          generator.next({type: 'xlsx', filename: 'invoice_recipients_2024_11.xlsx', result: blob});

          expect(generator.next().value).toMatchObject({type: 'CALL'});
          const err = new Error('quota');
          expect(generator.throw(err).value).toEqual(put(actions.setReportGenerationFailure('invoices', 'failed')));
          expect(generator.next()).toEqual({done: true, value: undefined});
          expect(error).toHaveBeenCalledWith('Failed to start the report download', err);
        });

        it('tells an unsupported download type on the form', () => {
          const generator = untilGenerate('airstat');
          generator.next({type: 'zip', result: {}});

          expect(generator.next().value).toEqual(put(actions.setReportGenerationFailure('airstat', 'failed')));
          expect(generator.next()).toEqual({done: true, value: undefined});
          expect(error).toHaveBeenCalledTimes(1);
          expect((error as jest.Mock).mock.calls[0][0]).toBe('Failed to start the report download');
          expect((error as jest.Mock).mock.calls[0][1]).toEqual(new Error('Unsupported type zip'));
        });

        it('puts no failure when the report is downloaded', () => {
          const generator = untilGenerate('airstat');
          generator.next({type: 'csv', result: {start: jest.fn()}});
          generator.next();

          expect(generator.next()).toEqual({done: true, value: undefined});
          expect(error).not.toHaveBeenCalled();
        });
      });

      describe('startPdfDownload', () => {
        it('starts the download with the file name and resolves when it is done', async () => {
          const pdf = {download: jest.fn(() => Promise.resolve())};

          await expect(sagas.startPdfDownload(pdf, 'invoice_recipients_2024_11.pdf')).resolves.toBeUndefined();

          expect(pdf.download).toHaveBeenCalledTimes(1);
          expect(pdf.download).toHaveBeenCalledWith('invoice_recipients_2024_11.pdf');
        });

        it('waits for the download', async () => {
          let finish: () => void = () => undefined;
          const pdf = {download: jest.fn(() => new Promise<void>(resolve => { finish = resolve; }))};
          let settled = false;

          const started = sagas.startPdfDownload(pdf, 'a.pdf').then(() => { settled = true; });
          await Promise.resolve();
          await Promise.resolve();
          expect(settled).toBe(false);

          finish();
          await started;
          expect(settled).toBe(true);
        });

        it('rejects with the error of the download', async () => {
          const err = new Error('font missing');
          const pdf = {
            download: jest.fn(() => {
              const rejected = Promise.reject(err);
              // A start that drops the promise must fail this test, not the
              // whole test run with an unhandled rejection
              rejected.catch(() => undefined);
              return rejected;
            }),
          };

          await expect(sagas.startPdfDownload(pdf, 'a.pdf')).rejects.toBe(err);
        });

        it('resolves for a download that returns nothing', async () => {
          const pdf = {download: jest.fn()};

          await expect(sagas.startPdfDownload(pdf, 'a.pdf')).resolves.toBeUndefined();
          expect(pdf.download).toHaveBeenCalledWith('a.pdf');
        });
      });

      describe('generateReport (csv path - landings)', () => {
        it('should generate and download a landings csv report', () => {
          const report = 'landings';
          const action = actions.generateReport(report);
          const generator = sagas.generateReport(action);

          expect(generator.next().value).toEqual(
            put(actions.setReportGenerationInProgress(report, true))
          );

          // select
          generator.next();

          const reportState = {
            date: {year: 2024, month: 5},
            parameters: {option: true}
          };

          const downloadResult = {start: jest.fn()};
          const download = {type: 'csv', result: downloadResult};

          // generate call
          expect(generator.next(reportState).value).toMatchObject({type: 'CALL'});

          expect(generator.next(download).value).toEqual(
            put(actions.setReportGenerationInProgress(report, false))
          );

          // startDownload call
          expect(generator.next().value).toMatchObject({type: 'CALL'});

          expect(generator.next().done).toEqual(true);
        });
      });

      describe('generateReport (csv path - yearlySummary)', () => {
        it('should generate and download a yearlySummary csv report', () => {
          const report = 'yearlySummary';
          const action = actions.generateReport(report);
          const generator = sagas.generateReport(action);

          expect(generator.next().value).toEqual(
            put(actions.setReportGenerationInProgress(report, true))
          );

          // select
          generator.next();

          const reportState = {
            date: {year: 2024, month: null},
            parameters: {}
          };

          const downloadResult = {start: jest.fn()};
          const download = {type: 'csv', result: downloadResult};

          // generate call
          expect(generator.next(reportState).value).toMatchObject({type: 'CALL'});

          expect(generator.next(download).value).toEqual(
            put(actions.setReportGenerationInProgress(report, false))
          );

          // startDownload call
          expect(generator.next().value).toMatchObject({type: 'CALL'});

          expect(generator.next().done).toEqual(true);
        });
      });
    });
  });
});
