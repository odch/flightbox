jest.mock('../../util/firebase');

import {getIdToken} from '../../util/firebase';
import {
  MovementApiError,
  movementsApiUrl,
  saveMovementViaApi,
  SAVE_TIMEOUT_MS,
} from './remoteApi';

const API = 'https://europe-west1-flightbox-test.cloudfunctions.net/api/app/movements';

const jsonResponse = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: () => Promise.resolve(body),
});

const htmlResponse = (status: number) => ({
  ok: status >= 200 && status < 300,
  status,
  json: () => Promise.reject(new SyntaxError('Unexpected token <')),
});

const envelope = (code: string, message: string, details?: unknown) => ({
  error: details === undefined ? {code, message} : {code, message, details},
});

describe('modules', () => {
  describe('movements/remoteApi', () => {
    const originalFetch = global.fetch;
    let fetchMock: jest.Mock;

    const rejection = (promise: Promise<unknown>) => promise.then(
      () => { throw new Error('expected a rejection'); },
      error => error
    );

    beforeEach(() => {
      jest.clearAllMocks();
      (global as any).__FIREBASE_PROJECT_ID__ = 'flightbox-test';
      (getIdToken as jest.Mock).mockResolvedValue('id-token');
      fetchMock = jest.fn();
      global.fetch = fetchMock;
    });

    afterEach(() => {
      delete (global as any).__FIREBASE_PROJECT_ID__;
      global.fetch = originalFetch;
    });

    // The payment method is recorded by the server before it answers the
    // payment request, so nothing waits for movement writes any more.
    it('no longer tracks pending movement writes', () => {
      const api = require('./remoteApi');
      expect(api.hasPendingMovementWrites).toBeUndefined();
      expect(api.movementWritesSettled).toBeUndefined();
    });

    describe('movementsApiUrl', () => {
      it('addresses the api function of the Firebase project', () => {
        expect(movementsApiUrl('departures')).toBe(`${API}/departures`);
        expect(movementsApiUrl('arrivals', 'abc')).toBe(`${API}/arrivals/abc`);
      });

      it('encodes the key', () => {
        expect(movementsApiUrl('arrivals', 'a/b?c')).toBe(`${API}/arrivals/a%2Fb%3Fc`);
      });
    });

    describe('saveMovementViaApi', () => {
      it('sends the movement unchanged as JSON', async () => {
        fetchMock.mockResolvedValue(jsonResponse(201, {key: 'new-key'}));
        const movement = {
          immatriculation: 'HBKOF',
          negativeTimestamp: -1475992800000,
          createdBy: 'pilot@example.com',
          createdBy_orderKey: 'pilot@example.com_8524007199999',
          privacyPolicyAcceptedAt: '2016-10-09T06:00:00.000Z',
        };

        await saveMovementViaApi('/departures', undefined, movement);

        const [, init] = fetchMock.mock.calls[0];
        expect(JSON.parse(init.body)).toEqual(movement);
      });

      it('accepts a path without leading slash', async () => {
        fetchMock.mockResolvedValue(jsonResponse(201, {key: 'new-key'}));
        await saveMovementViaApi('arrivals', null, {});
        expect(fetchMock.mock.calls[0][0]).toBe(`${API}/arrivals`);
      });

      it('rejects an unknown path without sending anything', async () => {
        await expect(saveMovementViaApi('/users', null, {})).rejects.toThrow('Unknown movement path: /users');
        expect(getIdToken).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
      });

      it.each([
        [401, 'unauthenticated', 'Unauthenticated'],
        [403, 'permission-denied', 'Not allowed to write this movement'],
        [404, 'not-found', 'Movement not found'],
        [409, 'failed-precondition', 'Movement is locked'],
        [500, 'internal', 'Internal error'],
      ])('maps HTTP %s with code %s from the envelope', async (status, code, message) => {
        fetchMock.mockResolvedValue(jsonResponse(status, envelope(code, message, {reason: 'some-reason'})));

        const error = await rejection(saveMovementViaApi('/arrivals', 'key', {}));

        expect(error).toBeInstanceOf(MovementApiError);
        expect(error).toBeInstanceOf(Error);
        expect(error).toMatchObject({message, status, code, reason: 'some-reason', validationErrors: []});
      });

      it('keeps an envelope without details', async () => {
        fetchMock.mockResolvedValue(jsonResponse(500, envelope('internal', 'Internal error')));

        const error = await rejection(saveMovementViaApi('/arrivals', 'key', {}));

        expect(error).toMatchObject({message: 'Internal error', code: 'internal', reason: null, validationErrors: []});
      });

      it('names at most five fields of the validation errors in the message', async () => {
        const fields = ['runway', 'runway', 'a', 'b', 'c', 'd', 'e'];
        fetchMock.mockResolvedValue(jsonResponse(400, envelope('invalid-argument', 'Validation failed', {
          reason: 'validation-failed',
          validationErrors: fields.map(field => ({field, reason: 'required'})),
        })));

        const error = await rejection(saveMovementViaApi('/departures', null, {}));

        expect(error.message).toBe('Validation failed: runway, a, b, c, d, ...');
        expect(error.validationErrors).toHaveLength(7);
      });

      it('ignores malformed validation error entries', async () => {
        fetchMock.mockResolvedValue(jsonResponse(400, envelope('invalid-argument', 'Validation failed', {
          validationErrors: [null, 'runway', {field: 'dateTime', reason: 'invalid-format'}],
        })));

        const error = await rejection(saveMovementViaApi('/departures', null, {}));

        expect(error.validationErrors).toEqual([{field: 'dateTime', reason: 'invalid-format'}]);
        expect(error.message).toBe('Validation failed: dateTime');
      });

      it('reports a response without envelope by its status', async () => {
        fetchMock.mockResolvedValue(htmlResponse(502));

        const error = await rejection(saveMovementViaApi('/departures', null, {}));

        expect(error).toMatchObject({
          message: 'Request failed (HTTP 502)',
          status: 502,
          code: 'unknown',
          reason: null,
          validationErrors: [],
        });
      });

      it('reports a JSON error body that is not the envelope by its status', async () => {
        fetchMock.mockResolvedValue(jsonResponse(404, {error: 'Not found'}));

        const error = await rejection(saveMovementViaApi('/departures', null, {}));

        expect(error).toMatchObject({message: 'Request failed (HTTP 404)', status: 404, code: 'unknown'});
      });

      it('rejects a network failure without quoting it', async () => {
        fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

        const error = await rejection(saveMovementViaApi('/departures', null, {}));

        expect(error).toMatchObject({
          message: 'Network error: it is unknown whether the movement was saved, check the list before saving again',
          status: 0,
          code: 'unavailable',
          reason: 'network-error',
        });
      });

      it('reports a token refresh that fails offline as a network error without sending', async () => {
        (getIdToken as jest.Mock).mockRejectedValue(
          Object.assign(new Error('Firebase: Error (auth/network-request-failed).'), {
            code: 'auth/network-request-failed',
          })
        );

        const error = await rejection(saveMovementViaApi('/arrivals', 'key', {paymentMethod: {method: 'invoice'}}));

        expect(error).toMatchObject({
          message: 'Network error: the movement could not be sent',
          status: 0,
          code: 'unavailable',
          reason: 'network-error',
        });
        expect(fetchMock).not.toHaveBeenCalled();
      });

      it('reports any other token error as a failed sign-in check without quoting it', async () => {
        (getIdToken as jest.Mock).mockRejectedValue(
          Object.assign(new Error('Firebase: Error (auth/user-token-expired).'), {code: 'auth/user-token-expired'})
        );

        const error = await rejection(saveMovementViaApi('/departures', null, {}));

        expect(error).toMatchObject({
          message: 'Could not verify the sign-in',
          status: 0,
          code: 'unauthenticated',
          reason: 'id-token-failed',
        });
        expect(fetchMock).not.toHaveBeenCalled();
      });

      it('rejects without sending when there is no ID token', async () => {
        (getIdToken as jest.Mock).mockImplementation(() => {
          throw new TypeError("Cannot read properties of null (reading 'getIdToken')");
        });

        const error = await rejection(saveMovementViaApi('/departures', null, {}));

        expect(error).toMatchObject({status: 0, code: 'unauthenticated', reason: 'no-id-token'});
        expect(fetchMock).not.toHaveBeenCalled();
      });

      it.each([
        ['no key', {}],
        ['an empty key', {key: ''}],
        ['a non-string key', {key: 42}],
        ['no JSON object', null],
      ])('rejects a success response with %s', async (_, body) => {
        fetchMock.mockResolvedValue(jsonResponse(200, body));

        const error = await rejection(saveMovementViaApi('/arrivals', 'key', {}));

        expect(error).toMatchObject({status: 200, code: 'internal', reason: 'invalid-response'});
      });
    });

    describe('when nothing or no answer arrives', () => {
      // A fetch that never answers on its own and fails like the browser's
      // fetch when its signal aborts.
      const hangingFetch = (): jest.Mock => jest.fn((url: string, init: RequestInit) => new Promise((resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')));
      }));

      // The settled state of a promise, without waiting for it.
      const track = (promise: Promise<unknown>) => {
        const state: {settled: boolean, error?: any} = {settled: false};
        promise.then(
          () => { state.settled = true; },
          error => { state.settled = true; state.error = error; }
        );
        return state;
      };

      afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
      });

      it('gives up after 70 seconds, longer than the function may run', () => {
        expect(SAVE_TIMEOUT_MS).toBe(70000);
      });

      it('does not send anything while the browser is offline', async () => {
        jest.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);

        const error = await rejection(saveMovementViaApi('/departures', null, {immatriculation: 'HBKOF'}));

        expect(error).toBeInstanceOf(MovementApiError);
        expect(error).toMatchObject({
          message: 'Offline: the movement was not sent',
          status: 0,
          code: 'unavailable',
          reason: 'offline',
          sent: false,
        });
        expect(fetchMock).not.toHaveBeenCalled();
        expect(getIdToken).not.toHaveBeenCalled();
      });

      it('gives up after the timeout with an unknown outcome', async () => {
        jest.useFakeTimers();
        global.fetch = fetchMock = hangingFetch();
        const state = track(saveMovementViaApi('/departures', null, {immatriculation: 'HBKOF'}));

        await jest.advanceTimersByTimeAsync(SAVE_TIMEOUT_MS - 1);
        expect(state.settled).toBe(false);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);

        await jest.advanceTimersByTimeAsync(1);

        expect(state.settled).toBe(true);
        expect(state.error).toBeInstanceOf(MovementApiError);
        expect(state.error).toMatchObject({status: 0, code: 'unavailable', reason: 'timeout', sent: true});
        expect(state.error.message).toBe(
          'Timeout: no answer within 70 s');
      });

      // The headers of a 201 arrived, so the movement was saved, but the
      // deadline passed while the body was read: only the answer was lost.
      it('gives up with an unknown outcome when the answer\'s body does not arrive in time', async () => {
        jest.useFakeTimers();
        const answerWithHangingBody: jest.Mock = jest.fn((url: string, init: RequestInit) => Promise.resolve({
          ok: true,
          status: 201,
          json: () => new Promise((resolve, reject) => {
            init.signal?.addEventListener('abort', () =>
              reject(new DOMException('The operation was aborted.', 'AbortError')));
          }),
        }));
        global.fetch = fetchMock = answerWithHangingBody;
        const state = track(saveMovementViaApi('/departures', null, {immatriculation: 'HBKOF'}));

        await jest.advanceTimersByTimeAsync(SAVE_TIMEOUT_MS - 1);
        expect(state.settled).toBe(false);
        expect(fetchMock).toHaveBeenCalledTimes(1);

        await jest.advanceTimersByTimeAsync(1);

        expect(state.settled).toBe(true);
        expect(state.error).toBeInstanceOf(MovementApiError);
        expect(state.error).toMatchObject({status: 0, code: 'unavailable', reason: 'timeout', sent: true});
        expect(state.error.message).toBe(
          'Timeout: no answer within 70 s');
        expect(jest.getTimerCount()).toBe(0);
      });

      it('counts a sign-in token that does not arrive against the same deadline, and sends nothing', async () => {
        jest.useFakeTimers();
        (getIdToken as jest.Mock).mockReturnValue(new Promise(() => undefined));
        const state = track(saveMovementViaApi('/arrivals', 'key', {remarks: 'x'}));

        await jest.advanceTimersByTimeAsync(SAVE_TIMEOUT_MS - 1);
        expect(state.settled).toBe(false);
        await jest.advanceTimersByTimeAsync(1);

        expect(state.settled).toBe(true);
        expect(state.error).toBeInstanceOf(MovementApiError);
        expect(state.error).toMatchObject({
          message: 'Timeout: the movement could not be sent',
          status: 0,
          code: 'unavailable',
          reason: 'timeout',
          sent: false,
        });
        expect(fetchMock).not.toHaveBeenCalled();
      });

      it('starts the deadline before the sign-in token', async () => {
        jest.useFakeTimers();
        (getIdToken as jest.Mock).mockImplementation(() =>
          new Promise(resolve => setTimeout(() => resolve('late-token'), SAVE_TIMEOUT_MS - 1000)));
        global.fetch = fetchMock = hangingFetch();
        const state = track(saveMovementViaApi('/departures', null, {}));

        await jest.advanceTimersByTimeAsync(SAVE_TIMEOUT_MS - 1000);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(state.settled).toBe(false);
        await jest.advanceTimersByTimeAsync(999);
        expect(state.settled).toBe(false);
        await jest.advanceTimersByTimeAsync(1);

        expect(state.settled).toBe(true);
        expect(state.error).toMatchObject({status: 0, reason: 'timeout', sent: true});
      });

      it('clears the timeout once the answer arrived', async () => {
        jest.useFakeTimers();
        fetchMock.mockResolvedValue(jsonResponse(201, {key: 'new-key'}));

        await expect(saveMovementViaApi('/departures', null, {})).resolves.toBe('new-key');

        expect(jest.getTimerCount()).toBe(0);
      });

      it('clears the timeout also after a failed answer', async () => {
        jest.useFakeTimers();
        fetchMock.mockResolvedValue(jsonResponse(409, envelope('failed-precondition', 'Movement is locked', {reason: 'movement-locked'})));

        await rejection(saveMovementViaApi('/departures', 'key', {}));

        expect(jest.getTimerCount()).toBe(0);
      });
    });

    describe('whether anything was sent', () => {
      it('marks failures of the sign-in token as not sent', async () => {
        const failures = [
          Object.assign(new Error('offline'), {code: 'auth/network-request-failed'}),
          Object.assign(new Error('expired'), {code: 'auth/user-token-expired'}),
          new TypeError('no current user'),
        ];
        const errors: any[] = [];
        for (const failure of failures) {
          (getIdToken as jest.Mock).mockRejectedValueOnce(failure);
          errors.push(await rejection(saveMovementViaApi('/departures', null, {})));
        }

        expect(errors.map(error => [error.reason, error.sent])).toEqual([
          ['network-error', false],
          ['id-token-failed', false],
          ['no-id-token', false],
        ]);
        expect(fetchMock).not.toHaveBeenCalled();
      });

      it('marks network failures and HTTP errors as sent', async () => {
        fetchMock
          .mockRejectedValueOnce(new TypeError('Failed to fetch'))
          .mockResolvedValueOnce(jsonResponse(400, envelope('invalid-argument', 'Validation failed', {
            reason: 'validation-failed', validationErrors: [{field: 'runway', reason: 'required'}],
          })))
          .mockResolvedValueOnce(htmlResponse(500))
          .mockResolvedValueOnce(jsonResponse(200, {}));

        const errors: any[] = [];
        for (let i = 0; i < 4; i += 1) {
          errors.push(await rejection(saveMovementViaApi('/departures', i === 3 ? 'key' : null, {})));
        }

        expect(errors.map(error => [error.status, error.reason, error.sent])).toEqual([
          [0, 'network-error', true],
          [400, 'validation-failed', true],
          [500, null, true],
          [200, 'invalid-response', true],
        ]);
      });

      it('takes sent as true unless told otherwise', () => {
        expect(new MovementApiError('x', {status: 500, code: 'internal'}).sent).toBe(true);
        expect(new MovementApiError('x', {status: 0, code: 'unavailable', sent: false}).sent).toBe(false);
      });
    });
  });
});
