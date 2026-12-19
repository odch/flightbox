jest.mock('../../util/firebase');
jest.mock('../../util/appApi', () => ({
  ...jest.requireActual('../../util/appApi'),
  appApiRequest: jest.fn(),
}));

import {getIdToken} from '../../util/firebase';
import {appApiRequest, AppApiError} from '../../util/appApi';
import {
  DAY_TIMEOUT_MS,
  LOOKUP_TIMEOUT_MS,
  VERSION_TIMEOUT_MS,
  InvalidDateError,
  isFinal,
  isRefusal,
  loadDay,
  loadDayVersion,
  loadLinkCandidates,
  loadPilotHints,
  loadRow,
} from './remote';

const DATE = '2026-07-14';
const ROW_ID = 'd_adsb_icao_4b0001_T_29733840';
const DAY = {
  sources: {adsb: {count: 2, coverage: {startAt: '2026-07-13T22:00:00.000Z', endAt: '2026-07-14T21:59:59.999Z'}}},
  match: {summary: {detected: 2}, rows: {}},
};
const PREFILL = {movementType: 'departure', date: DATE, time: '10:04', immatriculation: 'HBXYZ'};
const HINTS = [{firstname: 'Erika', lastname: 'Muster', email: 'erika@example.ch', lastDate: '2026-07-10'}];
const CANDIDATES = [{type: 'arrival', key: '-Nc2', time: '10:00', immatriculation: 'HBTST1', landingCount: 3}];

describe('modules', () => {
  describe('movementDetections', () => {
    describe('remote', () => {
      const request = appApiRequest as jest.Mock;

      beforeEach(() => {
        jest.clearAllMocks();
        (getIdToken as jest.Mock).mockResolvedValue('token');
      });

      it('has the timeouts of the polling and the lookups', () => {
        expect(DAY_TIMEOUT_MS).toBe(30000);
        expect(VERSION_TIMEOUT_MS).toBe(10000);
        expect(LOOKUP_TIMEOUT_MS).toBe(15000);
      });

      describe('loadDay', () => {
        it('gets the day with its version through the app API', async () => {
          request.mockResolvedValue({date: DATE, version: 7, day: DAY});

          await expect(loadDay(DATE)).resolves.toEqual({version: 7, day: DAY});
          expect(request).toHaveBeenCalledTimes(1);
          expect(request).toHaveBeenCalledWith('GET', `app/movement-detections/days/${DATE}`, 'token', undefined,
            {timeoutMs: DAY_TIMEOUT_MS});
        });

        it('passes a day without detections on as null', async () => {
          request.mockResolvedValue({date: DATE, version: null, day: null});

          await expect(loadDay(DATE)).resolves.toEqual({version: null, day: null});
        });

        it.each([
          ['another date', {date: '2026-07-13', version: 7, day: DAY}],
          ['no date', {version: 7, day: DAY}],
          ['a string version', {date: DATE, version: '7', day: DAY}],
          ['a fractional version', {date: DATE, version: 1.5, day: DAY}],
          ['an unsafe version', {date: DATE, version: 2 ** 53, day: DAY}],
          ['no version', {date: DATE, day: DAY}],
          ['a day that is an array', {date: DATE, version: 7, day: []}],
          ['a day that is a string', {date: DATE, version: 7, day: 'x'}],
          ['rows that are no object', {date: DATE, version: 7, day: {match: {rows: []}}}],
          ['rows that are a string', {date: DATE, version: 7, day: {match: {rows: 'x'}}}],
          // The server always sends rows with a match ({} for none)
          ['a match without rows', {date: DATE, version: 7, day: {match: {summary: {detected: 2}}}}],
          ['a match that is no object', {date: DATE, version: 7, day: {match: 'x'}}],
        ])('rejects a malformed answer: %s', async (label, answer) => {
          request.mockResolvedValue(answer);

          await expect(loadDay(DATE)).rejects.toThrow('Malformed movement detection day answer');
        });

        it.each([['2026-7-14'], [''], ['../x'], ['2026-07-14/version']])(
          'throws for the date %p without a request', async date => {
            await expect(loadDay(date)).rejects.toThrow('Invalid date');
            await expect(loadDay(date)).rejects.toBeInstanceOf(InvalidDateError);
            expect(request).not.toHaveBeenCalled();
          });

        it('passes the refusal of the API on', async () => {
          const failure = new AppApiError('Failed', 403, 'movement-detection-not-visible');
          request.mockRejectedValue(failure);

          await expect(loadDay(DATE)).rejects.toBe(failure);
        });
      });

      describe('loadDayVersion', () => {
        it('gets the version of the day', async () => {
          request.mockResolvedValue({date: DATE, version: 7});

          await expect(loadDayVersion(DATE)).resolves.toBe(7);
          expect(request).toHaveBeenCalledWith('GET', `app/movement-detections/days/${DATE}/version`, 'token',
            undefined, {timeoutMs: VERSION_TIMEOUT_MS});
        });

        it('answers null for a day without detections', async () => {
          request.mockResolvedValue({date: DATE, version: null});

          await expect(loadDayVersion(DATE)).resolves.toBeNull();
        });

        it.each([
          ['another date', {date: '2026-07-13', version: 7}],
          ['a string version', {date: DATE, version: '7'}],
          ['no version', {date: DATE}],
        ])('rejects a malformed answer: %s', async (label, answer) => {
          request.mockResolvedValue(answer);

          await expect(loadDayVersion(DATE)).rejects.toThrow('Malformed movement detection version answer');
        });

        it('throws for a bad date without a request', async () => {
          await expect(loadDayVersion('x')).rejects.toThrow('Invalid date');
          expect(request).not.toHaveBeenCalled();
        });
      });

      describe('loadRow', () => {
        it('gets the detection ids and the prefill of a row', async () => {
          const row = {detectionIds: {adsb_icao_4b0001_T_29733840: true}, prefill: PREFILL};
          request.mockResolvedValue({row});

          await expect(loadRow(DATE, ROW_ID)).resolves.toEqual(row);
          expect(request).toHaveBeenCalledWith('GET', `app/movement-detections/days/${DATE}/rows/${ROW_ID}`,
            'token', undefined, {timeoutMs: LOOKUP_TIMEOUT_MS});
        });

        it('answers a row without prefill', async () => {
          request.mockResolvedValue({row: {detectionIds: {}}});

          await expect(loadRow(DATE, ROW_ID)).resolves.toEqual({detectionIds: {}});
        });

        it.each([
          ['a bad date', 'x', ROW_ID],
          ['a date with a path', '../x', ROW_ID],
          ['a row id with a slash', DATE, 'a/b'],
          ['a row id with a dot', DATE, 'a.b'],
          ['an empty row id', DATE, ''],
          ['a too long row id', DATE, 'd'.repeat(201)],
        ])('answers null without a request for %s', async (label, date, rowId) => {
          await expect(loadRow(date, rowId)).resolves.toBeNull();
          expect(request).not.toHaveBeenCalled();
        });

        it('answers null when the row does not exist', async () => {
          request.mockRejectedValue(new AppApiError('Failed', 404, 'not-found'));

          await expect(loadRow(DATE, ROW_ID)).resolves.toBeNull();
        });

        it.each([
          ['a refusal', new AppApiError('Failed', 403, 'admin-required')],
          ['a 404 of a missing route', new AppApiError('Failed', 404, null)],
          ['a server error', new AppApiError('Failed', 500, null)],
          ['a network error', new TypeError('Failed to fetch')],
        ])('passes %s on', async (label, failure) => {
          request.mockRejectedValue(failure);

          await expect(loadRow(DATE, ROW_ID)).rejects.toBe(failure);
        });

        it.each([
          ['no row', {}],
          ['a row that is an array', {row: []}],
          ['detection ids that are no object', {row: {detectionIds: ['x']}}],
          ['no detection ids', {row: {prefill: PREFILL}}],
        ])('rejects a malformed answer: %s', async (label, answer) => {
          request.mockResolvedValue(answer);

          await expect(loadRow(DATE, ROW_ID)).rejects.toThrow('Malformed movement detection row answer');
        });
      });

      describe('loadPilotHints', () => {
        it('gets the pilot hints of a registration', async () => {
          request.mockResolvedValue({hints: HINTS});

          await expect(loadPilotHints('HBXYZ')).resolves.toEqual(HINTS);
          expect(request).toHaveBeenCalledWith('GET', 'app/movement-detections/pilot-hints?registration=HBXYZ',
            'token', undefined, {timeoutMs: LOOKUP_TIMEOUT_MS});
        });

        it('encodes the registration', async () => {
          request.mockResolvedValue({hints: []});

          await loadPilotHints('HB XYZ&a=1');
          expect(request.mock.calls[0][1])
            .toBe('app/movement-detections/pilot-hints?registration=HB%20XYZ%26a%3D1');
        });

        it.each([
          ['no hints', {}],
          ['hints that are no array', {hints: {}}],
        ])('rejects a malformed answer: %s', async (label, answer) => {
          request.mockResolvedValue(answer);

          await expect(loadPilotHints('HBXYZ')).rejects.toThrow('Malformed movement detection pilot hints answer');
        });
      });

      describe('loadLinkCandidates', () => {
        it('gets the link candidates of a day', async () => {
          request.mockResolvedValue({date: DATE, candidates: CANDIDATES});

          await expect(loadLinkCandidates(DATE)).resolves.toEqual(CANDIDATES);
          expect(request).toHaveBeenCalledWith('GET', `app/movement-detections/days/${DATE}/link-candidates`,
            'token', undefined, {timeoutMs: DAY_TIMEOUT_MS});
        });

        it.each([
          ['another date', {date: '2026-07-13', candidates: []}],
          ['candidates that are no array', {date: DATE, candidates: {}}],
          ['no candidates', {date: DATE}],
        ])('rejects a malformed answer: %s', async (label, answer) => {
          request.mockResolvedValue(answer);

          await expect(loadLinkCandidates(DATE)).rejects.toThrow('Malformed movement detection link candidates answer');
        });

        it('throws for a bad date without a request', async () => {
          await expect(loadLinkCandidates('2026-07-14T00')).rejects.toThrow('Invalid date');
          expect(request).not.toHaveBeenCalled();
        });
      });

      it('rejects without a request when no ID token can be had', async () => {
        (getIdToken as jest.Mock).mockRejectedValue(new Error('Not signed in'));

        await expect(loadDay(DATE)).rejects.toThrow('Not signed in');
        expect(request).not.toHaveBeenCalled();
      });

      describe('isRefusal', () => {
        it.each([[401], [403], [404]])('is true for %i of the API', status => {
          expect(isRefusal(new AppApiError('Failed', status, null))).toBe(true);
        });

        it.each([
          ['a server error', new AppApiError('Failed', 500, null)],
          ['a conflict', new AppApiError('Failed', 409, null)],
          ['a network error', new TypeError('Failed to fetch')],
          ['an abort', Object.assign(new Error('aborted'), {name: 'AbortError'})],
          ['a malformed answer', new Error('Malformed movement detection day answer')],
          ['nothing', undefined],
        ])('is false for %s', (label, error) => {
          expect(isRefusal(error)).toBe(false);
        });
      });

      // What asking again cannot change: a refusal, a request the server
      // finds invalid (a date outside 2000-2099) or a date the client does
      // not send.
      describe('isFinal', () => {
        it.each([[400], [401], [403], [404]])('is true for %i of the API', status => {
          expect(isFinal(new AppApiError('Failed', status, null))).toBe(true);
        });

        it('is true for a date the client refuses to send', () => {
          expect(isFinal(new InvalidDateError())).toBe(true);
        });

        it.each([
          ['a server error', new AppApiError('Failed', 500, null)],
          ['a conflict', new AppApiError('Failed', 409, null)],
          ['a network error', new TypeError('Failed to fetch')],
          ['an abort', Object.assign(new Error('aborted'), {name: 'AbortError'})],
          ['a malformed answer', new Error('Malformed movement detection day answer')],
          ['an error that only reads like a bad date', new Error('Invalid date')],
          ['nothing', undefined],
        ])('is false for %s', (label, error) => {
          expect(isFinal(error)).toBe(false);
        });
      });
    });
  });
});
