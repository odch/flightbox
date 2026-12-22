import {combineReducers, createStore} from 'redux';
import {call, cancelled, put, select, takeLatest} from 'redux-saga/effects';
import {runSaga, stdChannel} from 'redux-saga';
import dates from '../../util/dates';
import ImmutableItemsArray from '../../util/ImmutableItemsArray';
import * as actions from './actions';
import * as sagas from './sagas';
import * as remote from './remote';
import {toOrderKey} from './pagination';
import authReducer from '../auth'
import {firebaseAuthenticationEvent} from '../auth/actions'
import profileReducer, {loadRemote} from '../profile'
import {profileLoaded} from '../profile/actions'
import * as profileRemote from '../profile/remote'
import {compareDescending, firebaseToLocal} from '../../util/movements'
import {history} from '../../history'
import * as firebase from '../../util/firebase'
import {getIdToken} from '../../util/firebase'
import * as log from '../../util/log'
import {AppApiError} from '../../util/appApi'
import * as uiActions from '../ui/movements/actions'
import {error as logError} from '../../util/log'

jest.mock('./remote');
jest.mock('../../util/log', () => ({error: jest.fn()}));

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

          expect(generator.next(null).value).toEqual(call(remote.loadMovementByKey, 'arrival', 'arrival-key'));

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
            .toEqual(call(remote.loadMovementByKey, 'arrival', 'arrival-key'));
        });

        it('should read the movement through the API when the saved movement is of another type', () => {
          const generator = sagas.loadSourceMovement('arrival', 'arrival-key');

          generator.next();

          expect(generator.next({...cached, type: 'departure'}).value)
            .toEqual(call(remote.loadMovementByKey, 'arrival', 'arrival-key'));
        });

        it('should return null when there is none the user may read', () => {
          const generator = sagas.loadSourceMovement('departure', 'departure-key');

          generator.next();
          expect(generator.next(null).value).toEqual(call(remote.loadMovementByKey, 'departure', 'departure-key'));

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
          expect(generator.next(null).value).toEqual(call(remote.loadMovementByKey, 'arrival', 'arrival-key'));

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
          expect(generator.next(null).value).toEqual(call(remote.loadMovementByKey, 'arrival', 'arrival-key'));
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

      describe('deleteMovement', () => {
        const successAction = () => ({
          type: 'SUCCESS'
        });
        const action = actions.deleteMovement('departure', 'movement-key', successAction);

        it('should delete the movement through the API, remove it from the state and call the success action', () => {
          const generator = sagas.deleteMovement(action);

          expect(generator.next().value)
            .toEqual(call(remote.deleteMovementByKey, 'departure', 'movement-key'));
          expect(generator.next({}).value)
            .toEqual(call(sagas.removeListedMovement, 'movement-key'));
          // The row goes at once; the window is read again right away, as
          // others may have changed it too.
          expect(generator.next().value).toEqual(put(actions.refreshMovements()));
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
          const generator = sagas.deleteMovement(action);

          generator.next();
          expect(generator.next({}).value)
            .toEqual(call(sagas.removeListedMovement, 'movement-key'));
          // The row goes at once; the window is read again right away, as
          // others may have changed it too.
          expect(generator.next().value).toEqual(put(actions.refreshMovements()));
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
          const generator = sagas.deleteMovement(actions.deleteMovement('arrival', 'arrival-key', successAction));

          expect(generator.next().value)
            .toEqual(call(remote.deleteMovementByKey, 'arrival', 'arrival-key'));
        });

        it('should treat a movement that is gone (404 not-found) as deleted', () => {
          const generator = sagas.deleteMovement(action);

          generator.next();

          expect(generator.throw(apiError(404, 'not-found')).value)
            .toEqual(call(sagas.removeListedMovement, 'movement-key'));
          expect(generator.next().value).toEqual(put(actions.refreshMovements()));
          expect(generator.next().value).toEqual(put(uiActions.deleteMovementSucceeded('movement-key')));
          expect(generator.next().value).toEqual(select(sagas.deleteConfirmationKeySelector));
          expect(generator.next('movement-key').value).toEqual(put(successAction()));
          expect(generator.next().value).toEqual(cancelled());
          expect(generator.next(false).done).toEqual(true);
          expect(logError).not.toHaveBeenCalled();
        });

        it('should report a locked movement and keep it', () => {
          const failure = apiError(409, 'movement-locked');
          const generator = sagas.deleteMovement(action);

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
          const generator = sagas.deleteMovement(action);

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
          const generator = sagas.deleteMovement(action);

          generator.next();

          expect(generator.throw(failure).value).toEqual(put(uiActions.deleteMovementFailed('movement-key', 'failed')));
          expect(generator.next().value).toEqual(cancelled());
          expect(generator.next(false).done).toEqual(true);
        });

        // A restart of the movements root saga (another watcher threw)
        // cancels the running delete: its mark must not stay, or the
        // dialog of this movement keeps the spinner and takes no click.
        it('should end the delete as failed when it is cancelled during the request', () => {
          const generator = sagas.deleteMovement(action);

          expect(generator.next().value)
            .toEqual(call(remote.deleteMovementByKey, 'departure', 'movement-key'));
          expect(generator.return(undefined).value).toEqual(cancelled());
          expect(generator.next(true).value)
            .toEqual(put(uiActions.deleteMovementFailed('movement-key', 'failed')));
          expect(generator.next().done).toEqual(true);
        });

        // Failures neither remove the row nor ask for a refresh.
        it('should neither remove the row nor refresh when the delete is refused', () => {
          const generator = sagas.deleteMovement(action);

          generator.next();
          expect(generator.throw(apiError(403, 'not-owner')).value)
            .toEqual(put(uiActions.deleteMovementFailed('movement-key', 'failed')));
          expect(generator.next().value).toEqual(cancelled());
          expect(generator.next(false).done).toEqual(true);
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
        it('should load the movement through the API and init the movement edit wizard', () => {
          const action = actions.editMovement('departure', 'departure-key');

          const generator = sagas.editMovement(action);

          expect(generator.next().value).toEqual(put(actions.startInitializeWizard()));

          expect(generator.next().value).toEqual(call(remote.loadMovementByKey, 'departure', 'departure-key'));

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

          expect(generator.next().value).toEqual(call(remote.loadMovementByKey, 'arrival', 'arrival-key'));
        });

        it('should navigate back when there is none the user may read', () => {
          const action = actions.editMovement('departure', 'deleted-key');

          const generator = sagas.editMovement(action);

          expect(generator.next().value).toEqual(put(actions.startInitializeWizard()));

          expect(generator.next().value).toEqual(call(remote.loadMovementByKey, 'departure', 'deleted-key'));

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

          expect(generator.next().value).toEqual(call(remote.loadMovementByKey, 'departure', 'foreign-key'));

          const pushSpy = jest.spyOn(history, 'push').mockImplementation(() => {});
          const result = generator.throw(failure);

          expect(pushSpy).toHaveBeenCalledWith('/');
          expect(result.done).toEqual(true);
          expect(logError).toHaveBeenCalledWith('Failed to load movement', failure);
          pushSpy.mockRestore();
        });
      });

      // Rows of the list may be list views of others (masked contact data,
      // no createdBy, no fees or payment method): they must never fill a
      // form that is saved. Edit and prefill always load the full record.
      describe('the list rows never fill a form', () => {
        const LIST_VIEW = {
          key: 'arrival-key',
          type: 'arrival',
          immatriculation: 'HBKOF',
          date: '2016-10-09',
          time: '16:00',
          email: 't**t@e*****e.com',
          phone: '********00',
          paymentMethod: {},
        };
        const STORED = {
          dateTime: '2016-10-09T14:00:00.000Z',
          immatriculation: 'HBKOF',
          email: 'test@example.com',
          phone: '0790000000',
          createdBy: 'test@example.com',
          landingFeeTotal: 20,
          paymentMethod: {method: 'invoice', invoiceRecipientName: 'Club'},
        };
        const FULL = {
          key: 'arrival-key',
          type: 'arrival',
          immatriculation: 'HBKOF',
          date: '2016-10-09',
          time: '16:00',
          email: 'test@example.com',
          phone: '0790000000',
          createdBy: 'test@example.com',
          landingFeeTotal: 20,
          paymentMethod: {method: 'invoice', invoiceRecipientName: 'Club'},
        };

        const io = (dispatched: any[]) => ({
          dispatch: (action: any) => dispatched.push(action),
          getState: () => ({movements: {data: new ImmutableItemsArray([LIST_VIEW]), lastSaved: null}}),
        });

        beforeEach(() => {
          (remote.loadMovementByKey as jest.Mock).mockReset();
          (remote.loadMovementByKey as jest.Mock).mockResolvedValue(STORED);
        });

        // ArrivalPaymentPage dispatches exactly editMovement('arrival', key)
        // (ArrivalPaymentPage.spec.tsx).
        it('gives the arrival payment page the full record although the row is listed', async () => {
          const dispatched: any[] = [];

          await runSaga(io(dispatched), sagas.editMovement, actions.editMovement('arrival', 'arrival-key')).toPromise();

          expect(remote.loadMovementByKey).toHaveBeenCalledTimes(1);
          expect(remote.loadMovementByKey).toHaveBeenCalledWith('arrival', 'arrival-key');
          expect(dispatched).toEqual([
            actions.startInitializeWizard(),
            actions.wizardInitialized(FULL),
          ]);
        });

        it('loads the movement to prefill from through the API although it is listed', async () => {
          const result = await runSaga(io([]), sagas.loadSourceMovement, 'arrival', 'arrival-key').toPromise();

          expect(remote.loadMovementByKey).toHaveBeenCalledWith('arrival', 'arrival-key');
          expect(result).toEqual(FULL);
        });

        it('sends the user home when the listed movement cannot be read in full', async () => {
          (remote.loadMovementByKey as jest.Mock).mockResolvedValue(null);
          const pushSpy = jest.spyOn(history, 'push').mockImplementation(() => {});
          const dispatched: any[] = [];

          await runSaga(io(dispatched), sagas.editMovement, actions.editMovement('arrival', 'arrival-key')).toPromise();

          expect(pushSpy).toHaveBeenCalledWith('/');
          expect(dispatched).toEqual([actions.startInitializeWizard()]);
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
        // After the auth the save reads the wizard's session, and again after
        // the request: its outcome goes only to the wizard that started it.
        // `value` answers the step before; the session stays the same (1).
        const sameSession = (generator: any, value: unknown) => {
          expect(generator.next(value).value).toEqual(select(sagas.wizardSessionSelector));
          return generator.next(1).value;
        };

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

          expect(sameSession(generator, auth))
            .toEqual(call(remote.saveMovement, '/departures', undefined, expectedMovementForFirebase));

          const key = 'new-departure-key';

          expect(sameSession(generator, key)).toEqual(put(actions.saveMovementSuccess(key, formValues)));

          expect(generator.next().value).toEqual(put(actions.refreshMovements()));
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

          const effect = sameSession(generator, auth);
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

          expect(sameSession(generator, 'existing-departure-key'))
            .toEqual(put(actions.saveMovementSuccess('existing-departure-key', formValues)));

          expect(generator.next().value).toEqual(put(actions.refreshMovements()));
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

          const effect = sameSession(generator, auth);
          const savedMovement = (effect as any).payload.args[2];
          expect(savedMovement.createdBy).toBe('pilotA@example.com');
          expect(savedMovement.createdBy_orderKey)
            .toBe(toOrderKey('pilotA@example.com', savedMovement.negativeTimestamp));
          // recomputed with the new timestamp, not the stale carried value
          expect(savedMovement.createdBy_orderKey).not.toBe('pilotA@example.com_8523978399999');

          expect(sameSession(generator, 'existing-departure-key'))
            .toEqual(put(actions.saveMovementSuccess('existing-departure-key', formValues)));
          expect(generator.next().value).toEqual(put(actions.refreshMovements()));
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

          const effect = sameSession(generator, auth);
          const savedMovement = (effect as any).payload.args[2];
          expect(savedMovement.createdBy).toBe('pilotA@example.com');
          expect(savedMovement.createdBy_orderKey).toBe('pilotA@example.com_8523978399999');

          expect(sameSession(generator, 'existing-departure-key'))
            .toEqual(put(actions.saveMovementSuccess('existing-departure-key', formValues)));
          expect(generator.next().value).toEqual(put(actions.refreshMovements()));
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

          const effect = sameSession(generator, auth);
          expect(effect).toEqual(
            call(remote.saveMovement, '/arrivals', 'existing-arrival-key', {
              immatriculation: 'HBABC',
              dateTime: '2016-10-09T14:00:00.000Z',
              negativeTimestamp: -1476021600000,
              createdBy: 'pilotA@example.com',
              createdBy_orderKey: 'pilotA@example.com_8523978399999',
            })
          );

          expect(sameSession(generator, 'existing-arrival-key'))
            .toEqual(put(actions.saveMovementSuccess('existing-arrival-key', formValues)));
          expect(generator.next().value).toEqual(put(actions.refreshMovements()));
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

          const effect = sameSession(generator, auth);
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

        // The page loads the profile once; the pilot app may link it while
        // the tab stays open. The save prompt after the movement decides by
        // the profile in the store (SaveProfilePrompt): with the one from
        // before, it would save the aircraft here, and the pilot app's next
        // change would remove it. Run with the real reducers.
        describe('with the profile the page loaded before', () => {
          const AUTH = {uid: 'user-123', email: 'auth@example.com', guest: false, kiosk: false};
          const NAME = {firstname: 'John', lastname: 'Doe'};

          beforeEach(() => {
            (global as any).__CENTRAL_SIGN_IN__ = {profileUrl: 'https://app.example.com/flightbox/profile'};
            jest.spyOn(firebase, 'getIdToken').mockResolvedValue('token');
          });

          afterEach(() => {
            delete (global as any).__CENTRAL_SIGN_IN__;
            jest.restoreAllMocks();
          });

          const run = async (loaded: Record<string, unknown>, answer: Record<string, unknown>) => {
            jest.spyOn(profileRemote, 'load').mockResolvedValue(answer);
            const store = createStore(combineReducers({auth: authReducer, profile: profileReducer}));
            store.dispatch(firebaseAuthenticationEvent(AUTH));
            store.dispatch(profileLoaded(loaded, AUTH.uid));
            const defaults = await runSaga(store, sagas.getProfileDefaultValues).toPromise();
            return {defaults, shown: store.getState().profile.profile};
          };

          it('should replace it by one linked to the pilot app since, with the same defaults', async () => {
            const linked = {...NAME, centralProfileSyncedAt: '2026-12-13T10:00:00.000Z'};

            expect(await run({...NAME, aircrafts: []}, linked)).toEqual({
              defaults: {...NAME, email: AUTH.email},
              shown: {...linked, aircrafts: []},
            });
          });

          // Such a profile is changed on this page, whose request queue keeps
          // the answers in order: this one may be older than the one shown.
          it('should leave it where the pilot app does not keep the profile', async () => {
            const loaded = {...NAME, aircrafts: [{immatriculation: 'HBABC'}]};

            expect((await run(loaded, NAME)).shown).toEqual(loaded);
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
        const VALUES_A = {type: 'departure', immatriculation: 'HBABC', date: '2016-10-09', time: '16:00'};
        const VALUES_B = {type: 'arrival', immatriculation: 'HBXYZ', date: '2016-10-09', time: '17:00'};
        let state: any;

        const flush = () => new Promise(resolve => setTimeout(resolve, 0));

        function startWatcher() {
          const channel = stdChannel();
          const dispatched: any[] = [];
          const task = runSaga({
            channel,
            dispatch: (action: any) => dispatched.push(action),
            getState: () => state,
          }, function* () {
            yield call(sagas.watchSaveMovement);
          });
          const dispatch = (action: any) => channel.put(action);
          const ofType = (type: string) => dispatched.filter(action => action.type === type);
          return {task, dispatch, dispatched, ofType};
        }

        // One settler per call of remote.saveMovement, in call order.
        let saves: {resolve: (key: string) => void, reject: (e: unknown) => void}[];

        beforeEach(() => {
          state = {
            ui: {wizard: {values: VALUES_A, session: 1}},
            auth: {data: {email: 'pilot@example.com'}},
          };
          saves = [];
          (remote.saveMovement as jest.Mock).mockReset();
          (remote.saveMovement as jest.Mock).mockImplementation(() => new Promise((resolve, reject) => {
            saves.push({resolve, reject});
          }));
          jest.spyOn(console, 'error').mockImplementation(() => undefined);
        });

        afterEach(() => {
          (console.error as jest.Mock).mockRestore();
        });

        it('ignores a second save of the same wizard while one is running and accepts the next one after it', async () => {
          const {task, dispatch, ofType} = startWatcher();

          dispatch(actions.saveMovement());
          dispatch(actions.saveMovement());
          await flush();
          expect(remote.saveMovement).toHaveBeenCalledTimes(1);

          saves[0].resolve('new-key');
          await flush();
          expect(ofType(actions.SAVE_MOVEMENT_SUCCESS)).toEqual([actions.saveMovementSuccess('new-key', VALUES_A)]);

          dispatch(actions.saveMovement());
          await flush();
          expect(remote.saveMovement).toHaveBeenCalledTimes(2);
          task.cancel();
        });

        it('starts a new save after a failed one (retry)', async () => {
          const {task, dispatch, ofType} = startWatcher();
          const failure = new Error('Network error');

          dispatch(actions.saveMovement());
          await flush();
          saves[0].reject(failure);
          await flush();
          expect(ofType(actions.SAVE_MOVEMENT_FAILED)).toEqual([actions.saveMovementFailed(failure)]);

          dispatch(actions.saveMovement());
          await flush();
          expect(remote.saveMovement).toHaveBeenCalledTimes(2);
          saves[1].resolve('new-key');
          await flush();
          expect(ofType(actions.SAVE_MOVEMENT_SUCCESS)).toEqual([actions.saveMovementSuccess('new-key', VALUES_A)]);
          task.cancel();
        });

        it.each([
          ['saved', (settle: any) => settle.resolve('key-a')],
          ['failed', (settle: any) => settle.reject(new Error('A failed'))],
        ])('starts the save of a new wizard while the save of a left one still runs, and shows each outcome only in its own wizard (A %s)', async (_, settleA) => {
          const {task, dispatch, ofType} = startWatcher();

          dispatch(actions.saveMovement());
          await flush();
          // A new wizard: a new session with its own values.
          state = {...state, ui: {wizard: {values: VALUES_B, session: 2}}};
          dispatch(actions.saveMovement());
          await flush();

          expect(remote.saveMovement).toHaveBeenCalledTimes(2);
          expect((remote.saveMovement as jest.Mock).mock.calls.map(([path]) => path)).toEqual(['/departures', '/arrivals']);

          settleA(saves[0]);
          await flush();
          expect(ofType(actions.SAVE_MOVEMENT_SUCCESS)).toEqual([]);
          expect(ofType(actions.SAVE_MOVEMENT_FAILED)).toEqual([]);
          const refreshesAfterA = ofType(actions.refreshMovements().type).length;
          expect(refreshesAfterA).toBe(_ === 'saved' ? 1 : 0);

          saves[1].resolve('key-b');
          await flush();
          expect(ofType(actions.SAVE_MOVEMENT_SUCCESS)).toEqual([actions.saveMovementSuccess('key-b', VALUES_B)]);
          expect(ofType(actions.SAVE_MOVEMENT_FAILED)).toEqual([]);
          expect(ofType(actions.refreshMovements().type)).toHaveLength(refreshesAfterA + 1);
          task.cancel();
        });

        it('reports a failure when the movement cannot be prepared, and saves the next one', async () => {
          state = {...state, ui: {wizard: {values: {...VALUES_A, type: 'glider-launch'}, session: 1}}};
          const {task, dispatch, ofType} = startWatcher();

          dispatch(actions.saveMovement());
          await flush();

          expect(remote.saveMovement).not.toHaveBeenCalled();
          expect(ofType(actions.SAVE_MOVEMENT_FAILED)).toHaveLength(1);
          expect(task.isRunning()).toBe(true);

          state = {...state, ui: {wizard: {values: VALUES_A, session: 1}}};
          dispatch(actions.saveMovement());
          await flush();
          expect(remote.saveMovement).toHaveBeenCalledTimes(1);
          task.cancel();
        });

        it('has no switch between the database and the API any more', () => {
          expect((remote as any).movementWritesViaApi).toBeUndefined();
        });

        // The root saga of the module is what the store runs: it must save
        // through the same one-save-per-wizard watcher, and a failed save
        // must leave it (and every other watcher) running.
        it('saves through the root saga once per wizard and keeps running after a failure', async () => {
          const channel = stdChannel();
          const dispatched: any[] = [];
          const task = runSaga({
            channel,
            dispatch: (action: any) => dispatched.push(action),
            getState: () => state,
          }, sagas.default);
          const dispatch = (action: any) => channel.put(action);
          const ofType = (type: string) => dispatched.filter(action => action.type === type);

          dispatch(actions.saveMovement());
          dispatch(actions.saveMovement());
          await flush();
          expect(remote.saveMovement).toHaveBeenCalledTimes(1);

          const failure = new Error('Network error');
          saves[0].reject(failure);
          await flush();
          expect(ofType(actions.SAVE_MOVEMENT_FAILED)).toEqual([actions.saveMovementFailed(failure)]);
          expect(task.isRunning()).toBe(true);

          state = {...state, ui: {wizard: {values: VALUES_B, session: 2}}};
          dispatch(actions.saveMovement());
          await flush();
          expect(remote.saveMovement).toHaveBeenCalledTimes(2);
          saves[1].resolve('key-b');
          await flush();
          expect(ofType(actions.SAVE_MOVEMENT_SUCCESS)).toEqual([actions.saveMovementSuccess('key-b', VALUES_B)]);
          task.cancel();
        });

        it('logs a failed save without the movement\'s personal data', async () => {
          const personal = {lastname: 'Wolkenschieber', email: 'hidden.pilot@example.org', phone: '+41 79 123 45 67'};
          state = {...state, ui: {wizard: {values: {...VALUES_A, ...personal}, session: 1}}};
          const {task, dispatch, ofType} = startWatcher();

          dispatch(actions.saveMovement());
          await flush();
          saves[0].reject(new Error('Network error'));
          await flush();

          expect(ofType(actions.SAVE_MOVEMENT_FAILED)).toHaveLength(1);
          const logged = JSON.stringify((console.error as jest.Mock).mock.calls.map(args => args.map(String)));
          Object.values(personal).forEach(value => expect(logged).not.toContain(value));
          task.cancel();
        });
      });

      // The server alone records the payment method of an arrival: the edit
      // form loads the stored arrival with it, and sending it back would make
      // the server refuse the whole edit once the stored value has changed
      // (e.g. a pending checkout completed meanwhile). A save merges the
      // top-level fields, so the stored method stays as it is.
      describe('never sends the payment method of the edited arrival', () => {
        const arrivalValues = (fields: Record<string, unknown>) => ({
          type: 'arrival',
          immatriculation: 'HBABC',
          date: '2016-10-09',
          time: '16:00',
          ...fields,
        });

        const savedMovementOf = (formValues: Record<string, unknown>) => {
          const generator = sagas.saveMovement();
          expect(generator.next().value).toEqual(select(sagas.wizardFormValuesSelector));
          expect(generator.next(formValues).value).toEqual(select(sagas.authSelector));
          expect(generator.next({email: 'pilot@example.com'}).value).toEqual(select(sagas.wizardSessionSelector));
          const effect: any = generator.next(1).value;
          expect(effect.type).toBe('CALL');
          expect(effect.payload.fn).toBe(remote.saveMovement);
          return effect.payload.args;
        };

        it('leaves it out of an update', () => {
          const [path, key, movement] = savedMovementOf(arrivalValues({
            key: 'existing-arrival-key',
            paymentMethod: {method: 'checkout', status: 'pending'},
            createdBy: 'pilot@example.com',
          }));

          expect(path).toBe('/arrivals');
          expect(key).toBe('existing-arrival-key');
          expect(movement).not.toHaveProperty('paymentMethod');
          expect(movement).toMatchObject({immatriculation: 'HBABC', dateTime: '2016-10-09T14:00:00.000Z'});
        });

        it('leaves it out of a create', () => {
          const [path, key, movement] = savedMovementOf(arrivalValues({
            paymentMethod: {method: 'cash'},
          }));

          expect(path).toBe('/arrivals');
          expect(key).toBeUndefined();
          expect(movement).not.toHaveProperty('paymentMethod');
          expect(movement).toMatchObject({immatriculation: 'HBABC'});
        });

        it('no longer saves a payment method on its own', () => {
          expect((sagas as any).saveMovementPaymentMethod).toBeUndefined();
          expect((actions as any).saveMovementPaymentMethod).toBeUndefined();
          expect((actions as any).SAVE_MOVEMENT_PAYMENT_METHOD).toBeUndefined();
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

          expect(generator.next(auth).value).toEqual(select(sagas.wizardSessionSelector));
          expect(generator.next(1).value).toMatchObject({ type: 'CALL' });

          const error = new Error('save failed');
          expect(generator.throw(error).value).toEqual(select(sagas.wizardSessionSelector));
          expect(generator.next(1).value).toEqual(put(actions.saveMovementFailed(error)));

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

        // A partner the user may not read comes without a key; the view
        // never asks for it, and a stray request does nothing.
        it.each([undefined, null, 5])('should return at once for the key %p', key => {
          const generator = sagas.loadMovement(actions.loadMovement(key as any, 'arrival'));

          expect(generator.next().done).toEqual(true);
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

    });
  });
});
