import {AppApiError} from '../../util/appApi';
import {reportFailureOf} from './failures';
import {loadAirstatCsv} from './remote';

// The error of an airstat request the API answers with `status` and the
// error envelope `error`, as the report receives it
async function airstatErrorOf(status: number, error: unknown) {
  (global as any).__FIREBASE_PROJECT_ID__ = 'test-project';
  const body = JSON.stringify({error});
  (global as any).fetch = jest.fn().mockResolvedValue({
    ok: false,
    status,
    headers: {get: (name: string) => (name.toLowerCase() === 'content-type' ? 'application/json' : null)},
    text: () => Promise.resolve(body),
    json: () => Promise.resolve(JSON.parse(body)),
  });
  return loadAirstatCsv(2026, 3, {internal: false, delimiter: ','}, 'id-token').then(
    () => {
      throw new Error('The request did not fail');
    },
    e => e);
}

// Movements of the month the engine cannot render, as the API lists them
const invalidMovements = (problems: unknown) => ({
  code: 'unprocessable-entity',
  message: 'Some movements of this month cannot be reported. Correct them and try again.',
  details: {reason: 'invalid-movement-data', problems},
});

describe('modules', () => {
  describe('reports', () => {
    describe('failures', () => {
      describe('reportFailureOf', () => {
        it('tells an admin-only refusal of the API', () => {
          const refusal = new AppApiError('Failed to GET reports/landings/arrivals?year=2026&month=9: 403', 403,
            'admin-required');

          expect(reportFailureOf(refusal)).toBe('forbidden');
        });

        it('tells a refusal of the customs data the same way', () => {
          expect(reportFailureOf(new AppApiError('Failed to fetch customs invoices: 403', 403, null))).toBe('forbidden');
        });

        it('tells a refused month', () => {
          const refusal = new AppApiError('Failed to GET reports/landings/arrivals?year=1999&month=9: 400', 400,
            'validation-failed');

          expect(reportFailureOf(refusal)).toBe('invalidDate');
        });

        it('tells the movements of the month the report cannot render by their reference numbers', async () => {
          const error = await airstatErrorOf(422, invalidMovements([
            {code: 'invalid_date_time', list: 'departures', reference: 'DBAD', value: '2026-03-15T10:00:00Z'},
            {code: 'unknown_flight_type', list: 'arrivals', reference: 'AODD', value: 'bogus'},
          ]));

          expect(reportFailureOf(error)).toEqual({kind: 'invalidMovements', references: ['DBAD', 'AODD']});
        });

        it('names every movement once, and only by a reference number that is a text', async () => {
          const error = await airstatErrorOf(422, invalidMovements([
            {code: 'unknown_flight_type', list: 'arrivals', reference: 'NA1', value: 'bogus'},
            {code: 'invalid_date_time', list: 'arrivals', reference: 'NA1', value: 'x'},
            {code: 'unknown_flight_type', list: 'arrivals', reference: 7, value: 'bogus'},
            {code: 'unknown_flight_type', list: 'arrivals', value: 'bogus'},
            null,
            'NA9',
            {code: 'unknown_flight_type', list: 'departures', reference: 'ND2', value: 'bogus'},
          ]));

          expect(reportFailureOf(error)).toEqual({kind: 'invalidMovements', references: ['NA1', 'ND2']});
        });

        it.each([
          ['without a problem list', {code: 'unprocessable-entity', message: 'x', details: {reason: 'invalid-movement-data'}}],
          ['with a problem list that is no list', invalidMovements({reference: 'NA1'})],
          ['without details', {code: 'unprocessable-entity', message: 'x'}],
        ])('tells movements that cannot be reported %s, without reference numbers', async (_, envelope) => {
          const error = await airstatErrorOf(422, envelope);

          expect(reportFailureOf(error)).toEqual({kind: 'invalidMovements', references: []});
        });

        it('tells a status 422 of the API without an answer as movements that cannot be reported', () => {
          expect(reportFailureOf(new AppApiError('Failed: 422', 422, null)))
            .toEqual({kind: 'invalidMovements', references: []});
        });

        it('tells a refusal of the airstat CSV as of the other reports', async () => {
          const forbidden = await airstatErrorOf(403,
            {code: 'permission-denied', message: 'Admins only', details: {reason: 'admin-required'}});
          const invalidDate = await airstatErrorOf(400, {code: 'invalid-argument', message: 'Invalid query',
            details: {reason: 'validation-failed', validationErrors: [{field: 'year', reason: 'not-allowed'}]}});
          const failed = await airstatErrorOf(500, {code: 'internal', message: 'Internal error'});

          expect([forbidden, invalidDate, failed].map(reportFailureOf)).toEqual(['forbidden', 'invalidDate', 'failed']);
        });

        it.each([401, 404, 409, 500, 503])('tells an API error %s as a plain failure', status => {
          expect(reportFailureOf(new AppApiError(`Failed: ${status}`, status, null))).toBe('failed');
        });

        it.each([
          ['a TypeError', new TypeError('Failed to fetch')],
          ['an Error', new Error('Unexpected answer for the report: arrivals')],
          ['an error that looks like a refusal', Object.assign(new Error('x'), {status: 403})],
          ['an error that looks like movements that cannot be reported',
            Object.assign(new Error('x'), {status: 422, references: ['NA1']})],
          ['a plain object with a status', {status: 403}],
          ['a string', 'forbidden'],
          ['undefined', undefined],
          ['null', null],
        ])('tells %s as a plain failure', (_, error) => {
          expect(reportFailureOf(error)).toBe('failed');
        });
      });
    });
  });
});
