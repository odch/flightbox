import {applyMiddleware, combineReducers, createStore} from 'redux';
import createSagaMiddleware, {runSaga, stdChannel} from 'redux-saga';
import {all, takeEvery} from 'redux-saga/effects';
import * as sagas from './sagas';
import * as actions from './actions';
import movementsReducer from './reducer';
import * as remote from './remote';
import dates from '../../util/dates';
import {history} from '../../history';
import uiMovementsReducer from '../ui/movements/reducer';
import * as uiActions from '../ui/movements/actions';
import ImmutableItemsArray from '../../util/ImmutableItemsArray';
import {AppApiError} from '../../util/appApi';
import autoRestart from '../../util/autoRestartSaga';

jest.mock('./remote');
jest.mock('../../util/log', () => ({error: jest.fn()}));

/**
 * Integration coverage for the wizard prefill, complementing the effect-level
 * tests in sagas.spec.ts.
 *
 * Those tests step generators by hand and feed each `call` its result, so they
 * verify every saga in isolation but never the composition. That is exactly how
 * the "record departure hangs forever in kiosk mode" bug shipped green: the
 * prefill saga's only test handed it a snapshot, so the rejected read it would
 * hit in production was never exercised.
 *
 * These tests run the real sagas against the real reducer and mock only the
 * Firebase boundary, so the reducer -> selector -> saga seam is covered too.
 */
describe('modules', () => {
  describe('movements', () => {
    describe('wizard prefill (integration)', () => {
      const KIOSK_AUTH = {uid: 'kiosk', kiosk: true, local: true};

      const arrivalValues = {
        type: 'arrival',
        immatriculation: 'HBKOF',
        date: '2016-10-09',
        time: '16:00',
        aircraftType: 'DR40',
        aircraftCategory: 'airplane',
        mtow: 1000,
        memberNr: '34354',
        firstname: 'Max',
        lastname: 'Muster',
        email: 'max@example.com',
        phone: '+41791234567',
        passengerCount: 2,
        location: 'LSZT',
        flightType: 'private',
      };

      const runInitMovement = (
        movementsState: any,
        loadInitialValuesSaga: any = sagas.getDefaultValuesFromArrival,
        key = 'arrival-key'
      ) => {
        const dispatched: any[] = [];
        // Actions dispatched by the saga are fed back through the real reducer,
        // so the store evolves during the run exactly as it does in the app.
        // This is what pins the ordering hazard in initMovement: it dispatches
        // START_INITIALIZE_WIZARD *before* reading the cache, so a reducer that
        // cleared `lastSaved` on that action would silently kill the prefill —
        // with every isolated unit test still green.
        let movements = movementsState;
        return runSaga(
          {
            dispatch: (action: any) => {
              dispatched.push(action);
              movements = movementsReducer(movements, action);
            },
            getState: () => ({movements, auth: {data: KIOSK_AUTH}}),
          },
          sagas.initMovement,
          loadInitialValuesSaga,
          key
        )
          .toPromise()
          .then(() => dispatched);
      };

      const initializedValues = (dispatched: any[]) => {
        const action = dispatched.find(a => a.type === actions.WIZARD_INITIALIZED);
        return action && action.payload.values;
      };

      beforeEach(() => {
        jest.clearAllMocks();
      });

      // The kiosk happy path: the arrival was just recorded, so its values are
      // still in the store and the departure form comes up prefilled — without
      // a read that the movement rules would reject anyway.
      //
      // This also pins the reducer -> selector -> saga seam, because the cached
      // movement here is the reducer's own output rather than a fixture: if
      // `type` or `key` ever stopped surviving into the saved values, the match
      // in loadSourceMovement would stop hitting and the kiosk would quietly
      // fall back to a blank form, with every isolated unit test still green.
      it('should prefill a departure from the arrival the kiosk just recorded', async () => {
        const movementsState = movementsReducer(
          undefined,
          actions.saveMovementSuccess('arrival-key', arrivalValues)
        );

        const dispatched = await runInitMovement(movementsState);

        expect(remote.loadMovementByKey).not.toHaveBeenCalled();

        expect(dispatched.map(a => a.type)).toEqual([
          actions.START_INITIALIZE_WIZARD,
          actions.WIZARD_INITIALIZED,
        ]);

        expect(initializedValues(dispatched)).toEqual({
          type: 'departure',
          date: dates.localDate(),
          time: dates.localTimeRounded(15, 'up'),
          immatriculation: 'HBKOF',
          aircraftType: 'DR40',
          aircraftCategory: 'airplane',
          mtow: 1000,
          memberNr: '34354',
          firstname: 'Max',
          lastname: 'Muster',
          email: 'max@example.com',
          phone: '+41791234567',
          passengerCount: 2,
          location: 'LSZT',
          flightType: 'private',
        });
      });

      // The reported bug. Without a cached movement the read is attempted and
      // the rules reject it; the wizard must still initialize on plain defaults.
      // Both assertions matter: dispatching WIZARD_INITIALIZED is what keeps the
      // pilot off the endless spinner, and not pushing '/' is what keeps them on
      // the form instead of bounced to the start page.
      it('should still initialize the wizard when the arrival cannot be read back', async () => {
        (remote.loadMovementByKey as jest.Mock).mockRejectedValue(new Error('Permission denied'));
        const pushSpy = jest.spyOn(history, 'push').mockImplementation(() => {});

        const movementsState = movementsReducer(undefined, {type: '@@INIT'} as any);

        const dispatched = await runInitMovement(movementsState);

        expect(remote.loadMovementByKey).toHaveBeenCalledWith('arrival', 'arrival-key');

        expect(dispatched.map(a => a.type)).toEqual([
          actions.START_INITIALIZE_WIZARD,
          actions.WIZARD_INITIALIZED,
        ]);

        expect(initializedValues(dispatched)).toEqual({
          type: 'departure',
          date: dates.localDate(),
          time: dates.localTimeRounded(15, 'up'),
        });

        expect(pushSpy).not.toHaveBeenCalled();

        pushSpy.mockRestore();
      });

      // The cache is keyed to one movement: a different key must fall through to
      // the read rather than prefilling a departure from the wrong arrival.
      it('should not use the cached movement for a different movement', async () => {
        (remote.loadMovementByKey as jest.Mock).mockResolvedValue(null);

        const movementsState = movementsReducer(
          undefined,
          actions.saveMovementSuccess('a-different-key', arrivalValues)
        );

        const dispatched = await runInitMovement(movementsState);

        expect(remote.loadMovementByKey).toHaveBeenCalledWith('arrival', 'arrival-key');
        expect(initializedValues(dispatched)).toEqual({
          type: 'departure',
          date: dates.localDate(),
          time: dates.localTimeRounded(15, 'up'),
        });
      });

      // 'Abflug erfassen' on an arrival of the list: the row may be a list
      // view (masked contact data, no createdBy) and must never prefill a
      // form that is saved, so the arrival is read in full through the API.
      // The kiosk auth only keeps the profile out.
      it('should prefill a departure from an arrival of the list read in full through the API', async () => {
        const listed = {
          ...arrivalValues,
          key: 'arrival-key',
          email: 'm*x@e*****e.com',
          phone: '**********67',
        };
        const movementsState = movementsReducer(
          undefined,
          actions.setMovements(new ImmutableItemsArray([listed]))
        );
        const {type, date, time, ...stored} = arrivalValues;
        (remote.loadMovementByKey as jest.Mock).mockResolvedValue({
          ...stored,
          dateTime: '2016-10-09T14:00:00.000Z',
        });

        const dispatched = await runInitMovement(movementsState);

        expect(remote.loadMovementByKey).toHaveBeenCalledTimes(1);
        expect(remote.loadMovementByKey).toHaveBeenCalledWith('arrival', 'arrival-key');
        expect(dispatched.map(a => a.type)).toEqual([
          actions.START_INITIALIZE_WIZARD,
          actions.WIZARD_INITIALIZED,
        ]);
        expect(initializedValues(dispatched)).toEqual({
          type: 'departure',
          date: dates.localDate(),
          time: dates.localTimeRounded(15, 'up'),
          immatriculation: 'HBKOF',
          aircraftType: 'DR40',
          aircraftCategory: 'airplane',
          mtow: 1000,
          memberNr: '34354',
          firstname: 'Max',
          lastname: 'Muster',
          email: 'max@example.com',
          phone: '+41791234567',
          passengerCount: 2,
          location: 'LSZT',
          flightType: 'private',
        });
      });

      // The mirror direction. Not reachable for kiosk/guest today (they never
      // see the movement list), but it runs the same helper, so pin both.
      it('should prefill an arrival from a departure, and degrade when it cannot be read', async () => {
        const departureValues = {...arrivalValues, type: 'departure', departureRoute: 'circuits'};

        const cached = movementsReducer(
          undefined,
          actions.saveMovementSuccess('departure-key', departureValues)
        );

        const prefilled = await runInitMovement(
          cached,
          sagas.getDefaultValuesFromDeparture,
          'departure-key'
        );

        expect(remote.loadMovementByKey).not.toHaveBeenCalled();
        expect(initializedValues(prefilled)).toMatchObject({
          type: 'arrival',
          immatriculation: 'HBKOF',
          arrivalRoute: 'circuits',
        });

        (remote.loadMovementByKey as jest.Mock).mockRejectedValue(new Error('Permission denied'));

        const degraded = await runInitMovement(
          movementsReducer(undefined, {type: '@@INIT'} as any),
          sagas.getDefaultValuesFromDeparture,
          'departure-key'
        );

        expect(initializedValues(degraded)).toEqual({
          type: 'arrival',
          date: dates.localDate(),
          time: dates.localTimeRounded(15, 'down'),
        });
      });
    });

    // The delete through the API against the real reducers: whatever the API
    // refuses stays in the list, the dialog learns why, and the failure never
    // escapes the saga (an escaping rejection restarts the movements saga).
    describe('delete (integration)', () => {
      const ADMIN_AUTH = {uid: 'admin-uid', email: 'admin@example.com', admin: true};
      const MOVEMENT = {
        key: 'movement-key',
        type: 'departure',
        immatriculation: 'HBKOF',
        date: '2016-10-09',
        time: '16:00',
      };
      const OTHER = {...MOVEMENT, key: 'other-key', time: '15:00'};
      const SUCCESS = {type: 'DELETE_SUCCEEDED'};

      // As in the app: the delete is confirmed in the dialog of the
      // movement, and the store reduces DELETE_MOVEMENT before the saga runs.
      // `uiBefore` gives the dialog state the result arrives in instead.
      const runDelete = (
        movementType = 'departure',
        key = 'movement-key',
        uiBefore?: any,
        successAction: () => any = () => SUCCESS
      ) => {
        const dispatched: any[] = [];
        let movements = movementsReducer(
          undefined,
          actions.setMovements(new ImmutableItemsArray([MOVEMENT, OTHER]))
        );
        const deleteAction = actions.deleteMovement(movementType, key, successAction);
        let uiMovements = uiBefore || [
          uiActions.showDeleteConfirmationDialog(MOVEMENT),
          deleteAction,
        ].reduce(uiMovementsReducer as any, uiMovementsReducer(undefined, {type: '@@INIT'} as any));
        const state = () => ({
          movements,
          ui: {movements: uiMovements},
          auth: {data: ADMIN_AUTH},
        });
        const task = runSaga(
          {
            dispatch: (action: any) => {
              dispatched.push(action);
              movements = movementsReducer(movements, action);
              uiMovements = uiMovementsReducer(uiMovements, action);
            },
            getState: state,
          },
          sagas.deleteMovement as any,
          deleteAction
        );
        return task.toPromise().then(() => ({dispatched, state: state()}));
      };

      // The ui state after the given actions, starting from the initial one.
      const uiAfter = (...uiActionsInOrder: any[]) => uiActionsInOrder
        .reduce(uiMovementsReducer as any, uiMovementsReducer(undefined, {type: '@@INIT'} as any));

      const keysOf = (state: any) => state.movements.data.array.map((m: any) => m.key);

      beforeEach(() => {
        jest.clearAllMocks();
      });

      it('keeps a locked movement and tells the dialog it is locked', async () => {
        (remote.deleteMovementByKey as jest.Mock)
          .mockRejectedValue(new AppApiError('Movement is locked', 409, 'movement-locked'));

        const {dispatched, state} = await runDelete();

        expect(remote.deleteMovementByKey).toHaveBeenCalledWith('departure', 'movement-key');
        expect(keysOf(state)).toEqual(['movement-key', 'other-key']);
        expect(state.ui.movements.deleteFailure).toEqual('locked');
        expect(state.ui.movements.deleting).toBeNull();
        expect(dispatched.map(a => a.type)).toEqual(['DELETE_MOVEMENT_FAILED']);
      });

      it('keeps the movement on any other refusal and tells the dialog it failed', async () => {
        (remote.deleteMovementByKey as jest.Mock)
          .mockRejectedValue(new AppApiError('Not allowed to delete this movement', 403, 'not-owner'));

        const {dispatched, state} = await runDelete();

        expect(keysOf(state)).toEqual(['movement-key', 'other-key']);
        expect(state.ui.movements.deleteFailure).toEqual('failed');
        expect(dispatched.map(a => a.type)).toEqual(['DELETE_MOVEMENT_FAILED']);
      });

      it('removes the deleted movement from the list and calls the success action', async () => {
        (remote.deleteMovementByKey as jest.Mock).mockResolvedValue(undefined);

        const {dispatched, state} = await runDelete();

        expect(remote.deleteMovementByKey).toHaveBeenCalledWith('departure', 'movement-key');
        expect(keysOf(state)).toEqual(['other-key']);
        expect(state.ui.movements.deleteFailure).toBeNull();
        expect(state.ui.movements.deleting).toBeNull();
        // The row goes at once, the window is read again (others may have
        // changed it too), then the dialog closes.
        expect(dispatched).toEqual([
          actions.setMovements(new ImmutableItemsArray([OTHER])),
          actions.refreshMovements(),
          uiActions.deleteMovementSucceeded('movement-key'),
          SUCCESS,
        ]);
      });

      it('marks the movement as being deleted until the answer arrives', async () => {
        (remote.deleteMovementByKey as jest.Mock).mockResolvedValue(undefined);
        const confirmed = uiAfter(
          uiActions.showDeleteConfirmationDialog(MOVEMENT),
          actions.deleteMovement('departure', 'movement-key', uiActions.hideDeleteConfirmationDialog)
        );
        expect(confirmed.deleting).toEqual('movement-key');

        const {state} = await runDelete('departure', 'movement-key', confirmed, uiActions.hideDeleteConfirmationDialog);

        expect(state.ui.movements.deleting).toBeNull();
        expect(state.ui.movements.deleteConfirmation).toBeNull();
      });

      // The finding's case: the user confirms the delete of A, the request
      // is slow, they close the dialog and open the one of B. A's answer
      // must not close B's dialog or show A's failure in it.
      describe('while the dialog of another movement is open', () => {
        const dialogOfOther = () => uiAfter(
          uiActions.showDeleteConfirmationDialog(MOVEMENT),
          actions.deleteMovement('departure', 'movement-key', uiActions.hideDeleteConfirmationDialog),
          uiActions.hideDeleteConfirmationDialog(),
          uiActions.showDeleteConfirmationDialog(OTHER)
        );

        it('removes the deleted movement but keeps the other dialog open', async () => {
          (remote.deleteMovementByKey as jest.Mock).mockResolvedValue(undefined);

          const {state, dispatched} = await runDelete(
            'departure', 'movement-key', dialogOfOther(), uiActions.hideDeleteConfirmationDialog
          );

          expect(keysOf(state)).toEqual(['other-key']);
          expect(state.ui.movements.deleteConfirmation).toEqual(OTHER);
          expect(state.ui.movements.deleteFailure).toBeNull();
          expect(state.ui.movements.deleting).toBeNull();
          expect(dispatched).toEqual([
            actions.setMovements(new ImmutableItemsArray([OTHER])),
            actions.refreshMovements(),
            uiActions.deleteMovementSucceeded('movement-key'),
          ]);
          expect(remote.deleteMovementByKey).toHaveBeenCalledTimes(1);
        });

        it.each([
          ['a locked movement', new AppApiError('Movement is locked', 409, 'movement-locked')],
          ['any other refusal', new TypeError('Failed to fetch')],
        ])('does not show the failure of %s in the other dialog', async (label, failure) => {
          (remote.deleteMovementByKey as jest.Mock).mockRejectedValue(failure);

          const {state} = await runDelete(
            'departure', 'movement-key', dialogOfOther(), uiActions.hideDeleteConfirmationDialog
          );

          expect(keysOf(state)).toEqual(['movement-key', 'other-key']);
          expect(state.ui.movements.deleteConfirmation).toEqual(OTHER);
          expect(state.ui.movements.deleteFailure).toBeNull();
          expect(state.ui.movements.deleting).toBeNull();
        });

        it('keeps the other movement marked as being deleted', async () => {
          (remote.deleteMovementByKey as jest.Mock)
            .mockRejectedValue(new AppApiError('Movement is locked', 409, 'movement-locked'));
          const otherConfirmed = uiMovementsReducer(
            dialogOfOther(),
            actions.deleteMovement('departure', 'other-key', uiActions.hideDeleteConfirmationDialog) as any
          );

          const {state} = await runDelete(
            'departure', 'movement-key', otherConfirmed, uiActions.hideDeleteConfirmationDialog
          );

          expect(state.ui.movements.deleteConfirmation).toEqual(OTHER);
          expect(state.ui.movements.deleteFailure).toBeNull();
          expect(state.ui.movements.deleting).toEqual('other-key');
        });
      });

      // The dialog's own flow (MovementList: confirm(type, key, hide)): a
      // refusal keeps the dialog open with the reason, a retry that succeeds
      // closes it and clears the reason.
      it('keeps the dialog open on a refusal and closes it when a retry succeeds', async () => {
        let uiMovements = uiMovementsReducer(undefined, uiActions.showDeleteConfirmationDialog(MOVEMENT));
        let movements = movementsReducer(undefined, actions.setMovements(new ImmutableItemsArray([MOVEMENT, OTHER])));
        const io = {
          dispatch: (action: any) => {
            movements = movementsReducer(movements, action);
            uiMovements = uiMovementsReducer(uiMovements, action);
          },
          getState: () => ({movements, ui: {movements: uiMovements}, auth: {data: ADMIN_AUTH}}),
        };
        const confirm = () => runSaga(io, sagas.deleteMovement as any,
          actions.deleteMovement('departure', 'movement-key', uiActions.hideDeleteConfirmationDialog)).toPromise();

        (remote.deleteMovementByKey as jest.Mock)
          .mockRejectedValueOnce(new TypeError('Failed to fetch'))
          .mockResolvedValueOnce(undefined);

        await confirm();
        expect(uiMovements.deleteConfirmation).toEqual(MOVEMENT);
        expect(uiMovements.deleteFailure).toEqual('failed');
        expect(keysOf({movements})).toEqual(['movement-key', 'other-key']);

        await confirm();
        expect(uiMovements.deleteConfirmation).toBeNull();
        expect(uiMovements.deleteFailure).toBeNull();
        expect(keysOf({movements})).toEqual(['other-key']);
        expect(remote.deleteMovementByKey).toHaveBeenCalledTimes(2);
      });

      // As in the app: the root saga runs every watcher under one all() and
      // autoRestart starts it again when one throws. all() then cancels the
      // running delete; its mark must end with it, or the dialog of this
      // movement shows the spinner and takes no click until a reload.
      it('ends the delete when a restart of the root saga cancels it', async () => {
        const OTHER_WATCHER_THROWS = 'OTHER_WATCHER_THROWS';
        let movements = movementsReducer(undefined, actions.setMovements(new ImmutableItemsArray([MOVEMENT, OTHER])));
        let uiMovements = uiAfter(uiActions.showDeleteConfirmationDialog(MOVEMENT));
        const dispatched: any[] = [];
        const sagaChannel = stdChannel();
        // Like the store: the reducers first, then the sagas.
        const dispatch = (action: any) => {
          dispatched.push(action);
          movements = movementsReducer(movements, action);
          uiMovements = uiMovementsReducer(uiMovements, action);
          sagaChannel.put(action);
        };
        function* root() {
          yield all([
            takeEvery(actions.DELETE_MOVEMENT, sagas.deleteMovement),
            takeEvery(OTHER_WATCHER_THROWS, function* () {
              throw new Error('other watcher');
            }),
          ]);
        }
        const settle = () => new Promise(resolve => setTimeout(resolve, 0));
        let answer: (value?: unknown) => void = () => undefined;
        (remote.deleteMovementByKey as jest.Mock)
          .mockReturnValueOnce(new Promise(resolve => {
            answer = resolve;
          }))
          .mockResolvedValueOnce(undefined);
        const task = runSaga({
          channel: sagaChannel,
          dispatch,
          getState: () => ({movements, ui: {movements: uiMovements}, auth: {data: ADMIN_AUTH}}),
        }, autoRestart(root));

        try {
          dispatch(actions.deleteMovement('departure', 'movement-key', uiActions.hideDeleteConfirmationDialog));
          await settle();
          expect(uiMovements.deleting).toEqual('movement-key');

          dispatch({type: OTHER_WATCHER_THROWS});
          await settle();
          expect(uiMovements.deleting).toBeNull();
          expect(uiMovements.deleteConfirmation).toEqual(MOVEMENT);
          expect(uiMovements.deleteFailure).toEqual('failed');
          expect(dispatched.map(a => a.type)).toEqual(['DELETE_MOVEMENT', OTHER_WATCHER_THROWS, 'DELETE_MOVEMENT_FAILED']);

          // The answer of the cancelled request changes nothing any more.
          answer(undefined);
          await settle();
          expect(keysOf({movements})).toEqual(['movement-key', 'other-key']);
          expect(dispatched).toHaveLength(3);

          // The restarted root saga takes the retry, which succeeds.
          dispatch(actions.deleteMovement('departure', 'movement-key', uiActions.hideDeleteConfirmationDialog));
          await settle();
          expect(uiMovements.deleting).toBeNull();
          expect(uiMovements.deleteConfirmation).toBeNull();
          expect(keysOf({movements})).toEqual(['other-key']);
          expect(remote.deleteMovementByKey).toHaveBeenCalledTimes(2);
        } finally {
          task.cancel();
        }
      });

      it('removes a movement that is already gone (404 not-found) as if deleted', async () => {
        (remote.isMovementNotFound as jest.Mock).mockImplementation(
          (e: unknown) => e instanceof AppApiError && e.status === 404 && e.reason === 'not-found'
        );
        (remote.deleteMovementByKey as jest.Mock)
          .mockRejectedValue(new AppApiError('Movement not found', 404, 'not-found'));

        const {dispatched, state} = await runDelete();

        expect(keysOf(state)).toEqual(['other-key']);
        expect(state.ui.movements.deleteFailure).toBeNull();
        expect(dispatched).toEqual([
          actions.setMovements(new ImmutableItemsArray([OTHER])),
          actions.refreshMovements(),
          uiActions.deleteMovementSucceeded('movement-key'),
          SUCCESS,
        ]);
      });
    });

    // The list reads the loaded window again through the API (a forced
    // refetch right after the delete, later ones when the change marker
    // moved), while the delete goes through the API too. A refetch or a page
    // load can still contain a movement the API has deleted: an answer read
    // before the delete, or a load that raced it. These tests run the
    // movements sagas as in the app (store, polling loop) and mock only the
    // API.
    describe('delete while the list is polled (integration)', () => {
      const ADMIN_AUTH = {uid: 'admin-uid', email: 'admin@example.com', admin: true};

      const departure = (key: string, time: string, values: any = {}) => ({
        key, type: 'departure', date: '2026-12-17', time, immatriculation: 'HBKOF', ...values,
      });
      const answerOf = (movements: any[]) => {
        const associatedMovements: any = {departures: {}, arrivals: {}};
        movements.forEach(m => {
          associatedMovements.departures[m.key] = {type: 'none'};
        });
        return {version: 1, movements, associatedMovements, next: null, truncated: false};
      };
      const listMock = remote.loadMovementList as jest.Mock;
      // Every later list request answers with these rows.
      const listAnswers = (movements: any[]) => listMock.mockResolvedValue(answerOf(movements));

      const DELETED = departure('deleted-key', '10:00');
      const OLDER = departure('older-key', '09:00');
      const OLDEST = departure('oldest-key', '08:00');

      // Lets the sagas and the reducers finish their work.
      const settle = () => new Promise(resolve => setTimeout(resolve, 0));

      let stop: () => void = () => undefined;

      // The app's store with the movements sagas, the list loaded with the
      // given departures (no arrivals) and its polling loop started.
      const openList = async (departures: any[]) => {
        listAnswers(departures);
        const sagaMiddleware = createSagaMiddleware();
        const store = createStore(combineReducers({
          movements: movementsReducer as any,
          ui: combineReducers({movements: uiMovementsReducer as any}),
          auth: (state: any = {data: ADMIN_AUTH}) => state,
        }), applyMiddleware(sagaMiddleware));
        const task = sagaMiddleware.run(sagas.default);
        stop = () => task.cancel();
        store.dispatch(actions.loadMovements(true));
        await settle();
        store.dispatch(actions.startMovementPolling());
        await settle();
        return {
          store,
          keys: () => (store.getState() as any).movements.data.array.map((m: any) => m.key),
          movement: (key: string) => (store.getState() as any).movements.data.getByKey(key),
        };
      };

      // Confirms the delete of `movement` in its dialog. The API answers when
      // the returned function is called, with `result` (a rejection for an
      // error).
      const confirmDelete = (store: any, movement: any) => {
        let answer: (result?: unknown) => void = () => undefined;
        (remote.deleteMovementByKey as jest.Mock).mockReturnValue(new Promise((resolve, reject) => {
          answer = (result?: unknown) => (result instanceof Error ? reject(result) : resolve(result));
        }));
        store.dispatch(uiActions.showDeleteConfirmationDialog({key: movement.key, type: 'departure'}));
        store.dispatch(actions.deleteMovement('departure', movement.key, uiActions.hideDeleteConfirmationDialog));
        return answer;
      };

      beforeEach(() => {
        jest.clearAllMocks();
        listMock.mockReset();
        (remote.isMovementNotFound as jest.Mock).mockImplementation(
          (e: unknown) => e instanceof AppApiError && e.status === 404 && e.reason === 'not-found'
        );
      });

      afterEach(() => {
        stop();
      });

      it('lists the loaded departures', async () => {
        const list = await openList([DELETED, OLDER, OLDEST]);

        expect(list.keys()).toEqual(['deleted-key', 'older-key', 'oldest-key']);
      });

      it('removes the deleted movement and reads the window again after the answer', async () => {
        const list = await openList([DELETED, OLDER, OLDEST]);
        const answer = confirmDelete(list.store, DELETED);
        listAnswers([OLDER, OLDEST]);
        const loadsBefore = listMock.mock.calls.length;

        answer();
        await settle();
        await settle();

        expect(list.keys()).toEqual(['older-key', 'oldest-key']);
        expect(listMock.mock.calls.length).toBeGreaterThan(loadsBefore);
      });

      it('removes the deleted movement and keeps a change of another one the refetch brings', async () => {
        const list = await openList([DELETED, OLDER, OLDEST]);
        const answer = confirmDelete(list.store, DELETED);
        listAnswers([departure('older-key', '09:00', {remarks: 'changed'}), OLDEST]);

        answer();
        await settle();
        await settle();

        expect(list.keys()).toEqual(['older-key', 'oldest-key']);
        expect(list.movement('older-key').remarks).toEqual('changed');
      });

      it('does not list the deleted movement again when the refetch still contains it', async () => {
        const list = await openList([DELETED, OLDER, OLDEST]);
        const answer = confirmDelete(list.store, DELETED);

        answer();
        await settle();
        await settle();

        expect(list.keys()).toEqual(['older-key', 'oldest-key']);
      });

      it('does not list the deleted movement again when a later refetch contains it changed', async () => {
        const list = await openList([DELETED, OLDER, OLDEST]);
        const answer = confirmDelete(list.store, DELETED);
        answer();
        await settle();
        await settle();
        listAnswers([departure('deleted-key', '10:00', {remarks: 'late'}), OLDER, OLDEST]);

        list.store.dispatch(actions.refreshMovements());
        await settle();
        await settle();

        expect(list.keys()).toEqual(['older-key', 'oldest-key']);
      });

      it('does not list the deleted movement again when a load still contains it', async () => {
        const list = await openList([DELETED, OLDER, OLDEST]);
        const answer = confirmDelete(list.store, DELETED);
        answer();
        await settle();
        await settle();

        list.store.dispatch(actions.loadMovements(true));
        await settle();

        expect(list.keys()).toEqual(['older-key', 'oldest-key']);
      });

      it('does not list a movement that was already gone (404 not-found) again', async () => {
        const list = await openList([DELETED, OLDER, OLDEST]);
        const answer = confirmDelete(list.store, DELETED);
        answer(new AppApiError('Movement not found', 404, 'not-found'));
        await settle();
        await settle();

        list.store.dispatch(actions.refreshMovements());
        await settle();
        await settle();

        expect(list.keys()).toEqual(['older-key', 'oldest-key']);
      });

      it('keeps following a movement whose delete was refused', async () => {
        const list = await openList([DELETED, OLDER, OLDEST]);
        const answer = confirmDelete(list.store, DELETED);
        answer(new AppApiError('Movement is locked', 409, 'movement-locked'));
        await settle();
        listAnswers([departure('deleted-key', '10:00', {remarks: 'still here'}), OLDER, OLDEST]);

        list.store.dispatch(actions.refreshMovements());
        await settle();
        await settle();

        expect(list.keys()).toEqual(['deleted-key', 'older-key', 'oldest-key']);
        expect(list.movement('deleted-key').remarks).toEqual('still here');
      });

      it('lists other movements a refetch adds or changes after a delete', async () => {
        const list = await openList([DELETED, OLDER, OLDEST]);
        const answer = confirmDelete(list.store, DELETED);
        answer();
        await settle();
        await settle();
        listAnswers([
          departure('newer-key', '11:00'),
          OLDER,
          departure('oldest-key', '08:00', {remarks: 'changed'}),
        ]);

        list.store.dispatch(actions.refreshMovements());
        await settle();
        await settle();

        expect(list.keys()).toEqual(['newer-key', 'older-key', 'oldest-key']);
        expect(list.movement('oldest-key').remarks).toEqual('changed');
      });
    });
  });
});
