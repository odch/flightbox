import {AppApiError} from '../../util/appApi';
import {reportFailureOf} from './failures';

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

        it.each([401, 404, 409, 500, 503])('tells an API error %s as a plain failure', status => {
          expect(reportFailureOf(new AppApiError(`Failed: ${status}`, status, null))).toBe('failed');
        });

        it.each([
          ['a TypeError', new TypeError('Failed to fetch')],
          ['an Error', new Error('Unexpected answer for the report: arrivals')],
          ['an error that looks like a refusal', Object.assign(new Error('x'), {status: 403})],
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
