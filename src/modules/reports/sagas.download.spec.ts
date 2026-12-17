import {runSaga, stdChannel} from 'redux-saga';
import * as actions from './actions';
import * as sagas from './sagas';
import rootSaga from './sagas';
import {error} from '../../util/log';
import {airstat, invoices, landings, yearlySummary} from '../../util/report';

jest.mock('../../util/log', () => ({error: jest.fn()}));

jest.mock('../../util/report', () => ({
  airstat: jest.fn(),
  invoices: jest.fn(),
  invoicesExcel: jest.fn(),
  landings: jest.fn(),
  yearlySummary: jest.fn(),
}));

jest.mock('../../util/downloadBlob', () => jest.fn());

const STATE = {
  reports: {
    invoices: {date: {year: 2024, month: 11}, parameters: {}},
    airstat: {date: {year: 2026, month: 3}, parameters: {internal: true}},
    yearlySummary: {date: {year: 2026}, parameters: {}},
  },
};

// What the airstat CSV request rejects with when the API answers 422: the
// month holds movements the report cannot render
async function invalidMovementsError() {
  (global as any).__FIREBASE_PROJECT_ID__ = 'test-project';
  const body = JSON.stringify({
    error: {
      code: 'unprocessable-entity',
      message: 'Some movements of this month cannot be reported. Correct them and try again.',
      details: {
        reason: 'invalid-movement-data',
        problems: [
          {code: 'invalid_date_time', list: 'departures', reference: 'DBAD', value: '2026-03-15T10:00:00Z'},
          {code: 'unknown_flight_type', list: 'arrivals', reference: 'AODD', value: 'bogus'},
        ],
      },
    },
  });
  (global as any).fetch = jest.fn().mockResolvedValue({
    ok: false,
    status: 422,
    headers: {get: (name: string) => (name.toLowerCase() === 'content-type' ? 'application/json' : null)},
    text: () => Promise.resolve(body),
    json: () => Promise.resolve(JSON.parse(body)),
  });
  const {loadAirstatCsv} = jest.requireActual('./remote');
  return loadAirstatCsv(2026, 3, {internal: true, delimiter: ','}, 'id-token').then(
    () => {
      throw new Error('The request did not fail');
    },
    (e: unknown) => e);
}

// Runs the whole saga, its effects included, and collects what it dispatches
async function runGenerate(report: string) {
  const dispatched: any[] = [];
  const task = runSaga(
    {
      dispatch: (action: any) => {
        dispatched.push(action);
      },
      getState: () => STATE,
    },
    sagas.generateReport,
    actions.generateReport(report)
  );
  await task.toPromise();
  return dispatched;
}

// A rejected promise that code which drops it cannot turn into an
// unhandled rejection, which would end the whole test run
function rejectionOf(failure: unknown): Promise<never> {
  const rejected = Promise.reject(failure);
  rejected.catch(() => undefined);
  return rejected;
}

// Lets the sagas run every effect that is ready
const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
};

describe('modules', () => {
  describe('reports', () => {
    describe('sagas (download)', () => {
      beforeEach(() => {
        (error as jest.Mock).mockClear();
        (invoices as jest.Mock).mockReset();
        (landings as jest.Mock).mockReset();
        (airstat as jest.Mock).mockReset();
        (yearlySummary as jest.Mock).mockReset();
      });

      it.each(['airstat', 'yearlySummary'])(
        'tells on the %s form which movements cannot be reported', async report => {
          const failure = await invalidMovementsError();
          ((report === 'airstat' ? airstat : yearlySummary) as jest.Mock).mockImplementation(() => rejectionOf(failure));

          const dispatched = await runGenerate(report);

          expect(dispatched).toEqual([
            actions.setReportGenerationInProgress(report, true),
            actions.setReportGenerationFailure(report, {kind: 'invalidMovements', references: ['DBAD', 'AODD']}),
            actions.setReportGenerationInProgress(report, false),
          ]);
          expect(error).toHaveBeenCalledWith('Failed to generate the report', failure);
        });

      it('downloads the airstat CSV the report resolves with', async () => {
        const download = {start: jest.fn()};
        (airstat as jest.Mock).mockResolvedValue(download);

        const dispatched = await runGenerate('airstat');

        expect(airstat).toHaveBeenCalledWith(2026, 3, {internal: true});
        expect(download.start).toHaveBeenCalledTimes(1);
        expect(dispatched).toEqual([
          actions.setReportGenerationInProgress('airstat', true),
          actions.setReportGenerationInProgress('airstat', false),
        ]);
      });

      // The root saga of the reports, as the store runs it: a failed report
      // must not end it, or no form of the export tab would react any more
      it('keeps generating reports after one has failed', async () => {
        const csv = {start: jest.fn()};
        (landings as jest.Mock)
          .mockImplementationOnce(() => rejectionOf(new Error('Failed to GET reports/landings/arrivals: 500')))
          .mockImplementationOnce(() => Promise.resolve(csv));
        const channel = stdChannel();
        const dispatched: any[] = [];
        const onError = jest.fn();
        const task = runSaga(
          {
            channel,
            dispatch: (action: any) => {
              dispatched.push(action);
              channel.put(action);
            },
            getState: () => ({reports: {landings: {date: {year: 2024, month: 11}, parameters: {}}}}),
            onError,
          },
          rootSaga
        );

        try {
          channel.put(actions.generateReport('landings'));
          await settle();
          channel.put(actions.generateReport('landings'));
          await settle();

          expect(onError).not.toHaveBeenCalled();
          expect(task.isRunning()).toBe(true);
          expect(landings).toHaveBeenCalledTimes(2);
          expect(csv.start).toHaveBeenCalledTimes(1);
          expect(dispatched).toEqual([
            actions.setReportGenerationInProgress('landings', true),
            actions.setReportGenerationFailure('landings', 'failed'),
            actions.setReportGenerationInProgress('landings', false),
            actions.setReportGenerationInProgress('landings', true),
            actions.setReportGenerationInProgress('landings', false),
          ]);
        } finally {
          task.cancel();
        }
      });

      // pdfmake builds the file only when the download starts: its error
      // arrives after the start, as a rejected promise
      it('ends with a message when the PDF cannot be built at the download', async () => {
        const rejection = new Error('font missing');
        const pdf = {
          download: jest.fn(() => {
            const rejected = Promise.reject(rejection);
            // A saga that drops the returned promise must fail this test,
            // not end the whole test run with an unhandled rejection
            rejected.catch(() => undefined);
            return rejected;
          }),
        };
        (invoices as jest.Mock).mockResolvedValue(pdf);

        const dispatched = await runGenerate('invoices');

        expect(dispatched).toEqual([
          actions.setReportGenerationInProgress('invoices', true),
          actions.setReportGenerationInProgress('invoices', false),
          actions.setReportGenerationFailure('invoices', 'failed'),
        ]);
        expect(invoices).toHaveBeenCalledWith(2024, 11, {});
        expect(pdf.download).toHaveBeenCalledTimes(1);
        expect(pdf.download).toHaveBeenCalledWith('invoice_recipients_2024_11.pdf');
        expect(error).toHaveBeenCalledTimes(1);
        expect(error).toHaveBeenCalledWith('Failed to start the report download', rejection);
      });

      it('dispatches no failure when the PDF is downloaded', async () => {
        const pdf = {download: jest.fn(() => Promise.resolve())};
        (invoices as jest.Mock).mockResolvedValue(pdf);

        const dispatched = await runGenerate('invoices');

        expect(dispatched).toEqual([
          actions.setReportGenerationInProgress('invoices', true),
          actions.setReportGenerationInProgress('invoices', false),
        ]);
        expect(pdf.download).toHaveBeenCalledWith('invoice_recipients_2024_11.pdf');
        expect(error).not.toHaveBeenCalled();
      });

      it('ends with a message, without a rethrow, when the report data is refused', async () => {
        const {AppApiError} = jest.requireActual('../../util/appApi');
        const refusal = new AppApiError('Failed to GET reports/invoices/arrivals?year=2024&month=11: 403', 403,
          'admin-required');
        (invoices as jest.Mock).mockRejectedValue(refusal);

        const dispatched = await runGenerate('invoices');

        expect(dispatched).toEqual([
          actions.setReportGenerationInProgress('invoices', true),
          actions.setReportGenerationFailure('invoices', 'forbidden'),
          actions.setReportGenerationInProgress('invoices', false),
        ]);
        expect(error).toHaveBeenCalledWith('Failed to generate the report', refusal);
      });
    });
  });
});
