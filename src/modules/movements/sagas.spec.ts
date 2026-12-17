import {call, cancelled, put, select, takeLatest} from 'redux-saga/effects';
import {runSaga, stdChannel} from 'redux-saga';
import dates from '../../util/dates';
import ImmutableItemsArray from '../../util/ImmutableItemsArray';
import * as actions from './actions';
import * as sagas from './sagas';
import * as remote from './remote';
import {addMovementAssociationListener, removeMovementAssociationListener, removeAllAssociationListeners} from './remote';
import {LIMIT, toOrderKey} from './pagination';
import FakeFirebaseSnapshot from '../../../test/FakeFirebaseSnapshot'
import {loadRemote} from '../profile'
import {compareDescending, firebaseToLocal} from '../../util/movements'
import {onChildAdded, onChildChanged, onChildRemoved} from 'firebase/database';
import {history} from '../../history'
import {getIdToken} from '../../util/firebase'
import * as log from '../../util/log'
import {AppApiError} from '../../util/appApi'
import * as uiActions from '../ui/movements/actions'
import {error as logError} from '../../util/log'

jest.mock('./remote');
jest.mock('../../util/log', () => ({error: jest.fn()}));
jest.mock('firebase/database', () => ({
  onChildAdded: jest.fn(() => jest.fn()),
  onChildChanged: jest.fn(() => jest.fn()),
  onChildRemoved: jest.fn(() => jest.fn()),
}));

// The predicate of remote.ts (automocked above) as it decides: only the
// API's own 404 with reason not-found means "none, or not yours".
const isApiNotFound = (e: unknown) => e instanceof AppApiError && e.status === 404 && e.reason === 'not-found';

const apiError = (status: number, reason: string | null) =>
  new AppApiError(`Failed: ${status}`, status, reason);

describe('modules', () => {
  describe('movements', () => {
    describe('sagas', () => {
      beforeEach(() => {
        if (typeof (remote as any).isMovementNotFound === 'function') {
          (remote.isMovementNotFound as jest.Mock).mockImplementation(isApiNotFound);
        }
        (logError as jest.Mock).mockClear();
      });

      describe('getDepartureDefaultValues', () => {
        it('should return departure default values', () => {
          const generator = sagas.getDepartureDefaultValues();

          expect(generator.next().value).toEqual(call(sagas.getProfileDefaultValues));

          const profileDefaults = {
            firstname: 'John',
            lastname: 'Doe',
          }

          const next = generator.next(profileDefaults);

          const initialValues = {
            firstname: 'John',
            lastname: 'Doe',
            type: 'departure',
            date: dates.localDate(),
            time: dates.localTimeRounded(15, 'up')
          };

          expect(next.value).toEqual(initialValues);
          expect(next.done).toEqual(true);
        });
      });

      describe('getArrivalDefaultValues', () => {
        it('should return arrival default values', () => {
          const generator = sagas.getArrivalDefaultValues();

          expect(generator.next().value).toEqual(call(sagas.getProfileDefaultValues));

          const profileDefaults = {
            firstname: 'John',
            lastname: 'Doe',
          }

          const next = generator.next(profileDefaults);

          const initialValues = {
            firstname: 'John',
            lastname: 'Doe',
            type: 'arrival',
            date: dates.localDate(),
            time: dates.localTimeRounded(15, 'down')
          };

          expect(next.value).toEqual(initialValues);
          expect(next.done).toEqual(true);
        });
      });

      describe('getDefaultValuesFromArrival', () => {
        it('should return departure default values (from existing arrival)', () => {
          const generator = sagas.getDefaultValuesFromArrival('arrival-key');

          expect(generator.next().value).toEqual(call(sagas.loadSourceMovement, 'arrival', 'arrival-key'));

          const arrival = {
            key: 'arrival-key',
            type: 'arrival',
            immatriculation: 'HBKOF',
            date: '2016-10-09',
            time: '16:00',
            aircraftType: 'DR40',
            mtow: 1000,
            memberNr: '34354',
            lastname: 'Muster',
            firstname: 'Max',
            phone: '+41791234567',
            passengerCount: 2,
            location: 'LSZT',
            flightType: 'private'
          };

          expect(generator.next(arrival).value).toEqual(call(sagas.getDepartureDefaultValues));

          const initialValues = {
            type: 'departure',
            date: dates.localDate(),
            time: dates.localTimeRounded(15, 'up'),
          };

          const next = generator.next(initialValues);

          const expectedDefaultValues = {
            type: 'departure',
            date: initialValues.date,
            time: initialValues.time,
            immatriculation: 'HBKOF',
            aircraftType: 'DR40',
            mtow: 1000,
            memberNr: '34354',
            lastname: 'Muster',
            firstname: 'Max',
            phone: '+41791234567',
            passengerCount: 2,
            location: 'LSZT',
            flightType: 'private'
          };

          expect(next.value).toEqual(expectedDefaultValues);
          expect(next.done).toEqual(true);
        });

        // Guest/kiosk cannot read back the arrival they just recorded, so the
        // wizard must still open — on plain defaults — rather than throwing and
        // being bounced to the start page by initMovement's backstop.
        it('should return plain departure default values when the arrival is not available', () => {
          const generator = sagas.getDefaultValuesFromArrival('arrival-key');

          expect(generator.next().value).toEqual(call(sagas.loadSourceMovement, 'arrival', 'arrival-key'));

          expect(generator.next(null).value).toEqual(call(sagas.getDepartureDefaultValues));

          const initialValues = {
            type: 'departure',
            date: dates.localDate(),
            time: dates.localTimeRounded(15, 'up'),
          };

          const next = generator.next(initialValues);

          expect(next.value).toEqual(initialValues);
          expect(next.done).toEqual(true);
        });
      });

      describe('loadSourceMovement', () => {
        const cached = {
          key: 'arrival-key',
          type: 'arrival',
          immatriculation: 'HBKOF',
          date: '2016-10-09',
          time: '16:00'
        };

        it('should return the last saved movement without reading it back', () => {
          const generator = sagas.loadSourceMovement('arrival', 'arrival-key');

          expect(generator.next().value).toEqual(select(sagas.lastSavedMovementSelector));

          const next = generator.next(cached);

          expect(next.value).toEqual(cached);
          expect(next.done).toEqual(true);
        });

        it('should read the movement through the API when nothing was saved', () => {
          const generator = sagas.loadSourceMovement('arrival', 'arrival-key');

          expect(generator.next().value).toEqual(select(sagas.lastSavedMovementSelector));

          expect(generator.next(null).value).toEqual(select(sagas.movementSelector, 'arrival-key'));
          expect(generator.next(undefined).value).toEqual(call(remote.loadMovementByKey, 'arrival', 'arrival-key'));

          const next = generator.next({
            immatriculation: 'HBKOF',
            dateTime: '2016-10-09T14:00:00.000Z',
          });

          expect(next.value).toEqual({
            key: 'arrival-key',
            type: 'arrival',
            immatriculation: 'HBKOF',
            date: '2016-10-09',
            time: '16:00'
          });
          expect(next.done).toEqual(true);
        });

        it('should read the movement through the API when another movement was saved last', () => {
          const generator = sagas.loadSourceMovement('arrival', 'arrival-key');

          generator.next();

          expect(generator.next({...cached, key: 'another-key'}).value)
            .toEqual(select(sagas.movementSelector, 'arrival-key'));
          expect(generator.next(undefined).value)
            .toEqual(call(remote.loadMovementByKey, 'arrival', 'arrival-key'));
        });

        it('should read the movement through the API when the saved movement is of another type', () => {
          const generator = sagas.loadSourceMovement('arrival', 'arrival-key');

          generator.next();

          expect(generator.next({...cached, type: 'departure'}).value)
            .toEqual(select(sagas.movementSelector, 'arrival-key'));
          expect(generator.next(undefined).value)
            .toEqual(call(remote.loadMovementByKey, 'arrival', 'arrival-key'));
        });

        it('should return null when there is none the user may read', () => {
          const generator = sagas.loadSourceMovement('departure', 'departure-key');

          generator.next();
          expect(generator.next(null).value).toEqual(select(sagas.movementSelector, 'departure-key'));
          expect(generator.next(undefined).value).toEqual(call(remote.loadMovementByKey, 'departure', 'departure-key'));

          const next = generator.next(null);

          expect(next.value).toEqual(null);
          expect(next.done).toEqual(true);
          // None the user may read is a normal answer, not a failure.
          expect(logError).not.toHaveBeenCalled();
        });

        // The root cause of the reported kiosk bug: a failed read has to
        // resolve to "no source movement" so the wizard still opens; an
        // escaping rejection would strand the pilot. Also for a 404 that is
        // not the API's own (functions without the route).
        it.each([
          ['a denied or failed request', apiError(500, null)],
          ['a 404 without the API envelope', apiError(404, null)],
          ['a network error', new TypeError('Failed to fetch')],
          ['an answer of an older API', new Error('older API')],
        ])('should return null on %s', (label, failure) => {
          const generator = sagas.loadSourceMovement('arrival', 'arrival-key');

          generator.next();
          generator.next(null);
          expect(generator.next(undefined).value).toEqual(call(remote.loadMovementByKey, 'arrival', 'arrival-key'));

          const next = generator.throw(failure);

          expect(next.value).toEqual(null);
          expect(next.done).toEqual(true);
        });

        // Every rejection that reaches the catch is a real failure (the
        // API's own 404 resolves to null): it must reach the log (Sentry)
        // like in the other readers, not only show as an empty form.
        it.each([
          ['a denied or failed request', apiError(500, null)],
          ['a 404 without the API envelope', apiError(404, null)],
          ['a network error', new TypeError('Failed to fetch')],
          ['an answer of an older API', new Error('older API')],
        ])('should log %s', (label, failure) => {
          const generator = sagas.loadSourceMovement('arrival', 'arrival-key');

          generator.next();
          generator.next(null);
          expect(generator.next(undefined).value).toEqual(call(remote.loadMovementByKey, 'arrival', 'arrival-key'));
          generator.throw(failure);

          expect(logError).toHaveBeenCalledTimes(1);
          expect(logError).toHaveBeenCalledWith('Failed to load source movement', failure);
        });

        it('should throw for an unknown movement type', () => {
          const generator = sagas.loadSourceMovement('landing', 'landing-key');

          generator.next();

          expect(() => generator.next(null)).toThrow();
        });
      });

      // The movement a new wizard prefills from is usually a row of the
      // list on screen ('Abflug/Ankunft erfassen'): it comes from the state,
      // as the database read used to answer from the list's cache, instead
      // of an API round trip (cold start: seconds of loading screen). The
      // state holds only movements the user may see, so this widens nothing.
      describe('loadSourceMovement from the list', () => {
        const LISTED = {
          key: 'arrival-key',
          type: 'arrival',
          immatriculation: 'HBKOF',
          date: '2016-10-09',
          time: '16:00',
          negativeTimestamp: -1476021600000,
        };

        const run = (items: any[], movementType: string, key: string) => runSaga({
          dispatch: () => {},
          getState: () => ({movements: {data: new ImmutableItemsArray(items), lastSaved: null}}),
        }, sagas.loadSourceMovement, movementType, key).toPromise();

        beforeEach(() => {
          (remote.loadMovementByKey as jest.Mock).mockReset();
        });

        it('should take the movement from the list without asking the API', async () => {
          const result = await run([LISTED], 'arrival', 'arrival-key');

          expect(result).toEqual(LISTED);
          expect(remote.loadMovementByKey).not.toHaveBeenCalled();
        });

        it('should ask the API when the list holds another type under the key', async () => {
          (remote.loadMovementByKey as jest.Mock).mockResolvedValue({
            immatriculation: 'HBABC',
            dateTime: '2016-10-09T14:00:00.000Z',
          });

          const result = await run([{...LISTED, type: 'departure'}], 'arrival', 'arrival-key');

          expect(remote.loadMovementByKey).toHaveBeenCalledWith('arrival', 'arrival-key');
          expect(result).toEqual({
            key: 'arrival-key',
            type: 'arrival',
            immatriculation: 'HBABC',
            date: '2016-10-09',
            time: '16:00',
          });
        });

        it('should ask the API when the movement is not in the list', async () => {
          (remote.loadMovementByKey as jest.Mock).mockResolvedValue(null);

          const result = await run([{...LISTED, key: 'other-key'}], 'arrival', 'arrival-key');

          expect(remote.loadMovementByKey).toHaveBeenCalledWith('arrival', 'arrival-key');
          expect(result).toBeNull();
        });
      });

      describe('getDefaultValuesFromDeparture', () => {
        it('should return arrival default values (from existing departure)', () => {
          const generator = sagas.getDefaultValuesFromDeparture('departure-key');

          expect(generator.next().value).toEqual(call(sagas.loadSourceMovement, 'departure', 'departure-key'));

          const departure = {
            key: 'departure-key',
            type: 'departure',
            immatriculation: 'HBKOF',
            date: '2016-10-09',
            time: '16:00',
            aircraftType: 'DR40',
            mtow: 1000,
            memberNr: '34354',
            lastname: 'Muster',
            firstname: 'Max',
            phone: '+41791234567',
            passengerCount: 2,
            location: 'LSZT',
            flightType: 'private'
          };

          expect(generator.next(departure).value).toEqual(call(sagas.getArrivalDefaultValues));

          const initialValues = {
            type: 'arrival',
            date: dates.localDate(),
            time: dates.localTimeRounded(15, 'down'),
          };

          const next = generator.next(initialValues);

          const expectedDefaultValues = {
            type: 'arrival',
            date: initialValues.date,
            time: initialValues.time,
            immatriculation: 'HBKOF',
            aircraftType: 'DR40',
            mtow: 1000,
            memberNr: '34354',
            lastname: 'Muster',
            firstname: 'Max',
            phone: '+41791234567',
            passengerCount: 2,
            location: 'LSZT',
            flightType: 'private'
          };

          expect(next.value).toEqual(expectedDefaultValues);
          expect(next.done).toEqual(true);
        });

        it('should return plain arrival default values when the departure is not available', () => {
          const generator = sagas.getDefaultValuesFromDeparture('departure-key');

          expect(generator.next().value).toEqual(call(sagas.loadSourceMovement, 'departure', 'departure-key'));

          expect(generator.next(null).value).toEqual(call(sagas.getArrivalDefaultValues));

          const initialValues = {
            type: 'arrival',
            date: dates.localDate(),
            time: dates.localTimeRounded(15, 'down'),
          };

          const next = generator.next(initialValues);

          expect(next.value).toEqual(initialValues);
          expect(next.done).toEqual(true);
        });
      });

      describe('getOldest', () => {
        it('should return the oldest movement', () => {
          const snapshot = new FakeFirebaseSnapshot(null, [
            new FakeFirebaseSnapshot('dep1', {
              negativeTimestamp: -1493802000000 // May 03 2017 11:00:00
            }),
            new FakeFirebaseSnapshot('dep2', {
              negativeTimestamp: -1493791200000 // May 03 2017 08:00:00
            }),
            new FakeFirebaseSnapshot('dep3', {
              negativeTimestamp: -1493794800000 // May 03 2017 09:00:00
            })
          ]);

          const oldest = sagas.getOldest(snapshot);

          expect(oldest).toEqual({
            negativeTimestamp: -1493791200000 // May 03 2017 08:00:00
          })
        });

        it('should return null if list is empty', () => {
          const snapshot = new FakeFirebaseSnapshot(null, []);
          const oldest = sagas.getOldest(snapshot);
          expect(oldest).toBe(null)
        });
      });

      describe('loadMovements', () => {
        const testFn = clear => {
          const channel = {
            put: jest.fn()
          };

          const action = actions.loadMovements(clear);

          const generator = sagas.loadMovements(channel, action);

          expect(generator.next().value).toEqual(select(sagas.stateSelector));

          const state = {
            loading: false,
            data: new ImmutableItemsArray()
          };

          expect(generator.next(state as any).value).toEqual(put(actions.setMovementsLoading()));

          expect(generator.next().value)
            .toEqual(call(sagas.loadDeparturesAndArrivals, state, clear));

          const departuresResult = {
            snapshot: new FakeFirebaseSnapshot(null, [
              new FakeFirebaseSnapshot('dep1', {
                negativeTimestamp: -1493802000000 // May 03 2017 11:00:00
              }),
              new FakeFirebaseSnapshot('dep2', {
                negativeTimestamp: -1493791200000 // May 03 2017 08:00:00
              })
            ]),
            ref: {
              name: 'depRef'
            }
          };

          const arrivalsResult = {
            snapshot: new FakeFirebaseSnapshot(null, [
              new FakeFirebaseSnapshot('arr1', {
                negativeTimestamp: -1493798400000 // May 03 2017 10:00:00
              }),
              new FakeFirebaseSnapshot('arr2', {
                negativeTimestamp: -1493794800000 // May 03 2017 09:00:00
              })
            ]),
            ref: {
              name: 'arrRef'
            }
          };

          const loadResult = {
            departures: departuresResult,
            arrivals: arrivalsResult
          }

          const eventActions = {
            added: actions.movementAdded,
            changed: actions.movementChanged,
            removed: actions.movementDeleted
          };

          expect(generator.next(loadResult).value)
            .toEqual(call(sagas.monitorRef, departuresResult.ref, channel, 'departure', eventActions));
          expect(generator.next().value)
            .toEqual(call(sagas.monitorRef, arrivalsResult.ref, channel, 'arrival', eventActions));

          const existingMovements = clear ? new ImmutableItemsArray() : state.data;

          expect(generator.next().value)
            .toEqual(call(sagas.addMovements, departuresResult.snapshot, arrivalsResult.snapshot, existingMovements, channel));

          if (clear) {
            expect(generator.next().value).toEqual(put(actions.clearMovementsByKey()));
            expect(generator.next().value).toEqual(put(actions.clearAssociatedMovements()));
          }

          expect(generator.next().done).toEqual(true);
        };

        it('should load new movements range', () => {
          testFn(undefined)
        });

        it('should load new movements range and clear already loaded data', () => {
          testFn(true)
        });
      });

      describe('loadLatestDeparturesAndArrivalsPaged', () => {
        it('should load departures and arrivals paged', () => {
          const state = {
            loading: false,
            data: new ImmutableItemsArray()
          };

          const generator = sagas.loadLatestDeparturesAndArrivalsPaged(state, false);

          expect(generator.next().value)
            .toEqual(select(sagas.authSelector));

          const auth = {
            email: 'pilot@example.com'
          }

          expect(generator.next(auth).value)
            .toEqual(call(remote.loadLimited, '/departures', undefined, LIMIT, undefined, 'pilot@example.com'));

          const departuresResult = {
            snapshot: new FakeFirebaseSnapshot(null, [
              new FakeFirebaseSnapshot('dep1', {
                negativeTimestamp: -1493802000000 // May 03 2017 11:00:00
              }),
              new FakeFirebaseSnapshot('dep2', {
                negativeTimestamp: -1493791200000 // May 03 2017 08:00:00
              })
            ]),
            ref: {
              name: 'depRef'
            }
          };

          expect(generator.next(departuresResult).value)
            .toEqual(call(remote.loadLimited, '/arrivals', undefined, 10, undefined, 'pilot@example.com'));

          const arrivalsResult = {
            snapshot: new FakeFirebaseSnapshot(null, [
              new FakeFirebaseSnapshot('arr1', {
                negativeTimestamp: -1493798400000 // May 03 2017 10:00:00
              }),
              new FakeFirebaseSnapshot('arr2', {
                negativeTimestamp: -1493794800000 // May 03 2017 09:00:00
              })
            ]),
            ref: {
              name: 'arrRef'
            }
          };

          expect(generator.next(arrivalsResult).value)
            .toEqual(call(remote.loadLimited, '/arrivals', undefined, undefined, -1493791200000, 'pilot@example.com'));

          const next = generator.next(arrivalsResult);

          const expectedResult = {
            departures: departuresResult,
            arrivals: arrivalsResult
          }

          expect(next.value).toEqual(expectedResult);
          expect(next.done).toEqual(true);
        });

        it('should not filter by email for logins with read access', () => {
          const state = {
            loading: false,
            data: new ImmutableItemsArray()
          };

          const generator = sagas.loadLatestDeparturesAndArrivalsPaged(state, false);

          expect(generator.next().value)
            .toEqual(select(sagas.authSelector));

          const auth = {
            admin: false,
            readAccess: true,
            email: 'viewer@example.com'
          }

          expect(generator.next(auth).value)
            .toEqual(call(remote.loadLimited, '/departures', undefined, LIMIT, undefined, undefined));

          const departuresResult = {
            snapshot: new FakeFirebaseSnapshot(null, []),
            ref: { name: 'depRef' }
          };

          expect(generator.next(departuresResult).value)
            .toEqual(call(remote.loadLimited, '/arrivals', undefined, LIMIT, undefined, undefined));
        });
      });

      describe('monitorRef', () => {
        it('should attach child event listeners', () => {
          const ref = {};
          const channel = {};
          const eventActions = {
            added: () => {},
            changed: () => {},
            removed: () => {}
          };

          const generator = sagas.monitorRef(ref, channel, 'departure', eventActions);
          expect(generator.next().done).toEqual(true);

          expect(onChildAdded).toHaveBeenCalledWith(ref, expect.any(Function));
          expect(onChildChanged).toHaveBeenCalledWith(ref, expect.any(Function));
          expect(onChildRemoved).toHaveBeenCalledWith(ref, expect.any(Function));
        });

        it('should call previous unsubscribers when called again', () => {
          const mockUnsubscribe = jest.fn();
          (onChildAdded as jest.Mock).mockReturnValue(mockUnsubscribe);
          (onChildChanged as jest.Mock).mockReturnValue(mockUnsubscribe);
          (onChildRemoved as jest.Mock).mockReturnValue(mockUnsubscribe);

          const ref = {};
          const channel = {};
          const eventActions = { added: () => {}, changed: () => {}, removed: () => {} };

          sagas.monitorRef(ref, channel, 'departure', eventActions).next();
          sagas.monitorRef(ref, channel, 'departure', eventActions).next();

          expect(mockUnsubscribe).toHaveBeenCalledTimes(3);
        });
      });

      describe('deleteMovement', () => {
        const successAction = () => ({
          type: 'SUCCESS'
        });
        const channel = {put: jest.fn()};
        const action = actions.deleteMovement('departure', 'movement-key', successAction);

        it('should delete the movement through the API, remove it from the state and call the success action', () => {
          const generator = sagas.deleteMovement(channel, action);

          expect(generator.next().value)
            .toEqual(call(remote.deleteMovementByKey, 'departure', 'movement-key'));
          expect(generator.next({}).value)
            .toEqual(call(sagas.removeMovementFromState, {key: 'movement-key'}, channel));
          expect(generator.next().value)
            .toEqual(put(uiActions.deleteMovementSucceeded('movement-key')));
          expect(generator.next().value)
            .toEqual(select(sagas.deleteConfirmationKeySelector));
          expect(generator.next('movement-key').value)
            .toEqual(put(successAction()));
          expect(generator.next().value).toEqual(cancelled());
          expect(generator.next(false).done).toEqual(true);
          expect(logError).not.toHaveBeenCalled();
        });

        // A slow delete of A: meanwhile the dialog was closed (or the one of
        // B opened). The row of A still goes; the dialog is not A's to close.
        it.each([
          ['the dialog of another movement is open', 'other-key'],
          ['no dialog is open', null],
        ])('should remove the movement but not call the success action when %s', (label, dialogKey) => {
          const generator = sagas.deleteMovement(channel, action);

          generator.next();
          expect(generator.next({}).value)
            .toEqual(call(sagas.removeMovementFromState, {key: 'movement-key'}, channel));
          expect(generator.next().value)
            .toEqual(put(uiActions.deleteMovementSucceeded('movement-key')));
          expect(generator.next().value)
            .toEqual(select(sagas.deleteConfirmationKeySelector));
          expect(generator.next(dialogKey).value).toEqual(cancelled());
          expect(generator.next(false).done).toEqual(true);
        });

        it('should read the key of the movement the dialog shows', () => {
          expect(sagas.deleteConfirmationKeySelector({ui: {movements: {deleteConfirmation: {key: 'k1', type: 'departure'}}}}))
            .toEqual('k1');
          expect(sagas.deleteConfirmationKeySelector({ui: {movements: {deleteConfirmation: null}}}))
            .toBeNull();
        });

        it('should delete an arrival through the API', () => {
          const generator = sagas.deleteMovement(channel, actions.deleteMovement('arrival', 'arrival-key', successAction));

          expect(generator.next().value)
            .toEqual(call(remote.deleteMovementByKey, 'arrival', 'arrival-key'));
        });

        it('should treat a movement that is gone (404 not-found) as deleted', () => {
          const generator = sagas.deleteMovement(channel, action);

          generator.next();

          expect(generator.throw(apiError(404, 'not-found')).value)
            .toEqual(call(sagas.removeMovementFromState, {key: 'movement-key'}, channel));
          expect(generator.next().value).toEqual(put(uiActions.deleteMovementSucceeded('movement-key')));
          expect(generator.next().value).toEqual(select(sagas.deleteConfirmationKeySelector));
          expect(generator.next('movement-key').value).toEqual(put(successAction()));
          expect(generator.next().value).toEqual(cancelled());
          expect(generator.next(false).done).toEqual(true);
          expect(logError).not.toHaveBeenCalled();
        });

        it('should report a locked movement and keep it', () => {
          const failure = apiError(409, 'movement-locked');
          const generator = sagas.deleteMovement(channel, action);

          generator.next();

          expect(generator.throw(failure).value).toEqual(put(uiActions.deleteMovementFailed('movement-key', 'locked')));
          expect(generator.next().value).toEqual(cancelled());
          expect(generator.next(false).done).toEqual(true);
          expect(logError).toHaveBeenCalledWith('Failed to delete movement', failure);
        });

        // Functions deployed without the route answer Express's HTML
        // 404; the movement may well exist, so it stays.
        it.each([
          ['a 404 without the API envelope', apiError(404, null)],
          ['a 404 for an unknown type', apiError(404, 'unknown-movement-type')],
          ['a 403 not-owner', apiError(403, 'not-owner')],
          ['a 403 shared-session', apiError(403, 'shared-session')],
          ['a 500', apiError(500, null)],
          ['a plain error', new Error('Failed to fetch')],
        ])('should report %s as failed and keep the movement', (label, failure) => {
          const generator = sagas.deleteMovement(channel, action);

          generator.next();

          expect(generator.throw(failure).value).toEqual(put(uiActions.deleteMovementFailed('movement-key', 'failed')));
          expect(generator.next().value).toEqual(cancelled());
          expect(generator.next(false).done).toEqual(true);
          expect(logError).toHaveBeenCalledWith('Failed to delete movement', failure);
        });

        // "Locked" only for the API's reason movement-locked (spec 5.2), not for
        // any 409 or an error that merely carries the reason.
        it.each([
          ['a 409 with another reason', apiError(409, 'conflict')],
          ['a 409 without the envelope', apiError(409, null)],
          ['a plain error with the reason', Object.assign(new Error('x'), {status: 409, reason: 'movement-locked'})],
        ])('should report %s as failed, not locked', (label, failure) => {
          const generator = sagas.deleteMovement(channel, action);

          generator.next();

          expect(generator.throw(failure).value).toEqual(put(uiActions.deleteMovementFailed('movement-key', 'failed')));
          expect(generator.next().value).toEqual(cancelled());
          expect(generator.next(false).done).toEqual(true);
        });

        // A restart of the movements root saga (another watcher threw)
        // cancels the running delete: its mark must not stay, or the
        // dialog of this movement keeps the spinner and takes no click.
        it('should end the delete as failed when it is cancelled during the request', () => {
          const generator = sagas.deleteMovement(channel, action);

          expect(generator.next().value)
            .toEqual(call(remote.deleteMovementByKey, 'departure', 'movement-key'));
          expect(generator.return(undefined).value).toEqual(cancelled());
          expect(generator.next(true).value)
            .toEqual(put(uiActions.deleteMovementFailed('movement-key', 'failed')));
          expect(generator.next().done).toEqual(true);
        });

        it('should be run with the channel of the movements saga', () => {
          const root = sagas.default();
          const effects = (root.next().value as any).payload;
          const argsOf = (pattern: string) => {
            const effect = effects.find((e: any) => e.type === 'FORK' && e.payload.args && e.payload.args[0] === pattern);
            return effect && effect.payload.args;
          };

          const deleteArgs = argsOf(actions.DELETE_MOVEMENT);
          expect(deleteArgs[1]).toBe(sagas.deleteMovement);
          expect(deleteArgs[2]).toBeDefined();
          expect(deleteArgs[2]).toBe(argsOf(actions.LOAD_MOVEMENTS)[2]);
        });
      });

      describe('initNewMovement', () => {
        const testInit = (movementType, defaultValuesSaga) => {
          const action = actions.initNewMovement(movementType);
          const generator = sagas.initNewMovement(action);
          expect(generator.next().value).toEqual(call(sagas.initMovement, defaultValuesSaga));
          expect(generator.next().done).toEqual(true);
        };

        it('should init new departure', () => {
          testInit('departure', sagas.getDepartureDefaultValues)
        });

        it('should init new arrival', () => {
          testInit('arrival', sagas.getArrivalDefaultValues)
        });
      });

      describe('initNewMovementFromMovement', () => {
        const testInit = (movementType, sourceMovementType, sourceMovementKey, defaultValuesSaga) => {
          const action = actions.initNewMovementFromMovement(movementType, sourceMovementType, sourceMovementKey);

          const generator = sagas.initNewMovementFromMovement(action);

          expect(generator.next().value).toEqual(call(sagas.initMovement, defaultValuesSaga, sourceMovementKey));
          expect(generator.next().done).toEqual(true);
        };

        it('should init new departure from arrival', () => {
          testInit('departure', 'arrival', 'arrival-key', sagas.getDefaultValuesFromArrival)
        });

        it('should init new arrival from departure', () => {
          testInit('arrival', 'departure', 'departure-key', sagas.getDefaultValuesFromDeparture)
        });
      });

      describe('initMovement', () => {
        it('should init a new movement', () => {
          const defaultValuesSaga = sagas.getDefaultValuesFromArrival;
          const arrivalKey = 'arrival-key';

          const generator = sagas.initMovement(defaultValuesSaga, arrivalKey);

          expect(generator.next().value).toEqual(put(actions.startInitializeWizard()));
          expect(generator.next().value).toEqual(call(defaultValuesSaga, arrivalKey));

          const defaultValues = {
            test: 'foo'
          };

          expect(generator.next(defaultValues).value).toEqual(put(actions.wizardInitialized(defaultValues)));

          expect(generator.next().done).toEqual(true);
        });

        // The wizard renders a spinner until `wizardInitialized` arrives, so an
        // escaping error would strand it there for good. Go home instead.
        it('should send the user home when the initial values cannot be loaded', () => {
          const pushSpy = jest.spyOn(history, 'push').mockImplementation(() => {});

          const generator = sagas.initMovement(sagas.getDefaultValuesFromArrival, 'arrival-key');

          generator.next();
          generator.next();

          const next = generator.throw(new Error('Permission denied'));

          expect(next.done).toEqual(true);
          expect(pushSpy).toHaveBeenCalledWith('/');

          pushSpy.mockRestore();
        });
      });

      describe('editMovement', () => {
        it('should init movement edit wizard for loaded wizard', () => {
          const action = actions.editMovement('departure', 'departure-key');

          const generator = sagas.editMovement(action);

          expect(generator.next().value).toEqual(put(actions.startInitializeWizard()));

          expect(generator.next().value).toEqual(select(sagas.movementSelector, 'departure-key'));

          const movement = {
            type: 'departure',
            immatriculation: 'HBABC',
            date: '2016-10-09',
            time: '16:00',
          };

          expect(generator.next(movement).value).toEqual(put(actions.wizardInitialized(movement)));

          expect(generator.next().done).toEqual(true);
        });

        it('should load the movement through the API and init the movement edit wizard', () => {
          const action = actions.editMovement('departure', 'departure-key');

          const generator = sagas.editMovement(action);

          expect(generator.next().value).toEqual(put(actions.startInitializeWizard()));

          expect(generator.next().value).toEqual(select(sagas.movementSelector, 'departure-key'));

          expect(generator.next(null).value).toEqual(call(remote.loadMovementByKey, 'departure', 'departure-key'));

          const expectedMovementData = {
            type: 'departure',
            key: 'departure-key',
            immatriculation: 'HBABC',
            date: '2016-10-09',
            time: '16:00'
          };

          expect(generator.next({
            immatriculation: 'HBABC',
            dateTime: '2016-10-09T14:00:00.000Z',
          }).value).toEqual(put(actions.wizardInitialized(expectedMovementData)));

          expect(generator.next().done).toEqual(true);
        });

        it('should load an arrival through the API', () => {
          const generator = sagas.editMovement(actions.editMovement('arrival', 'arrival-key'));

          generator.next();
          generator.next();

          expect(generator.next(null).value).toEqual(call(remote.loadMovementByKey, 'arrival', 'arrival-key'));
        });

        it('should navigate back when there is none the user may read', () => {
          const action = actions.editMovement('departure', 'deleted-key');

          const generator = sagas.editMovement(action);

          expect(generator.next().value).toEqual(put(actions.startInitializeWizard()));

          expect(generator.next().value).toEqual(select(sagas.movementSelector, 'deleted-key'));

          expect(generator.next(null).value).toEqual(call(remote.loadMovementByKey, 'departure', 'deleted-key'));

          const pushSpy = jest.spyOn(history, 'push').mockImplementation(() => {});
          const result = generator.next(null);

          expect(pushSpy).toHaveBeenCalledWith('/');
          expect(result.done).toEqual(true);
          pushSpy.mockRestore();
        });

        // The read failed (or functions without the route answered a 404
        // without the envelope). It must be swallowed: an escaping rejection
        // restarts the movements saga and strands the wizard on its spinner.
        it.each([
          ['a failed request', apiError(500, null)],
          ['a 404 without the API envelope', apiError(404, null)],
          ['an answer of an older API', new Error('Movement answer of an older API')],
        ])('should navigate back and log on %s', (label, failure) => {
          const action = actions.editMovement('departure', 'foreign-key');

          const generator = sagas.editMovement(action);

          generator.next();
          generator.next();

          expect(generator.next(null).value).toEqual(call(remote.loadMovementByKey, 'departure', 'foreign-key'));

          const pushSpy = jest.spyOn(history, 'push').mockImplementation(() => {});
          const result = generator.throw(failure);

          expect(pushSpy).toHaveBeenCalledWith('/');
          expect(result.done).toEqual(true);
          expect(logError).toHaveBeenCalledWith('Failed to load movement', failure);
          pushSpy.mockRestore();
        });
      });

      // A wizard init that waits for the API (seconds on a cold start) must
      // never land on a later wizard: one takeLatest over every way the
      // wizard starts, plus cancelling and leaving it. Run through the real
      // root saga, so the wiring is what is tested.
      describe('wizard init (root saga)', () => {
        const KIOSK = {uid: 'kiosk', kiosk: true};
        const state = {
          movements: {data: new ImmutableItemsArray([]), lastSaved: null},
          auth: {data: KIOSK},
        };
        const flush = () => new Promise(resolve => setTimeout(resolve, 0));
        const STORED = {immatriculation: 'HBOLD', dateTime: '2016-10-09T14:00:00.000Z'};

        let reads: Array<{resolve: (v: any) => void; reject: (e: any) => void}>;
        let pushSpy: jest.SpyInstance;

        function startRoot() {
          const channel = stdChannel();
          const dispatched: any[] = [];
          const task = runSaga({
            channel,
            dispatch: (action: any) => dispatched.push(action),
            getState: () => state,
          }, sagas.default);
          const dispatch = (action: any) => channel.put(action);
          const initialized = () => dispatched
            .filter(action => action.type === actions.WIZARD_INITIALIZED)
            .map(action => action.payload.values);
          return {task, dispatch, initialized};
        }

        beforeEach(() => {
          reads = [];
          (remote.loadMovementByKey as jest.Mock).mockReset();
          (remote.loadMovementByKey as jest.Mock).mockImplementation(() => new Promise((resolve, reject) => {
            reads.push({resolve, reject});
          }));
          pushSpy = jest.spyOn(history, 'push').mockImplementation(() => {});
        });

        afterEach(() => {
          pushSpy.mockRestore();
        });

        const NEW_DEPARTURE = () => ({
          type: 'departure',
          date: dates.localDate(),
          time: dates.localTimeRounded(15, 'up'),
        });

        it('puts only the new wizard\'s values when a new departure starts before the edit\'s read answers', async () => {
          const {task, dispatch, initialized} = startRoot();

          dispatch(actions.editMovement('departure', 'old-key'));
          expect(remote.loadMovementByKey).toHaveBeenCalledWith('departure', 'old-key');
          dispatch(actions.initNewMovement('departure'));

          reads[0].resolve(STORED);
          await flush();

          expect(initialized()).toEqual([NEW_DEPARTURE()]);
          expect(initialized()[0].key).toBeUndefined();
          task.cancel();
        });

        it('does not send the user home when the stale read fails', async () => {
          const {task, dispatch, initialized} = startRoot();

          dispatch(actions.editMovement('departure', 'old-key'));
          dispatch(actions.initNewMovement('departure'));

          reads[0].reject(apiError(500, null));
          await flush();

          expect(pushSpy).not.toHaveBeenCalled();
          expect(initialized()).toEqual([NEW_DEPARTURE()]);
          task.cancel();
        });

        it('puts only the new wizard\'s values when a new wizard starts before a prefill read answers', async () => {
          const {task, dispatch, initialized} = startRoot();

          dispatch(actions.initNewMovementFromMovement('departure', 'arrival', 'arrival-key'));
          expect(remote.loadMovementByKey).toHaveBeenCalledWith('arrival', 'arrival-key');
          dispatch(actions.initNewMovement('departure'));

          reads[0].resolve(STORED);
          await flush();

          expect(initialized()).toEqual([NEW_DEPARTURE()]);
          task.cancel();
        });

        it('puts the values of a later edit, not those of an earlier new wizard', async () => {
          const {task, dispatch, initialized} = startRoot();

          dispatch(actions.initNewMovementFromMovement('departure', 'arrival', 'arrival-key'));
          dispatch(actions.editMovement('departure', 'edited-key'));

          reads[1].resolve({immatriculation: 'HBNEW', dateTime: '2016-10-09T14:00:00.000Z'});
          await flush();
          reads[0].resolve(STORED);
          await flush();

          expect(initialized()).toEqual([{
            key: 'edited-key',
            type: 'departure',
            immatriculation: 'HBNEW',
            date: '2016-10-09',
            time: '16:00',
          }]);
          task.cancel();
        });

        it.each([
          ['cancelling the wizard', () => uiActions.cancelWizard()],
          ['leaving the wizard', () => actions.leaveWizard()],
        ])('stops a pending read on %s', async (label, leave) => {
          const {task, dispatch, initialized} = startRoot();

          dispatch(actions.editMovement('departure', 'old-key'));
          dispatch(leave());
          reads[0].resolve(STORED);
          await flush();

          dispatch(actions.editMovement('departure', 'other-key'));
          dispatch(leave());
          reads[1].reject(apiError(500, null));
          await flush();

          expect(initialized()).toEqual([]);
          expect(pushSpy).not.toHaveBeenCalled();
          task.cancel();
        });

        it.each([
          ['an edit', actions.editMovement('departure', 'k'), sagas.editMovement],
          ['a new movement', actions.initNewMovement('arrival'), sagas.initNewMovement],
          ['a prefilled movement', actions.initNewMovementFromMovement('departure', 'arrival', 'k'), sagas.initNewMovementFromMovement],
        ])('initWizard starts %s', (label, action, saga) => {
          const generator = sagas.initWizard(action);

          expect(generator.next().value).toEqual(call(saga as any, action));
          expect(generator.next().done).toBe(true);
        });

        it.each([
          ['cancelling', uiActions.cancelWizard()],
          ['leaving', actions.leaveWizard()],
        ])('initWizard starts nothing on %s', (label, action) => {
          expect(sagas.initWizard(action).next().done).toBe(true);
        });

        it('watches every wizard start, cancel and leave under one takeLatest', () => {
          const watchers = (sagas.default().next().value as any).payload;

          expect(watchers).toContainEqual(takeLatest([
            actions.EDIT_MOVEMENT,
            actions.INIT_NEW_MOVEMENT,
            actions.INIT_NEW_MOVEMENT_FROM_MOVEMENT,
            uiActions.CANCEL_WIZARD,
            actions.LEAVE_WIZARD,
          ], sagas.initWizard));
        });

        it('still initializes a wizard nobody left', async () => {
          const {task, dispatch, initialized} = startRoot();

          dispatch(actions.editMovement('departure', 'old-key'));
          reads[0].resolve(STORED);
          await flush();

          expect(initialized()).toEqual([{
            key: 'old-key',
            type: 'departure',
            immatriculation: 'HBOLD',
            date: '2016-10-09',
            time: '16:00',
          }]);
          task.cancel();
        });
      });

      describe('saveMovement', () => {
        // The movement records no acceptance of the privacy policy: the
        // wizard shows none (the footer links the policy).
        it('should save a new movement with createdBy', () => {
          const generator = sagas.saveMovement();

          expect(generator.next().value).toEqual(select(sagas.wizardFormValuesSelector));

          const formValues = {
            type: 'departure',
            immatriculation: 'HBABC',
            date: '2016-10-09',
            time: '16:00',
          };

          expect(generator.next(formValues).value).toEqual(select(sagas.authSelector));

          const auth = {
            email: 'pilot@example.com'
          }

          const expectedMovementForFirebase = {
            immatriculation: 'HBABC',
            dateTime: '2016-10-09T14:00:00.000Z',
            negativeTimestamp: -1476021600000,
            createdBy: 'pilot@example.com',
            createdBy_orderKey: 'pilot@example.com_8523978399999',
          };

          expect(generator.next(auth).value)
            .toEqual(call(remote.saveMovement, '/departures', undefined, expectedMovementForFirebase));

          const key = 'new-departure-key';

          expect(generator.next(key).value).toEqual(put(actions.saveMovementSuccess(key, formValues)));

          expect(generator.next().done).toEqual(true);
        });

        it('should preserve original createdBy when another user updates the movement', () => {
          const generator = sagas.saveMovement();

          expect(generator.next().value).toEqual(select(sagas.wizardFormValuesSelector));

          const formValues = {
            type: 'departure',
            key: 'existing-departure-key',
            immatriculation: 'HBABC',
            date: '2016-10-09',
            time: '16:00',
            createdBy: 'pilotA@example.com',
            createdBy_orderKey: 'pilotA@example.com_8523978399999',
          };

          expect(generator.next(formValues).value).toEqual(select(sagas.authSelector));

          const auth = {
            email: 'admin@example.com',
            admin: true
          }

          const effect = generator.next(auth).value;
          expect(effect).toEqual(
            call(remote.saveMovement, '/departures', 'existing-departure-key', {
              immatriculation: 'HBABC',
              dateTime: '2016-10-09T14:00:00.000Z',
              negativeTimestamp: -1476021600000,
              createdBy: 'pilotA@example.com',
              createdBy_orderKey: 'pilotA@example.com_8523978399999',
            })
          );

          const savedMovement = (effect as any).payload.args[2];
          expect(savedMovement.createdBy).toBe('pilotA@example.com');

          expect(generator.next('existing-departure-key').value)
            .toEqual(put(actions.saveMovementSuccess('existing-departure-key', formValues)));

          expect(generator.next().done).toEqual(true);
        });

        it('should recompute createdBy_orderKey from original author when the time changes', () => {
          const generator = sagas.saveMovement();

          expect(generator.next().value).toEqual(select(sagas.wizardFormValuesSelector));

          // Editor moved the departure to a different time, so the carried
          // createdBy_orderKey timestamp is now stale.
          const formValues = {
            type: 'departure',
            key: 'existing-departure-key',
            immatriculation: 'HBABC',
            date: '2016-10-09',
            time: '18:00',
            createdBy: 'pilotA@example.com',
            createdBy_orderKey: 'pilotA@example.com_8523978399999',
          };

          expect(generator.next(formValues).value).toEqual(select(sagas.authSelector));

          const auth = { email: 'admin@example.com', admin: true }

          const effect = generator.next(auth).value;
          const savedMovement = (effect as any).payload.args[2];
          expect(savedMovement.createdBy).toBe('pilotA@example.com');
          expect(savedMovement.createdBy_orderKey)
            .toBe(toOrderKey('pilotA@example.com', savedMovement.negativeTimestamp));
          // recomputed with the new timestamp, not the stale carried value
          expect(savedMovement.createdBy_orderKey).not.toBe('pilotA@example.com_8523978399999');

          expect(generator.next('existing-departure-key').value)
            .toEqual(put(actions.saveMovementSuccess('existing-departure-key', formValues)));
          expect(generator.next().done).toEqual(true);
        });

        it('should keep createdBy when the original author updates their own movement', () => {
          const generator = sagas.saveMovement();

          expect(generator.next().value).toEqual(select(sagas.wizardFormValuesSelector));

          const formValues = {
            type: 'departure',
            key: 'existing-departure-key',
            immatriculation: 'HBABC',
            date: '2016-10-09',
            time: '16:00',
            createdBy: 'pilotA@example.com',
            createdBy_orderKey: 'pilotA@example.com_8523978399999',
          };

          expect(generator.next(formValues).value).toEqual(select(sagas.authSelector));

          const auth = { email: 'pilotA@example.com' }

          const effect = generator.next(auth).value;
          const savedMovement = (effect as any).payload.args[2];
          expect(savedMovement.createdBy).toBe('pilotA@example.com');
          expect(savedMovement.createdBy_orderKey).toBe('pilotA@example.com_8523978399999');

          expect(generator.next('existing-departure-key').value)
            .toEqual(put(actions.saveMovementSuccess('existing-departure-key', formValues)));
          expect(generator.next().done).toEqual(true);
        });

        it('should preserve original createdBy when another user updates an arrival', () => {
          const generator = sagas.saveMovement();

          expect(generator.next().value).toEqual(select(sagas.wizardFormValuesSelector));

          const formValues = {
            type: 'arrival',
            key: 'existing-arrival-key',
            immatriculation: 'HBABC',
            date: '2016-10-09',
            time: '16:00',
            createdBy: 'pilotA@example.com',
            createdBy_orderKey: 'pilotA@example.com_8523978399999',
          };

          expect(generator.next(formValues).value).toEqual(select(sagas.authSelector));

          const auth = { email: 'admin@example.com', admin: true }

          const effect = generator.next(auth).value;
          expect(effect).toEqual(
            call(remote.saveMovement, '/arrivals', 'existing-arrival-key', {
              immatriculation: 'HBABC',
              dateTime: '2016-10-09T14:00:00.000Z',
              negativeTimestamp: -1476021600000,
              createdBy: 'pilotA@example.com',
              createdBy_orderKey: 'pilotA@example.com_8523978399999',
            })
          );

          expect(generator.next('existing-arrival-key').value)
            .toEqual(put(actions.saveMovementSuccess('existing-arrival-key', formValues)));
          expect(generator.next().done).toEqual(true);
        });

        it('should not set createdBy fields on create without an email (kiosk)', () => {
          const generator = sagas.saveMovement();

          expect(generator.next().value).toEqual(select(sagas.wizardFormValuesSelector));

          const formValues = {
            type: 'departure',
            immatriculation: 'HBABC',
            date: '2016-10-09',
            time: '16:00',
          };

          expect(generator.next(formValues).value).toEqual(select(sagas.authSelector));

          const auth = {}

          const effect = generator.next(auth).value;
          const savedMovement = (effect as any).payload.args[2];
          expect(savedMovement.createdBy).toBeUndefined();
          expect(savedMovement.createdBy_orderKey).toBeUndefined();
        });
      });

      describe('getProfileDefaultValues', () => {
        it('should return empty object if no auth', () => {
          const generator = sagas.getProfileDefaultValues();

          expect(generator.next().value).toEqual(select(sagas.authSelector));

          const next = generator.next(null);
          expect(next.value).toEqual({});
          expect(next.done).toEqual(true);
        });

        it('should return empty object if auth has no uid', () => {
          const generator = sagas.getProfileDefaultValues();

          expect(generator.next().value).toEqual(select(sagas.authSelector));

          const next = generator.next({});
          expect(next.value).toEqual({});
          expect(next.done).toEqual(true);
        });

        it('should return empty object if auth is guest', () => {
          const generator = sagas.getProfileDefaultValues();

          expect(generator.next().value).toEqual(select(sagas.authSelector));

          const next = generator.next({ uid: 'guest-uid', guest: true });
          expect(next.value).toEqual({});
          expect(next.done).toEqual(true);
        });

        it('should return empty object if auth is kiosk', () => {
          const generator = sagas.getProfileDefaultValues();

          expect(generator.next().value).toEqual(select(sagas.authSelector));

          const next = generator.next({ uid: 'kiosk-uid', kiosk: true });
          expect(next.value).toEqual({});
          expect(next.done).toEqual(true);
        });

        it('should load profile and return only movement-relevant fields', () => {
          const generator = sagas.getProfileDefaultValues();

          expect(generator.next().value).toEqual(select(sagas.authSelector));

          const auth = { uid: 'user-123' };
          expect(generator.next(auth).value).toEqual(call(getIdToken));
          expect(generator.next('token').value).toEqual(call(loadRemote, 'token'));

          const profileData = {
            memberNr: '42',
            email: 'john@example.com',
            firstname: 'John',
            lastname: 'Doe',
            phone: '+41791234567',
            immatriculation: 'HBABC',
            aircraftCategory: 'Motorflugzeug',
            aircraftType: 'C172',
            mtow: 1111,
            language: 'en',
          };
          const next = generator.next(profileData);
          expect(next.value).toEqual({
            memberNr: '42',
            email: 'john@example.com',
            firstname: 'John',
            lastname: 'Doe',
            phone: '+41791234567',
            immatriculation: 'HBABC',
            aircraftCategory: 'Motorflugzeug',
            aircraftType: 'C172',
            mtow: 1111,
          });
          expect(next.done).toEqual(true);
        });

        it('should not include fields absent from profile', () => {
          const generator = sagas.getProfileDefaultValues();

          expect(generator.next().value).toEqual(select(sagas.authSelector));

          const auth = { uid: 'user-123' };
          expect(generator.next(auth).value).toEqual(call(getIdToken));
          expect(generator.next('token').value).toEqual(call(loadRemote, 'token'));

          const next = generator.next({ firstname: 'John', language: 'en' });
          expect(next.value).toEqual({ firstname: 'John' });
          expect(next.done).toEqual(true);
        });

        it('should fall back to auth email when profile has no email', () => {
          const generator = sagas.getProfileDefaultValues();

          expect(generator.next().value).toEqual(select(sagas.authSelector));

          const auth = { uid: 'user-123', email: 'auth@example.com' };
          expect(generator.next(auth).value).toEqual(call(getIdToken));
          expect(generator.next('token').value).toEqual(call(loadRemote, 'token'));

          const next = generator.next({ firstname: 'John' });
          expect(next.value).toEqual({ firstname: 'John', email: 'auth@example.com' });
          expect(next.done).toEqual(true);
        });

        it('should prefer profile email over auth email', () => {
          const generator = sagas.getProfileDefaultValues();

          expect(generator.next().value).toEqual(select(sagas.authSelector));

          const auth = { uid: 'user-123', email: 'auth@example.com' };
          expect(generator.next(auth).value).toEqual(call(getIdToken));
          expect(generator.next('token').value).toEqual(call(loadRemote, 'token'));

          const next = generator.next({ email: 'profile@example.com' });
          expect(next.value).toEqual({ email: 'profile@example.com' });
          expect(next.done).toEqual(true);
        });

        it('should use the auth email when the profile answer is empty', () => {
          const generator = sagas.getProfileDefaultValues();

          expect(generator.next().value).toEqual(select(sagas.authSelector));

          const auth = { uid: 'user-123', email: 'auth@example.com' };
          expect(generator.next(auth).value).toEqual(call(getIdToken));
          expect(generator.next('token').value).toEqual(call(loadRemote, 'token'));

          const next = generator.next(null);
          expect(next.value).toEqual({ email: 'auth@example.com' });
          expect(next.done).toEqual(true);
        });

        describe('when the profile cannot be loaded', () => {
          let logError: jest.SpyInstance;

          beforeEach(() => {
            logError = jest.spyOn(log, 'error').mockImplementation(() => undefined);
          });

          afterEach(() => {
            logError.mockRestore();
          });

          it('should log the failure and fall back to the auth email', () => {
            const generator = sagas.getProfileDefaultValues();

            expect(generator.next().value).toEqual(select(sagas.authSelector));

            const auth = { uid: 'user-123', email: 'auth@example.com' };
            expect(generator.next(auth).value).toEqual(call(getIdToken));
            expect(generator.next('token').value).toEqual(call(loadRemote, 'token'));

            const failure = new Error('Failed to GET users/me/profile: 500');
            const next = generator.throw(failure);
            expect(next.value).toEqual({ email: 'auth@example.com' });
            expect(next.done).toEqual(true);
            expect(logError).toHaveBeenCalledTimes(1);
            expect(logError).toHaveBeenCalledWith('Failed to load the profile for the defaults', failure);
          });

          it('should log a failed token and request no profile', () => {
            const generator = sagas.getProfileDefaultValues();

            expect(generator.next().value).toEqual(select(sagas.authSelector));

            const auth = { uid: 'user-123' };
            expect(generator.next(auth).value).toEqual(call(getIdToken));

            const failure = new Error('No user signed in');
            const next = generator.throw(failure);
            expect(next.value).toEqual({});
            expect(next.done).toEqual(true);
            expect(logError).toHaveBeenCalledWith('Failed to load the profile for the defaults', failure);
          });
        });
      });

      describe('filterMovements', () => {
        it('should dispatch loadMovements if filter date changed', () => {
          const generator = sagas.filterMovements();

          expect(generator.next().value).toEqual(select(sagas.stateSelector));

          const state = {
            filter: {
              date: { start: '2017-05-01', end: '2017-05-31' }
            },
            previousFilter: {
              date: { start: '2017-04-01', end: '2017-04-30' }
            }
          };

          expect(generator.next(state).value).toEqual(put(actions.loadMovements(true)));
          expect(generator.next().done).toEqual(true);
        });

        it('should not dispatch loadMovements if filter date not changed', () => {
          const generator = sagas.filterMovements();

          expect(generator.next().value).toEqual(select(sagas.stateSelector));

          const state = {
            filter: {
              date: { start: '2017-05-01', end: '2017-05-31' }
            },
            previousFilter: {
              date: { start: '2017-05-01', end: '2017-05-31' }
            }
          };

          expect(generator.next(state).done).toEqual(true);
        });
      });

      describe('watchSaveMovement', () => {
        const state = {
          ui: {wizard: {values: {type: 'departure', immatriculation: 'HBABC', date: '2016-10-09', time: '16:00'}}},
          auth: {data: {email: 'pilot@example.com'}},
        };

        const flush = () => new Promise(resolve => setTimeout(resolve, 0));

        function startWatcher() {
          const channel = stdChannel();
          const dispatched: any[] = [];
          const task = runSaga({
            channel,
            dispatch: (action: any) => dispatched.push(action),
            getState: () => state,
          }, function* () {
            yield sagas.watchSaveMovement();
          });
          const dispatch = (action: any) => channel.put(action);
          return {task, dispatch, dispatched};
        }

        let resolveSave: (key: string) => void;

        beforeEach(() => {
          (remote.saveMovement as jest.Mock).mockReset();
          (remote.saveMovement as jest.Mock).mockImplementation(() => new Promise(resolve => {
            resolveSave = resolve;
          }));
        });

        afterEach(() => {
          (remote.movementWritesViaApi as jest.Mock).mockReset();
        });

        it('ignores a second save while one is running with movementWritesViaApi', async () => {
          (remote.movementWritesViaApi as jest.Mock).mockReturnValue(true);
          const {task, dispatch, dispatched} = startWatcher();

          dispatch(actions.saveMovement());
          dispatch(actions.saveMovement());
          expect(remote.saveMovement).toHaveBeenCalledTimes(1);

          resolveSave('new-key');
          await flush();
          expect(dispatched.filter(action => action.type === actions.SAVE_MOVEMENT_SUCCESS)).toHaveLength(1);

          dispatch(actions.saveMovement());
          expect(remote.saveMovement).toHaveBeenCalledTimes(2);
          task.cancel();
        });

        it('starts every save with the database', () => {
          (remote.movementWritesViaApi as jest.Mock).mockReturnValue(false);
          const {task, dispatch} = startWatcher();

          dispatch(actions.saveMovement());
          dispatch(actions.saveMovement());

          expect(remote.saveMovement).toHaveBeenCalledTimes(2);
          task.cancel();
        });
      });

      describe('saveMovementPaymentMethod', () => {
        it('should save movement payment method', () => {
          const key = 'dep-key-1';
          const paymentMethod = 'cash';
          const action = actions.saveMovementPaymentMethod('departure', key, paymentMethod);

          const generator = sagas.saveMovementPaymentMethod(action);

          expect(generator.next().value).toEqual(
            call(remote.saveMovement, '/departures', key, { paymentMethod })
          );
          expect(generator.next().done).toEqual(true);
        });

        it('should handle errors silently', () => {
          const key = 'dep-key-1';
          const paymentMethod = 'cash';
          const action = actions.saveMovementPaymentMethod('departure', key, paymentMethod);

          const generator = sagas.saveMovementPaymentMethod(action);

          expect(generator.next().value).toEqual(
            call(remote.saveMovement, '/departures', key, { paymentMethod })
          );

          const error = new Error('save failed');
          expect(generator.throw(error).done).toEqual(true);
        });
      });

      describe('saveMovement error path', () => {
        it('should put saveMovementFailed on error', () => {
          const generator = sagas.saveMovement();

          expect(generator.next().value).toEqual(select(sagas.wizardFormValuesSelector));

          const formValues = {
            type: 'departure',
            immatriculation: 'HBABC',
            date: '2016-10-09',
            time: '16:00',
          };

          expect(generator.next(formValues).value).toEqual(select(sagas.authSelector));

          const auth = { email: 'pilot@example.com' };

          expect(generator.next(auth).value).toMatchObject({ type: 'CALL' });

          const error = new Error('save failed');
          expect(generator.throw(error).value).toEqual(put(actions.saveMovementFailed(error)));

          expect(generator.next().done).toEqual(true);
        });
      });

      describe('loadMovement', () => {
        const ADMIN = {uid: 'admin-uid', email: 'admin@example.com', admin: true};
        const READ_ACCESS = {uid: 'reader-uid', email: 'reader@example.com', readAccess: true};
        const PILOT = {uid: 'pilot-uid', email: 'pilot@example.com'};
        const GUEST = {uid: 'guest', guest: true};

        afterEach(() => {
          delete (global as any).__CONF__;
        });

        it('should load a departure by key through the API and dispatch addMovementByKey', () => {
          const action = actions.loadMovement('departure-key', 'departure');
          const generator = sagas.loadMovement(action);

          expect(generator.next().value).toEqual(select(sagas.movementSelector, 'departure-key'));
          expect(generator.next(undefined).value).toEqual(
            call(remote.loadMovementByKey, 'departure', 'departure-key')
          );

          const expectedMovement = {
            immatriculation: 'HBABC',
            date: '2016-10-09',
            time: '16:00',
            key: 'departure-key',
            type: 'departure'
          };

          expect(generator.next({
            immatriculation: 'HBABC',
            dateTime: '2016-10-09T14:00:00.000Z',
          }).value).toEqual(
            put(actions.addMovementByKey(expectedMovement))
          );

          expect(generator.next().done).toEqual(true);
        });

        it('should load an arrival by key through the API and dispatch addMovementByKey', () => {
          const action = actions.loadMovement('arrival-key', 'arrival');
          const generator = sagas.loadMovement(action);

          expect(generator.next().value).toEqual(select(sagas.movementSelector, 'arrival-key'));
          expect(generator.next(undefined).value).toEqual(
            call(remote.loadMovementByKey, 'arrival', 'arrival-key')
          );

          expect(generator.next({
            immatriculation: 'HBKOF',
            dateTime: '2017-05-03T09:00:00.000Z',
          }).value).toEqual(put(actions.addMovementByKey({
            immatriculation: 'HBKOF',
            date: '2017-05-03',
            time: '11:00',
            key: 'arrival-key',
            type: 'arrival'
          })));

          expect(generator.next().done).toEqual(true);
        });

        // Whoever may read every movement learns that there is none (and
        // may create it); on shared access everybody may.
        it.each([
          ['an admin', ADMIN, {loginForm: 'email'}],
          ['a login with read access', READ_ACCESS, {loginForm: 'email'}],
          ['a pilot on shared access', PILOT, {loginForm: 'name'}],
          ['a guest on shared access', GUEST, undefined],
        ])('should mark the movement unavailable for %s when there is none', (label, auth, conf) => {
          if (conf !== undefined) {
            (global as any).__CONF__ = conf;
          }
          const action = actions.loadMovement('deleted-key', 'departure');
          const generator = sagas.loadMovement(action);

          expect(generator.next().value).toEqual(select(sagas.movementSelector, 'deleted-key'));
          expect(generator.next(undefined).value).toEqual(
            call(remote.loadMovementByKey, 'departure', 'deleted-key')
          );
          expect(generator.next(null).value).toEqual(select(sagas.authSelector));
          expect(generator.next(auth).value).toEqual(
            put(actions.movementByKeyUnavailable('deleted-key'))
          );
          expect(generator.next().done).toEqual(true);
        });

        // A pilot may not tell another's movement from none (the API answers
        // the same): it may exist, so never offer to create it.
        it.each([
          ['a pilot', PILOT],
          ['a guest', GUEST],
        ])('should mark the movement forbidden for %s on personal access when there is none', (label, auth) => {
          (global as any).__CONF__ = {loginForm: 'email'};
          const action = actions.loadMovement('foreign-key', 'arrival');
          const generator = sagas.loadMovement(action);

          expect(generator.next().value).toEqual(select(sagas.movementSelector, 'foreign-key'));
          expect(generator.next(undefined).value).toEqual(
            call(remote.loadMovementByKey, 'arrival', 'foreign-key')
          );
          expect(generator.next(null).value).toEqual(select(sagas.authSelector));
          expect(generator.next(auth).value).toEqual(
            put(actions.movementByKeyForbidden('foreign-key'))
          );
          expect(generator.next().done).toEqual(true);
        });

        it.each([
          ['a failed request', apiError(500, null)],
          ['a 404 without the API envelope', apiError(404, null)],
          ['a network error', new TypeError('Failed to fetch')],
        ])('should mark the movement forbidden and log on %s', (label, failure) => {
          const action = actions.loadMovement('foreign-key', 'arrival');
          const generator = sagas.loadMovement(action);

          expect(generator.next().value).toEqual(select(sagas.movementSelector, 'foreign-key'));
          expect(generator.next(undefined).value).toEqual(
            call(remote.loadMovementByKey, 'arrival', 'foreign-key')
          );

          expect(generator.throw(failure).value).toEqual(
            put(actions.movementByKeyForbidden('foreign-key'))
          );
          expect(generator.next().done).toEqual(true);
          expect(logError).toHaveBeenCalledWith('Failed to load movement', failure);
        });

        it('should throw for an unknown movement type', () => {
          const generator = sagas.loadMovement(actions.loadMovement('landing-key', 'landing'));

          expect(() => generator.next()).toThrow();
        });
      });

      // The associated movement under a list row is usually in the list
      // too (the paired departure or arrival of the page): it comes from the
      // state instead of one API call per expanded row, as the database read
      // used to answer from the list's cache.
      describe('loadMovement from the list', () => {
        const LISTED = {
          key: 'departure-key',
          type: 'departure',
          immatriculation: 'HBABC',
          date: '2016-10-09',
          time: '16:00',
          negativeTimestamp: -1476021600000,
        };

        const run = (items: any[], key: string, type: string) => {
          const dispatched: any[] = [];
          return runSaga({
            dispatch: (action: any) => dispatched.push(action),
            getState: () => ({
              movements: {data: new ImmutableItemsArray(items)},
              auth: {data: {uid: 'pilot-uid', email: 'pilot@example.com'}},
            }),
          }, sagas.loadMovement, actions.loadMovement(key, type)).toPromise().then(() => dispatched);
        };

        beforeEach(() => {
          (remote.loadMovementByKey as jest.Mock).mockReset();
        });

        it('should take the movement from the list without asking the API', async () => {
          const dispatched = await run([LISTED], 'departure-key', 'departure');

          expect(remote.loadMovementByKey).not.toHaveBeenCalled();
          expect(dispatched).toEqual([actions.addMovementByKey(LISTED)]);
        });

        it('should ask the API when the list holds another type under the key', async () => {
          (remote.loadMovementByKey as jest.Mock).mockResolvedValue({
            immatriculation: 'HBKOF',
            dateTime: '2016-10-09T14:00:00.000Z',
          });

          const dispatched = await run([{...LISTED, type: 'arrival'}], 'departure-key', 'departure');

          expect(remote.loadMovementByKey).toHaveBeenCalledWith('departure', 'departure-key');
          expect(dispatched).toEqual([actions.addMovementByKey({
            immatriculation: 'HBKOF',
            date: '2016-10-09',
            time: '16:00',
            key: 'departure-key',
            type: 'departure',
          })]);
        });

        it('should ask the API when the movement is not in the list', async () => {
          (remote.loadMovementByKey as jest.Mock).mockResolvedValue({
            immatriculation: 'HBKOF',
            dateTime: '2016-10-09T14:00:00.000Z',
          });

          await run([{...LISTED, key: 'other-key'}], 'departure-key', 'departure');

          expect(remote.loadMovementByKey).toHaveBeenCalledWith('departure', 'departure-key');
        });
      });

      describe('personalAccess', () => {
        afterEach(() => {
          delete (global as any).__CONF__;
        });

        it('is true only for the e-mail login', () => {
          expect(sagas.personalAccess()).toBe(false);
          (global as any).__CONF__ = {loginForm: 'email'};
          expect(sagas.personalAccess()).toBe(true);
          (global as any).__CONF__ = {loginForm: 'name'};
          expect(sagas.personalAccess()).toBe(false);
          (global as any).__CONF__ = {};
          expect(sagas.personalAccess()).toBe(false);
          (global as any).__CONF__ = null;
          expect(sagas.personalAccess()).toBe(false);
        });
      });

      describe('loadDeparturesAndArrivals', () => {
        it('should call loadDeparturesAndArrivalsFiltered when date filter is set', () => {
          const movements = {
            filter: { date: { start: '2017-05-01', end: '2017-05-31' } },
            data: new ImmutableItemsArray()
          };

          const generator = sagas.loadDeparturesAndArrivals(movements, false);

          expect(generator.next().value).toEqual(
            call(sagas.loadDeparturesAndArrivalsFiltered, movements)
          );

          expect(generator.next().done).toEqual(true);
        });

        it('should call loadLatestDeparturesAndArrivalsPaged when no date filter', () => {
          const movements = {
            filter: { date: { start: null, end: null } },
            data: new ImmutableItemsArray()
          };

          const generator = sagas.loadDeparturesAndArrivals(movements, false);

          expect(generator.next().value).toEqual(
            call(sagas.loadLatestDeparturesAndArrivalsPaged, movements, false)
          );

          expect(generator.next().done).toEqual(true);
        });
      });

      describe('loadDeparturesAndArrivalsFiltered', () => {
        it('should scope loadLimited to the user for a non-admin', () => {
          const movements = {
            filter: { date: { start: '2017-05-01', end: '2017-05-31' } }
          };

          const generator = sagas.loadDeparturesAndArrivalsFiltered(movements);

          const start = dates.negativeTimestampEndOfDay('2017-05-31');
          const end = dates.negativeTimestampStartOfDay('2017-05-01');

          expect(generator.next().value).toEqual(select(sagas.authSelector));

          const auth = { admin: false, readAccess: false, email: 'pilot@example.com' };
          expect(generator.next(auth).value).toEqual(
            call(remote.loadLimited, '/departures', start, null, end, 'pilot@example.com')
          );

          const departuresResult = { snapshot: {}, ref: {} };
          expect(generator.next(departuresResult).value).toEqual(
            call(remote.loadLimited, '/arrivals', start, null, end, 'pilot@example.com')
          );

          const arrivalsResult = { snapshot: {}, ref: {} };
          const result = generator.next(arrivalsResult);

          expect(result.value).toEqual({ departures: departuresResult, arrivals: arrivalsResult });
          expect(result.done).toEqual(true);
        });

        it('should not scope loadLimited for an admin / all-movements user', () => {
          const movements = {
            filter: { date: { start: '2017-05-01', end: '2017-05-31' } }
          };

          const generator = sagas.loadDeparturesAndArrivalsFiltered(movements);

          const start = dates.negativeTimestampEndOfDay('2017-05-31');
          const end = dates.negativeTimestampStartOfDay('2017-05-01');

          expect(generator.next().value).toEqual(select(sagas.authSelector));

          const auth = { admin: true, email: 'admin@example.com' };
          expect(generator.next(auth).value).toEqual(
            call(remote.loadLimited, '/departures', start, null, end, undefined)
          );
        });

        it('should not scope loadLimited for a shared-access user without an email (lspv)', () => {
          // Static logins have no Firebase email, so createdBy is
          // undefined and the unbounded query is used — shared-access projects
          // keep showing all movements.
          const movements = {
            filter: { date: { start: '2017-05-01', end: '2017-05-31' } }
          };

          const generator = sagas.loadDeparturesAndArrivalsFiltered(movements);

          const start = dates.negativeTimestampEndOfDay('2017-05-31');
          const end = dates.negativeTimestampStartOfDay('2017-05-01');

          expect(generator.next().value).toEqual(select(sagas.authSelector));

          const auth = { admin: false, readAccess: false };
          expect(generator.next(auth).value).toEqual(
            call(remote.loadLimited, '/departures', start, null, end, undefined)
          );
        });
      });

      describe('getReloadParams', () => {
        it('should return reload arrivals when departure is older', () => {
          const movements = {
            departures: {
              snapshot: new FakeFirebaseSnapshot(null, [
                new FakeFirebaseSnapshot('dep1', { negativeTimestamp: -1493791200000 }) // older (larger value)
              ])
            },
            arrivals: {
              snapshot: new FakeFirebaseSnapshot(null, [
                new FakeFirebaseSnapshot('arr1', { negativeTimestamp: -1493802000000 }) // newer (smaller value)
              ])
            }
          };

          const result = sagas.getReloadParams(movements);
          expect(result).toEqual({
            reloadType: 'arrivals',
            reloadEnd: -1493791200000
          });
        });

        it('should return reload departures when arrival is older', () => {
          const movements = {
            departures: {
              snapshot: new FakeFirebaseSnapshot(null, [
                new FakeFirebaseSnapshot('dep1', { negativeTimestamp: -1493802000000 }) // newer
              ])
            },
            arrivals: {
              snapshot: new FakeFirebaseSnapshot(null, [
                new FakeFirebaseSnapshot('arr1', { negativeTimestamp: -1493791200000 }) // older
              ])
            }
          };

          const result = sagas.getReloadParams(movements);
          expect(result).toEqual({
            reloadType: 'departures',
            reloadEnd: -1493791200000
          });
        });

        it('should return reload arrivals when only departures exist', () => {
          const movements = {
            departures: {
              snapshot: new FakeFirebaseSnapshot(null, [
                new FakeFirebaseSnapshot('dep1', { negativeTimestamp: -1493802000000 })
              ])
            },
            arrivals: {
              snapshot: new FakeFirebaseSnapshot(null, [])
            }
          };

          const result = sagas.getReloadParams(movements);
          expect(result).toEqual({
            reloadType: 'arrivals',
            reloadEnd: -1493802000000
          });
        });

        it('should return reload departures when only arrivals exist', () => {
          const movements = {
            departures: {
              snapshot: new FakeFirebaseSnapshot(null, [])
            },
            arrivals: {
              snapshot: new FakeFirebaseSnapshot(null, [
                new FakeFirebaseSnapshot('arr1', { negativeTimestamp: -1493802000000 })
              ])
            }
          };

          const result = sagas.getReloadParams(movements);
          expect(result).toEqual({
            reloadType: 'departures',
            reloadEnd: -1493802000000
          });
        });

        it('should return null when both collections are empty', () => {
          const movements = {
            departures: { snapshot: new FakeFirebaseSnapshot(null, []) },
            arrivals: { snapshot: new FakeFirebaseSnapshot(null, []) }
          };

          const result = sagas.getReloadParams(movements);
          expect(result).toBeNull();
        });
      });

      describe('addMovements', () => {
        it('should filter movements by auth.email for non-admin users', () => {
          const channel = { put: jest.fn() };

          const departuresSnapshot = new FakeFirebaseSnapshot(null, [
            new FakeFirebaseSnapshot('dep1', {
              immatriculation: 'HBABC',
              dateTime: '2017-05-03T09:00:00.000Z',
              negativeTimestamp: -1493802000000,
              createdBy: 'pilot@example.com'
            })
          ]);

          const arrivalsSnapshot = new FakeFirebaseSnapshot(null, [
            new FakeFirebaseSnapshot('arr1', {
              immatriculation: 'HBKOF',
              dateTime: '2017-05-03T10:00:00.000Z',
              negativeTimestamp: -1493798400000,
              createdBy: 'other@example.com'
            })
          ]);

          const existingMovements = new ImmutableItemsArray();
          const generator = sagas.addMovements(
            departuresSnapshot, arrivalsSnapshot, existingMovements, channel
          );

          expect(generator.next().value).toEqual(select(sagas.authSelector));

          const auth = { admin: false, email: 'pilot@example.com' };
          expect(generator.next(auth).value).toEqual(
            call(sagas.monitorAssociations, expect.anything(), existingMovements, channel)
          );

          expect(generator.next().done).toEqual(true);
          expect(channel.put).toHaveBeenCalledWith(
            expect.objectContaining({ type: 'SET_MOVEMENTS' })
          );
        });

        it('should include all movements for admin users', () => {
          const channel = { put: jest.fn() };

          const departuresSnapshot = new FakeFirebaseSnapshot(null, [
            new FakeFirebaseSnapshot('dep1', {
              immatriculation: 'HBABC',
              dateTime: '2017-05-03T09:00:00.000Z',
              negativeTimestamp: -1493802000000,
              createdBy: 'pilot@example.com'
            })
          ]);

          const arrivalsSnapshot = new FakeFirebaseSnapshot(null, []);

          const existingMovements = new ImmutableItemsArray();
          const generator = sagas.addMovements(
            departuresSnapshot, arrivalsSnapshot, existingMovements, channel
          );

          expect(generator.next().value).toEqual(select(sagas.authSelector));

          const auth = { admin: true, email: 'admin@example.com' };
          expect(generator.next(auth).value).toEqual(
            call(sagas.monitorAssociations, expect.anything(), existingMovements, channel)
          );

          expect(generator.next().done).toEqual(true);
        });

        it('should include other users movements for logins with read access', () => {
          const channel = { put: jest.fn() };

          const departuresSnapshot = new FakeFirebaseSnapshot(null, [
            new FakeFirebaseSnapshot('dep1', {
              immatriculation: 'HBABC',
              dateTime: '2017-05-03T09:00:00.000Z',
              negativeTimestamp: -1493802000000,
              createdBy: 'viewer@example.com'
            })
          ]);

          const arrivalsSnapshot = new FakeFirebaseSnapshot(null, [
            new FakeFirebaseSnapshot('arr1', {
              immatriculation: 'HBKOF',
              dateTime: '2017-05-03T10:00:00.000Z',
              negativeTimestamp: -1493798400000,
              createdBy: 'other@example.com'
            })
          ]);

          const existingMovements = new ImmutableItemsArray();
          const generator = sagas.addMovements(
            departuresSnapshot, arrivalsSnapshot, existingMovements, channel
          );

          expect(generator.next().value).toEqual(select(sagas.authSelector));

          const auth = { admin: false, readAccess: true, email: 'viewer@example.com' };
          expect(generator.next(auth).value).toEqual(
            call(sagas.monitorAssociations, expect.anything(), existingMovements, channel)
          );

          generator.next();
          const setMovementsAction = channel.put.mock.calls[0][0];
          expect(setMovementsAction.payload.movements.array).toHaveLength(2);
        });
      });

      describe('monitorAssociations', () => {
        beforeEach(() => {
          (addMovementAssociationListener as jest.Mock).mockClear();
          (removeMovementAssociationListener as jest.Mock).mockClear();
        });

        it('should add listeners for new movements and remove for deleted', () => {
          const channel = { put: jest.fn() };

          const existingMovement = { key: 'dep1', type: 'departure' };
          const newMovement = { key: 'dep2', type: 'departure' };

          const oldMovements = new ImmutableItemsArray([existingMovement]);
          const newMovements = new ImmutableItemsArray([newMovement]);

          const generator = sagas.monitorAssociations(newMovements, oldMovements, channel);

          expect(generator.next().done).toEqual(true);

          expect(addMovementAssociationListener).toHaveBeenCalledWith(
            'departure', 'dep2', expect.any(Function)
          );
          expect(removeMovementAssociationListener).toHaveBeenCalledWith('departure', 'dep1');
        });
      });

      describe('movementAdded', () => {
        it('should call addMovementToState', () => {
          const channel = { put: jest.fn() };
          const snapshot = new FakeFirebaseSnapshot('dep1', {
            immatriculation: 'HBABC',
            dateTime: '2017-05-03T09:00:00.000Z',
            negativeTimestamp: -1493802000000
          });
          const action = actions.movementAdded(snapshot, 'departure');

          const generator = sagas.movementAdded(channel, action);

          expect(generator.next().value).toEqual(select(sagas.stateSelector));

          const state = { data: new ImmutableItemsArray() };

          expect(generator.next(state).value).toEqual(
            call(sagas.addMovementToState, snapshot, 'departure', state, channel, true)
          );

          expect(generator.next().done).toEqual(true);
        });
      });

      describe('movementChanged', () => {
        it('should remove then add the movement', () => {
          const channel = { put: jest.fn() };
          const snapshot = new FakeFirebaseSnapshot('dep1', {
            immatriculation: 'HBABC',
            dateTime: '2017-05-03T09:00:00.000Z',
            negativeTimestamp: -1493802000000
          });
          const action = actions.movementChanged(snapshot, 'departure');

          const generator = sagas.movementChanged(channel, action);

          expect(generator.next().value).toEqual(
            call(sagas.removeMovementFromState, snapshot, channel)
          );

          const currentState = { data: new ImmutableItemsArray() };

          expect(generator.next(currentState).value).toEqual(
            call(sagas.addMovementToState, snapshot, 'departure', currentState, channel, false)
          );

          expect(generator.next().done).toEqual(true);
        });
      });

      describe('movementDeleted', () => {
        it('should call removeMovementFromState', () => {
          const channel = { put: jest.fn() };
          const snapshot = new FakeFirebaseSnapshot('dep1', {});
          const action = actions.movementDeleted(snapshot, 'departure');

          const generator = sagas.movementDeleted(channel, action);

          expect(generator.next().value).toEqual(
            call(sagas.removeMovementFromState, snapshot, channel)
          );

          expect(generator.next().done).toEqual(true);
        });
      });

      describe('removeMovementFromState', () => {
        it('should return early with current data if movement not found', () => {
          const channel = { put: jest.fn() };
          const snapshot = new FakeFirebaseSnapshot('dep-not-found', {});

          const existingData = new ImmutableItemsArray([]);
          const generator = sagas.removeMovementFromState(snapshot, channel);

          expect(generator.next().value).toEqual(select(sagas.stateSelector));

          const state = { data: existingData };
          const result = generator.next(state);

          expect(result.value).toEqual({ data: existingData });
          expect(result.done).toEqual(true);
          expect(channel.put).not.toHaveBeenCalled();
        });

        it('should remove movement and put setMovements', () => {
          const channel = { put: jest.fn() };
          const movement = {
            key: 'dep1',
            type: 'departure',
            immatriculation: 'HBABC',
            date: '2017-05-03',
            time: '09:00'
          };

          const existingData = new ImmutableItemsArray([movement]);
          const snapshot = new FakeFirebaseSnapshot('dep1', {});

          const generator = sagas.removeMovementFromState(snapshot, channel);

          expect(generator.next().value).toEqual(select(sagas.stateSelector));

          const state = { data: existingData };
          expect(generator.next(state).value).toEqual(
            call(removeMovementAssociationListener, 'departure', 'dep1')
          );

          expect(generator.next().done).toEqual(true);
          expect(channel.put).toHaveBeenCalledWith(
            expect.objectContaining({ type: 'SET_MOVEMENTS' })
          );
        });
      });

      describe('addMovementToState', () => {
        beforeEach(() => {
          (addMovementAssociationListener as jest.Mock).mockClear();
        });

        it('should not add movement if it already exists in state', () => {
          const channel = { put: jest.fn() };
          const existingMovement = {
            key: 'dep1',
            type: 'departure',
            immatriculation: 'HBABC',
            date: '2017-05-03',
            time: '09:00'
          };
          const existingData = new ImmutableItemsArray([existingMovement]);
          const snapshot = new FakeFirebaseSnapshot('dep1', {
            immatriculation: 'HBABC',
            dateTime: '2017-05-03T09:00:00.000Z',
            negativeTimestamp: -1493802000000
          });

          const generator = sagas.addMovementToState(
            snapshot, 'departure', { data: existingData }, channel
          );

          expect(generator.next().done).toEqual(true);
          expect(channel.put).not.toHaveBeenCalled();
        });

        it('should not add movement if user email does not match createdBy', () => {
          const channel = { put: jest.fn() };
          const existingData = new ImmutableItemsArray([]);
          const snapshot = new FakeFirebaseSnapshot('dep1', {
            immatriculation: 'HBABC',
            dateTime: '2017-05-03T09:00:00.000Z',
            negativeTimestamp: -1493802000000,
            createdBy: 'other@example.com'
          });

          const generator = sagas.addMovementToState(
            snapshot, 'departure', { data: existingData }, channel
          );

          expect(generator.next().value).toEqual(select(sagas.authSelector));

          const auth = { admin: false, email: 'pilot@example.com' };
          expect(generator.next(auth).done).toEqual(true);
          expect(channel.put).not.toHaveBeenCalled();
        });

        it('should add other users movement for logins with read access', () => {
          const channel = { put: jest.fn() };
          const existingData = new ImmutableItemsArray([]);
          const snapshot = new FakeFirebaseSnapshot('dep1', {
            immatriculation: 'HBABC',
            dateTime: '2017-05-03T09:00:00.000Z',
            negativeTimestamp: -1493802000000,
            createdBy: 'other@example.com'
          });

          const generator = sagas.addMovementToState(
            snapshot, 'departure', { data: existingData }, channel
          );

          expect(generator.next().value).toEqual(select(sagas.authSelector));

          const auth = { admin: false, readAccess: true, email: 'viewer@example.com' };
          expect(generator.next(auth).value).toEqual(
            call(sagas.monitorAssociation, expect.anything(), channel)
          );

          generator.next();
          expect(channel.put).toHaveBeenCalledWith(
            expect.objectContaining({ type: 'SET_MOVEMENTS' })
          );
        });

        it('should call monitorAssociation and set movements when movement is new and not last element', () => {
          const channel = { put: jest.fn() };
          const recentMovement = {
            key: 'dep1', type: 'departure', immatriculation: 'HBAAA',
            date: '2022-01-01', time: '10:00'
          };
          const oldMovement = {
            key: 'dep3', type: 'departure', immatriculation: 'HBAAA',
            date: '2000-01-01', time: '10:00'
          };
          const existingData = new ImmutableItemsArray([recentMovement, oldMovement]);
          const snapshotVal = {
            immatriculation: 'HBABC',
            dateTime: '2011-01-01T10:00:00.000Z',
            negativeTimestamp: -1293879600000
          };
          const snapshot = new FakeFirebaseSnapshot('dep2', snapshotVal);

          const generator = sagas.addMovementToState(
            snapshot, 'departure', { data: existingData }, channel
          );

          expect(generator.next().value).toEqual(select(sagas.authSelector));

          const auth = { admin: true };
          const expectedMovement = {
            ...firebaseToLocal(snapshotVal as any),
            key: 'dep2',
            type: 'departure'
          } as any;
          const expectedNewData = existingData.insert(expectedMovement, compareDescending);

          expect(generator.next(auth).value).toEqual(
            call(sagas.monitorAssociation, expectedMovement, channel)
          );

          generator.next();
          expect(channel.put).toHaveBeenCalledWith(actions.setMovements(expectedNewData));
        });

        it('should skip and not call monitorAssociation when movement ends up as last element (fill-in guard)', () => {
          const channel = { put: jest.fn() };
          const recentMovement = {
            key: 'dep1', type: 'departure', immatriculation: 'HBAAA',
            date: '2022-01-01', time: '10:00'
          };
          const existingData = new ImmutableItemsArray([recentMovement]);
          const snapshot = new FakeFirebaseSnapshot('dep2', {
            immatriculation: 'HBABC',
            dateTime: '2000-01-01T00:00:00.000Z',
            negativeTimestamp: -946684800000
          });

          const generator = sagas.addMovementToState(
            snapshot, 'departure', { data: existingData }, channel, true
          );

          expect(generator.next().value).toEqual(select(sagas.authSelector));

          const auth = { admin: true };
          expect(generator.next(auth).done).toEqual(true);
          expect(channel.put).not.toHaveBeenCalled();
        });
      });

      describe('createDelegate', () => {
        it('returns a function that calls channel.put with action result', () => {
          const channel = { put: jest.fn() };
          const action = jest.fn().mockReturnValue({ type: 'SOME_ACTION' });
          const snapshot = { key: 'snap1' };

          const delegate = sagas.createDelegate(channel, action, 'departure');
          delegate(snapshot);

          expect(action).toHaveBeenCalledWith(snapshot, 'departure');
          expect(channel.put).toHaveBeenCalledWith({ type: 'SOME_ACTION' });
        });
      });

      describe('monitorAssociation', () => {
        beforeEach(() => {
          (addMovementAssociationListener as jest.Mock).mockClear();
        });

        it('calls addMovementAssociationListener with correct args and invokes callback', () => {
          const channel = { put: jest.fn() };
          const movement = { type: 'departure', key: 'dep1' };

          sagas.monitorAssociation(movement, channel);

          expect(addMovementAssociationListener).toHaveBeenCalledWith(
            'departure',
            'dep1',
            expect.any(Function)
          );

          const callback = (addMovementAssociationListener as jest.Mock).mock.calls[0][2];
          const assocVal = { type: 'arrival', key: 'arr1' };
          callback({ val: () => assocVal });

          expect(channel.put).toHaveBeenCalledWith(
            actions.setAssociatedMovement('departure', 'dep1', assocVal)
          );
        });
      });

      describe('loadMovements error path', () => {
        it('should call channel.put with loadMovementsFailure on error', () => {
          const channel = { put: jest.fn() };
          const action = actions.loadMovements(false);
          const generator = sagas.loadMovements(channel, action);

          expect(generator.next().value).toEqual(select(sagas.stateSelector));

          const error = new Error('load failed');
          generator.throw(error);

          expect(channel.put).toHaveBeenCalledWith(actions.loadMovementsFailure());
        });
      });

      describe('getDefaultValuesFromDeparture with circuits route', () => {
        it('should set arrivalRoute to circuits when departure has circuits route', () => {
          const generator = sagas.getDefaultValuesFromDeparture('departure-key');

          expect(generator.next().value).toEqual(
            call(sagas.loadSourceMovement, 'departure', 'departure-key')
          );

          const departure = {
            key: 'departure-key',
            type: 'departure',
            immatriculation: 'HBKOF',
            date: '2016-10-09',
            time: '16:00',
            aircraftType: 'DR40',
            mtow: 1000,
            departureRoute: 'circuits'
          };

          expect(generator.next(departure).value).toEqual(
            call(sagas.getArrivalDefaultValues)
          );

          const initialValues = {
            type: 'arrival',
            date: dates.localDate(),
            time: dates.localTimeRounded(15, 'down'),
          };

          const result = generator.next(initialValues);

          expect(result.value.arrivalRoute).toEqual('circuits');
          expect(result.done).toEqual(true);
        });
      });

      describe('teardownOnAuthLost', () => {
        it('should unsubscribe listeners when auth data is lost', () => {
          const unsubDeparture = jest.fn();

          (onChildAdded as jest.Mock).mockReturnValue(unsubDeparture);
          (onChildChanged as jest.Mock).mockReturnValue(unsubDeparture);
          (onChildRemoved as jest.Mock).mockReturnValue(unsubDeparture);

          const channel = { put: jest.fn() };
          const eventActions = {
            added: jest.fn(),
            changed: jest.fn(),
            removed: jest.fn(),
          };

          const setupGen = sagas.monitorRef('ref1', channel, 'departure', eventActions);
          setupGen.next();

          const action = { payload: { authData: null } };
          const generator = sagas.teardownOnAuthLost(action);
          generator.next();

          expect(unsubDeparture).toHaveBeenCalled();
          expect(removeAllAssociationListeners).toHaveBeenCalled();
        });

        it('should not unsubscribe when auth data is present', () => {
          (removeAllAssociationListeners as jest.Mock).mockClear();

          const action = { payload: { authData: { uid: '123', admin: true } } };
          const generator = sagas.teardownOnAuthLost(action);
          generator.next();

          expect(removeAllAssociationListeners).not.toHaveBeenCalled();
        });
      });
    });
  });
});
