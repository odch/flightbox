jest.mock('../../util/firebase');
// The app API client: requests mocked, the real error class.
jest.mock('../../util/appApi', () => ({
  ...jest.requireActual('../../util/appApi'),
  appApiRequest: jest.fn(),
}));
jest.mock('firebase/database', () => ({
  get: jest.fn(),
  child: jest.fn(),
  query: jest.fn(),
  orderByChild: jest.fn(),
  startAt: jest.fn(),
  limitToFirst: jest.fn(),
  endAt: jest.fn(),
  onValue: jest.fn(),
  remove: jest.fn(),
  update: jest.fn(),
  push: jest.fn(),
}));

import firebase, {getIdToken} from '../../util/firebase';
import {get, child, query, orderByChild, startAt, limitToFirst, endAt, onValue, remove, update, push} from 'firebase/database';
import {appApiRequest, AppApiError} from '../../util/appApi';
import {
  loadLimited, loadMovementByKey, deleteMovementByKey, isMovementNotFound, saveMovement, movementWritesViaApi,
  loadMovementList, loadMovementsVersion
} from './remote';
import * as remote from './remote';

describe('modules', () => {
  describe('movements/remote', () => {
    let mockRef;
    let queryRef;
    let childRef;
    let mockSnapshot;

    beforeEach(() => {
      jest.clearAllMocks();

      mockRef = {};
      queryRef = {};
      childRef = {};
      mockSnapshot = {val: () => ({})};

      (firebase as jest.Mock).mockReturnValue(mockRef);
      (query as jest.Mock).mockReturnValue(queryRef);
      (child as jest.Mock).mockReturnValue(childRef);
      (get as jest.Mock).mockResolvedValue(mockSnapshot);
      (remove as jest.Mock).mockResolvedValue(undefined);
      (update as jest.Mock).mockResolvedValue(undefined);
      (push as jest.Mock).mockResolvedValue({key: 'new-key'});
      (onValue as jest.Mock).mockReturnValue(jest.fn());
    });

    describe('loadLimited', () => {
      it('resolves with snapshot and ref', async () => {
        const result = await loadLimited('/departures', null, 10, undefined);
        expect(result).toHaveProperty('snapshot', mockSnapshot);
        expect(result).toHaveProperty('ref');
        expect(limitToFirst).toHaveBeenCalledWith(10);
      });

      it('uses endAt when no limit provided', async () => {
        await loadLimited('/departures', null, null, 'endVal');
        expect(endAt).toHaveBeenCalled();
      });

      it('orders by negativeTimestamp from the start, for the movement detections', async () => {
        await loadLimited('/departures', -100, null, -50);
        expect(orderByChild).toHaveBeenCalledWith('negativeTimestamp');
        expect(orderByChild).not.toHaveBeenCalledWith('createdBy_orderKey');
        expect(startAt).toHaveBeenCalledWith(-100);
        expect(endAt).toHaveBeenCalledWith(-50);
      });

      // The owner-bounded query of the old list and frequent aerodromes is
      // gone: both go through the app API.
      it('takes no owner to bound the query by', () => {
        expect(loadLimited.length).toBe(4);
      });
    });

    describe('the old database accesses', () => {
      it('are gone: no movement is loaded by key or removed from the database', () => {
        expect((remote as any).loadByKey).toBeUndefined();
        expect((remote as any).removeMovement).toBeUndefined();
      });
    });

    describe('loadMovementByKey', () => {
      const request = appApiRequest as jest.Mock;
      const API_MOVEMENT = {
        type: 'departure',
        key: 'k1',
        dateTime: '2026-06-16T10:00:00.000Z',
        immatriculation: 'HBKOF',
        firstname: 'Hans',
        createdBy: 'pilot@example.com',
        anonymized: true,
        homeBase: true,
        landingFeePayable: false,
        associatedMovement: {type: 'arrival', key: 'a1'},
      };

      beforeEach(() => {
        (getIdToken as jest.Mock).mockResolvedValue('token');
        request.mockResolvedValue({movement: API_MOVEMENT});
      });

      it('gets the departure through the app API and keeps what the database stores', async () => {
        const movement = await loadMovementByKey('departure', 'k1');

        expect(request).toHaveBeenCalledTimes(1);
        expect(request).toHaveBeenCalledWith('GET', 'app/movements/departures/k1', 'token');
        expect(movement).toEqual({
          dateTime: '2026-06-16T10:00:00.000Z',
          immatriculation: 'HBKOF',
          firstname: 'Hans',
          createdBy: 'pilot@example.com',
          anonymized: true,
        });
        expect(get).not.toHaveBeenCalled();
        expect(child).not.toHaveBeenCalled();
      });

      it('gets an arrival on the arrivals path', async () => {
        request.mockResolvedValue({movement: {type: 'arrival', key: 'a-1_B', dateTime: '2026-06-16T10:00:00.000Z'}});

        expect(await loadMovementByKey('arrival', 'a-1_B')).toEqual({dateTime: '2026-06-16T10:00:00.000Z'});
        expect(request).toHaveBeenCalledWith('GET', 'app/movements/arrivals/a-1_B', 'token');
      });

      // Only push-key characters pass the key check, and none of them needs
      // encoding, so a valid key reaches the path as it is. Keys that would
      // need encoding never get a request (the invalid key cases below).
      it('uses the validated key verbatim in the path', async () => {
        await loadMovementByKey('departure', '-a_b');

        expect(request).toHaveBeenCalledWith('GET', 'app/movements/departures/-a_b', 'token');
      });

      it('resolves null for the API\'s own 404 not-found (none, or not the user\'s)', async () => {
        request.mockRejectedValue(new AppApiError('Failed to GET', 404, 'not-found'));

        await expect(loadMovementByKey('departure', 'k1')).resolves.toBeNull();
      });

      it.each([
        ['a 404 without the envelope (functions without the route)', new AppApiError('Failed to GET', 404, null)],
        ['a 404 for an unknown type', new AppApiError('Failed to GET', 404, 'unknown-movement-type')],
        ['a 403', new AppApiError('Failed to GET', 403, 'insufficient-scope')],
        ['a 500', new AppApiError('Failed to GET', 500, null)],
        ['a network error', new TypeError('Failed to fetch')],
      ])('rejects with %s', async (label, failure) => {
        request.mockRejectedValue(failure);

        await expect(loadMovementByKey('departure', 'k1')).rejects.toBe(failure);
      });

      it('rejects when no ID token can be had, without a request', async () => {
        (getIdToken as jest.Mock).mockRejectedValue(new Error('Not signed in'));

        await expect(loadMovementByKey('departure', 'k1')).rejects.toThrow('Not signed in');
        expect(request).not.toHaveBeenCalled();
      });

      it.each([
        ['no movement', {}],
        ['a null movement', {movement: null}],
        ['an array', {movement: [{dateTime: '2026-06-16T10:00:00.000Z'}]}],
        ['a string', {movement: 'movement'}],
      ])('rejects a malformed answer: %s', async (label, answer) => {
        request.mockResolvedValue(answer);

        await expect(loadMovementByKey('departure', 'k1')).rejects.toThrow();
      });

      it('rejects the minimised view of an older API (with own)', async () => {
        request.mockResolvedValue({movement: {type: 'departure', key: 'k1', own: false, dateTime: '2026-06-16T10:00:00.000Z'}});

        await expect(loadMovementByKey('departure', 'k1')).rejects.toThrow();
      });

      it.each(['a/b', '', 'a.b', 'k'.repeat(129)])('resolves null for the invalid key %p without a request', async key => {
        await expect(loadMovementByKey('departure', key)).resolves.toBeNull();
        expect(request).not.toHaveBeenCalled();
      });

      it('requests a key of 128 characters (the longest one)', async () => {
        const longest = `-${'A'.repeat(126)}_`;

        await loadMovementByKey('arrival', longest);

        expect(request).toHaveBeenCalledWith('GET', `app/movements/arrivals/${longest}`, 'token');
      });

      it('throws for an unknown movement type', async () => {
        await expect(loadMovementByKey('landing', 'k1')).rejects.toThrow();
        expect(request).not.toHaveBeenCalled();
      });
    });

    describe('isMovementNotFound', () => {
      it('is true only for the API\'s 404 with reason not-found', () => {
        expect(isMovementNotFound(new AppApiError('x', 404, 'not-found'))).toBe(true);
        expect(isMovementNotFound(new AppApiError('x', 404, null))).toBe(false);
        expect(isMovementNotFound(new AppApiError('x', 404, 'unknown-movement-type'))).toBe(false);
        expect(isMovementNotFound(new AppApiError('x', 409, 'not-found'))).toBe(false);
        expect(isMovementNotFound(Object.assign(new Error('x'), {status: 404, reason: 'not-found'}))).toBe(false);
        expect(isMovementNotFound(null)).toBe(false);
        expect(isMovementNotFound(undefined)).toBe(false);
      });
    });

    describe('deleteMovementByKey', () => {
      const request = appApiRequest as jest.Mock;

      beforeEach(() => {
        (getIdToken as jest.Mock).mockResolvedValue('token');
        request.mockResolvedValue({});
      });

      it('deletes through the app API', async () => {
        await expect(deleteMovementByKey('arrival', 'k1')).resolves.toBeUndefined();

        expect(request).toHaveBeenCalledTimes(1);
        expect(request).toHaveBeenCalledWith('DELETE', 'app/movements/arrivals/k1', 'token');
        expect(remove).not.toHaveBeenCalled();
      });

      it('deletes a departure on the departures path', async () => {
        await deleteMovementByKey('departure', '-Nabc_1');

        expect(request).toHaveBeenCalledWith('DELETE', 'app/movements/departures/-Nabc_1', 'token');
      });

      it.each([
        ['locked', new AppApiError('Failed to DELETE', 409, 'movement-locked')],
        ['not found', new AppApiError('Failed to DELETE', 404, 'not-found')],
        ['a 404 without the envelope', new AppApiError('Failed to DELETE', 404, null)],
        ['refused to a shared session', new AppApiError('Failed to DELETE', 403, 'shared-session')],
        ['a network error', new TypeError('Failed to fetch')],
      ])('rejects with the error as thrown: %s', async (label, failure) => {
        request.mockRejectedValue(failure);

        await expect(deleteMovementByKey('departure', 'k1')).rejects.toBe(failure);
      });

      it.each(['a/b', '', 'a.b', 'k'.repeat(129), '..', 'a?b=1'])('rejects the invalid key %p without a request', async key => {
        await expect(deleteMovementByKey('departure', key)).rejects.toThrow();
        expect(request).not.toHaveBeenCalled();
      });

      it('deletes a key of 128 characters (the longest one)', async () => {
        const longest = `-${'A'.repeat(126)}_`;

        await deleteMovementByKey('departure', longest);

        expect(request).toHaveBeenCalledWith('DELETE', `app/movements/departures/${longest}`, 'token');
      });

      it('throws for an unknown movement type', async () => {
        await expect(deleteMovementByKey('landing', 'k1')).rejects.toThrow();
        expect(request).not.toHaveBeenCalled();
      });
    });

    describe('saveMovement', () => {
      it('updates existing movement when key is provided', async () => {
        const result = await saveMovement('/departures', 'existing-key', {immatriculation: 'HBKOF'});
        expect(child).toHaveBeenCalledWith(mockRef, 'existing-key');
        expect(update).toHaveBeenCalled();
        expect(result).toBe('existing-key');
      });

      it('pushes new movement when no key provided', async () => {
        const result = await saveMovement('/departures', null, {immatriculation: 'HBKOF'});
        expect(push).toHaveBeenCalled();
        expect(result).toBe('new-key');
      });

      it('rejects when firebase operation fails', async () => {
        (update as jest.Mock).mockRejectedValue(new Error('Save failed'));
        await expect(saveMovement('/departures', 'key', {})).rejects.toThrow('Save failed');
      });

      describe('with movementWritesViaApi', () => {
        const API = 'https://europe-west1-flightbox-test.cloudfunctions.net/api/app/movements';
        const originalFetch = global.fetch;
        let fetchMock: jest.Mock;

        const jsonResponse = (status: number, body: unknown) => ({
          ok: status >= 200 && status < 300,
          status,
          json: () => Promise.resolve(body),
        });

        const sentRequest = () => {
          const [url, init] = fetchMock.mock.calls[0];
          return {url, method: init.method, headers: init.headers, body: JSON.parse(init.body)};
        };

        beforeEach(() => {
          (global as any).__FIREBASE_PROJECT_ID__ = 'flightbox-test';
          (global as any).__CONF__ = {movementWritesViaApi: true};
          (getIdToken as jest.Mock).mockResolvedValue('id-token');
          fetchMock = jest.fn();
          global.fetch = fetchMock;
        });

        afterEach(() => {
          delete (global as any).__CONF__;
          delete (global as any).__FIREBASE_PROJECT_ID__;
          global.fetch = originalFetch;
        });

        it('creates a movement with POST and resolves to the new key', async () => {
          fetchMock.mockResolvedValue(jsonResponse(201, {key: 'api-key'}));
          const movement = {immatriculation: 'HBKOF', createdBy: 'pilot@example.com'};

          await expect(saveMovement('/departures', null, movement)).resolves.toBe('api-key');

          expect(sentRequest()).toEqual({
            url: `${API}/departures`,
            method: 'POST',
            headers: {
              'Authorization': 'Bearer id-token',
              'Content-Type': 'application/json',
              'Accept': 'application/json',
            },
            body: movement,
          });
          expect(push).not.toHaveBeenCalled();
          expect(update).not.toHaveBeenCalled();
        });

        it('updates a movement with PATCH on its key', async () => {
          fetchMock.mockResolvedValue(jsonResponse(200, {key: 'arr-key'}));

          await expect(saveMovement('/arrivals', 'arr-key', {remarks: null})).resolves.toBe('arr-key');

          const request = sentRequest();
          expect(request.url).toBe(`${API}/arrivals/arr-key`);
          expect(request.method).toBe('PATCH');
          expect(request.body).toEqual({remarks: null});
          expect(update).not.toHaveBeenCalled();
        });

        it('patches only the payment method (saveMovementPaymentMethod)', async () => {
          fetchMock.mockResolvedValue(jsonResponse(200, {key: 'arr-key'}));
          const paymentMethod = {method: 'card', status: 'completed'};

          await saveMovement('/arrivals', 'arr-key', {paymentMethod});

          const request = sentRequest();
          expect(request.method).toBe('PATCH');
          expect(request.url).toBe(`${API}/arrivals/arr-key`);
          expect(request.body).toEqual({paymentMethod});
        });

        it('rejects with the validation errors of the envelope', async () => {
          fetchMock.mockResolvedValue(jsonResponse(400, {
            error: {
              code: 'invalid-argument',
              message: 'Validation failed',
              details: {
                reason: 'validation-failed',
                validationErrors: [{field: 'runway', reason: 'not-allowed'}],
              },
            },
          }));

          const error = await saveMovement('/departures', null, {}).catch(e => e);

          expect(error).toBeInstanceOf(Error);
          expect(error).toMatchObject({
            message: 'Validation failed: runway',
            status: 400,
            code: 'invalid-argument',
            reason: 'validation-failed',
            validationErrors: [{field: 'runway', reason: 'not-allowed'}],
          });
        });

        it('rejects when the network request fails', async () => {
          fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

          const error = await saveMovement('/departures', 'key', {}).catch(e => e);

          expect(error).toBeInstanceOf(Error);
          expect(error).toMatchObject({status: 0, code: 'unavailable', reason: 'network-error'});
          expect(update).not.toHaveBeenCalled();
        });

        it('writes to the database when the flag is not exactly true', async () => {
          (global as any).__CONF__ = {movementWritesViaApi: 'true'};

          await expect(saveMovement('/departures', null, {})).resolves.toBe('new-key');

          expect(push).toHaveBeenCalledWith(mockRef, {});
          expect(fetchMock).not.toHaveBeenCalled();
        });
      });

      describe('without movementWritesViaApi', () => {
        const originalFetch = global.fetch;
        let fetchMock: jest.Mock;

        beforeEach(() => {
          fetchMock = jest.fn();
          global.fetch = fetchMock;
        });

        afterEach(() => {
          delete (global as any).__CONF__;
          global.fetch = originalFetch;
        });

        it.each([
          ['no configuration', undefined],
          ['the flag absent', {}],
          ['the flag false', {movementWritesViaApi: false}],
        ])('writes to the database with %s', async (_, conf) => {
          (global as any).__CONF__ = conf;
          const movement = {immatriculation: 'HBKOF'};

          await expect(saveMovement('/departures', null, movement)).resolves.toBe('new-key');
          await expect(saveMovement('/departures', 'key', movement)).resolves.toBe('key');

          expect(push).toHaveBeenCalledWith(mockRef, movement);
          expect(child).toHaveBeenCalledWith(mockRef, 'key');
          expect(update).toHaveBeenCalledWith(childRef, movement);
          expect(fetchMock).not.toHaveBeenCalled();
          expect(getIdToken).not.toHaveBeenCalled();
        });
      });
    });

    describe('movementWritesViaApi', () => {
      afterEach(() => {
        delete (global as any).__CONF__;
      });

      it.each([
        [undefined, false],
        [null, false],
        [{}, false],
        [{movementWritesViaApi: 'true'}, false],
        [{movementWritesViaApi: false}, false],
        [{movementWritesViaApi: true}, true],
      ])('is true only for the flag exactly true (%p)', (conf, expected) => {
        (global as any).__CONF__ = conf;
        expect(movementWritesViaApi()).toBe(expected);
      });
    });

    // The listeners on the associations are gone because the list API
    // delivers the associations with the movements.
    describe('the association listeners', () => {
      it('are gone: nothing listens on the associations any more', () => {
        expect((remote as any).addMovementAssociationListener).toBeUndefined();
        expect((remote as any).removeMovementAssociationListener).toBeUndefined();
        expect((remote as any).removeAllAssociationListeners).toBeUndefined();
      });
    });

    describe('loadMovementList', () => {
      const request = appApiRequest as jest.Mock;

      const DEPARTURE = {
        type: 'departure',
        key: 'd1',
        dateTime: '2016-10-09T14:00:00.000Z',
        immatriculation: 'HBKOF',
        email: 't**t@e*****e.com',
        homeBase: true,
        landingFeePayable: false,
        associatedMovement: {type: 'arrival', key: 'a1'},
      };
      const ARRIVAL = {
        type: 'arrival',
        key: 'a1',
        dateTime: '2016-10-09T13:00:00.000Z',
        immatriculation: 'HBKOF',
        createdBy: 'pilot@example.com',
        associatedMovement: null,
      };
      const ANSWER = {version: 42, movements: [DEPARTURE, ARRIVAL], next: 1476017999999, truncated: false};

      beforeEach(() => {
        (getIdToken as jest.Mock).mockResolvedValue('token');
        request.mockResolvedValue(ANSWER);
      });

      it.each([
        ['a first page', {limit: 20}, 'app/movements/list?limit=20'],
        ['an older page', {limit: 20, before: 1476017999999}, 'app/movements/list?limit=20&before=1476017999999'],
        ['a span', {from: 1475964000000, to: 1476050399999}, 'app/movements/list?from=1475964000000&to=1476050399999'],
        ['a span up to the newest', {from: 0}, 'app/movements/list?from=0'],
      ])('requests %s with the ID token', async (label, query, path) => {
        await loadMovementList(query as any);

        expect(request).toHaveBeenCalledTimes(1);
        expect(request).toHaveBeenCalledWith('GET', path, 'token', undefined, {timeoutMs: 30000});
        expect(get).not.toHaveBeenCalled();
        expect(onValue).not.toHaveBeenCalled();
      });

      it('maps the rows to the local form and the associations to the state\'s maps', async () => {
        const answer = await loadMovementList({limit: 20});

        expect(answer).toEqual({
          version: 42,
          next: 1476017999999,
          truncated: false,
          movements: [{
            key: 'd1',
            type: 'departure',
            date: '2016-10-09',
            time: '16:00',
            immatriculation: 'HBKOF',
            email: 't**t@e*****e.com',
          }, {
            key: 'a1',
            type: 'arrival',
            date: '2016-10-09',
            time: '15:00',
            immatriculation: 'HBKOF',
            createdBy: 'pilot@example.com',
          }],
          associatedMovements: {
            departures: {d1: {type: 'arrival', key: 'a1'}},
            // null: nothing stored yet, the row shows its spinner
            arrivals: {a1: null},
          },
        });
      });

      it('keeps associations without a key and those of none', async () => {
        request.mockResolvedValue({
          version: 0,
          next: null,
          truncated: true,
          movements: [
            {...DEPARTURE, associatedMovement: {type: 'arrival'}},
            {...ARRIVAL, associatedMovement: {type: 'none'}},
          ],
        });

        const answer = await loadMovementList({from: 0});

        expect(answer.associatedMovements).toEqual({
          departures: {d1: {type: 'arrival'}},
          arrivals: {a1: {type: 'none'}},
        });
        expect(answer.version).toEqual(0);
        expect(answer.next).toBeNull();
        expect(answer.truncated).toEqual(true);
      });

      it('answers an empty list', async () => {
        request.mockResolvedValue({version: 3, movements: [], next: null, truncated: false});

        expect(await loadMovementList({limit: 20})).toEqual({
          version: 3,
          movements: [],
          associatedMovements: {departures: {}, arrivals: {}},
          next: null,
          truncated: false,
        });
      });

      it('passes the API\'s refusal on as it is (polling stops on 401 and 403)', async () => {
        const failure = new AppApiError('Failed', 403, 'shared-session');
        request.mockRejectedValue(failure);

        await expect(loadMovementList({limit: 20})).rejects.toBe(failure);
      });

      it('rejects when no ID token can be had, without a request', async () => {
        (getIdToken as jest.Mock).mockRejectedValue(new Error('Not signed in'));

        await expect(loadMovementList({limit: 20})).rejects.toThrow('Not signed in');
        expect(request).not.toHaveBeenCalled();
      });

      const row = (changes: Record<string, unknown>) => ({...ANSWER, movements: [{...DEPARTURE, ...changes}]});
      const withoutField = (field: string) => {
        const movement: Record<string, unknown> = {...DEPARTURE};
        delete movement[field];
        return {...ANSWER, movements: [movement]};
      };

      it.each([
        ['no object', null],
        ['no version', {...ANSWER, version: undefined}],
        ['a negative version', {...ANSWER, version: -1}],
        ['a fractional version', {...ANSWER, version: 1.5}],
        ['a version as text', {...ANSWER, version: '42'}],
        ['an unsafe version', {...ANSWER, version: 2 ** 53}],
        ['no movements', {...ANSWER, movements: undefined}],
        ['movements that are no array', {...ANSWER, movements: {d1: DEPARTURE}}],
        ['a negative next', {...ANSWER, next: -1}],
        ['a next as text', {...ANSWER, next: '1476017999999'}],
        ['a fractional next', {...ANSWER, next: 1.5}],
        ['no next', {...ANSWER, next: undefined}],
        ['no truncated', {...ANSWER, truncated: undefined}],
        ['a truncated as text', {...ANSWER, truncated: 'false'}],
        ['a row that is null', {...ANSWER, movements: [null]}],
        ['a row of an unknown type', row({type: 'landing'})],
        ['a row without a type', withoutField('type')],
        ['a row with an invalid key', row({key: '../admins'})],
        ['a row with a key of 129 characters', row({key: 'k'.repeat(129)})],
        ['a row without a key', withoutField('key')],
        ['a row without dateTime', withoutField('dateTime')],
        ['a row with a numeric dateTime', row({dateTime: 1476021600000})],
        ['a row without associatedMovement', withoutField('associatedMovement')],
        ['an association of an unknown type', row({associatedMovement: {type: 'landing'}})],
        ['an association with an invalid key', row({associatedMovement: {type: 'arrival', key: '../x'}})],
        ['an association with a numeric key', row({associatedMovement: {type: 'arrival', key: 5}})],
        ['an association that is a string', row({associatedMovement: 'a1'})],
      ])('rejects a malformed answer: %s', async (label, answer) => {
        request.mockResolvedValue(answer);

        const result = loadMovementList({limit: 20});

        await expect(result).rejects.toThrow('Malformed movement list answer');
      });

      it('names no value of the answer in the error', async () => {
        request.mockResolvedValue(row({key: 'secret@example.com'}));

        const failure = await loadMovementList({limit: 20}).catch(e => e);

        expect(failure.message).toEqual('Malformed movement list answer');
      });
    });

    describe('loadMovementsVersion', () => {
      const request = appApiRequest as jest.Mock;

      beforeEach(() => {
        (getIdToken as jest.Mock).mockResolvedValue('token');
      });

      it('gets the change marker with the ID token', async () => {
        request.mockResolvedValue({version: 42});

        await expect(loadMovementsVersion()).resolves.toEqual(42);
        expect(request).toHaveBeenCalledTimes(1);
        // A hung request must not stall the polling loop: it is aborted.
        expect(request).toHaveBeenCalledWith('GET', 'app/movements/version', 'token', undefined, {timeoutMs: 10000});
      });

      it('takes a version of 0', async () => {
        request.mockResolvedValue({version: 0});

        await expect(loadMovementsVersion()).resolves.toEqual(0);
      });

      it.each([
        ['no version', {}],
        ['a negative version', {version: -1}],
        ['a fractional version', {version: 1.5}],
        ['a version as text', {version: '42'}],
        ['a null version', {version: null}],
      ])('rejects a malformed answer: %s', async (label, answer) => {
        request.mockResolvedValue(answer);

        await expect(loadMovementsVersion()).rejects.toThrow(Error);
      });

      it('passes the API\'s refusal on as it is', async () => {
        const failure = new AppApiError('Failed', 401, null);
        request.mockRejectedValue(failure);

        await expect(loadMovementsVersion()).rejects.toBe(failure);
      });
    });
  });
});
