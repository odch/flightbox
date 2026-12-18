import {runSaga, stdChannel, eventChannel} from 'redux-saga';
import {takeEvery, takeLatest} from 'redux-saga/effects';
import * as actions from './actions';
import * as sagas from './sagas';
import * as remote from './remote';
import movementsReducer from './reducer';
import ImmutableItemsArray from '../../util/ImmutableItemsArray';
import {compareDescending} from '../../util/movements';
import {AppApiError} from '../../util/appApi';
import {error as logError} from '../../util/log';
import {createVisibilityChannel, isDocumentHidden} from '../../util/visibilityChannel';
import {firebaseAuthenticationEvent, FIREBASE_AUTHENTICATION_EVENT} from '../auth/actions';

jest.mock('./remote');
jest.mock('../../util/log', () => ({error: jest.fn()}));
jest.mock('../../util/visibilityChannel', () => ({
  createVisibilityChannel: jest.fn(),
  isDocumentHidden: jest.fn(),
}));

/**
 * The movement list through the app API: pages and spans of
 * GET app/movements/list, and polling of GET app/movements/version instead
 * of live database listeners. Run against the real reducer, with the remote
 * functions mocked, so the state the sagas read is the one they wrote.
 */

const ADMIN = {uid: 'admin-uid', email: 'admin@example.com', admin: true};

const row = (key: string, type: string, time: string, extra: Record<string, unknown> = {}) => ({
  key, type, date: '2017-04-11', time, immatriculation: 'HBKOF', ...extra,
});

const NO_ASSOCIATIONS = {departures: {}, arrivals: {}};

// The associations of the rows as remote.loadMovementList maps them: by
// type, under the row's key (each row: none).
const associationsOf = (movements: any[]) => {
  const result: any = {departures: {}, arrivals: {}};
  movements.forEach(m => {
    result[m.type + 's'][m.key] = {type: 'none'};
  });
  return result;
};

const answerOf = (movements: any[], options: {version?: number, next?: number | null, truncated?: boolean,
  associatedMovements?: any} = {}) => ({
  version: options.version === undefined ? 5 : options.version,
  movements,
  associatedMovements: options.associatedMovements || associationsOf(movements),
  next: options.next === undefined ? null : options.next,
  truncated: options.truncated === true,
});

const sorted = (movements: any[]) => new ImmutableItemsArray([]).insertAll(movements, compareDescending);

const INITIAL = movementsReducer(undefined, {type: '@@INIT'} as any);

const stateWith = (overrides: Record<string, unknown> = {}) => ({...INITIAL, ...overrides});

const FILTER = {
  date: {start: '2017-04-11', end: '2017-04-13'},
  immatriculation: '',
  onlyWithoutAssociatedMovement: false,
};
const FILTER_SPAN = {from: 1491861600000, to: 1492120799999};
const INVERTED_FILTER = {...FILTER, date: {start: '2017-04-13', end: '2017-04-11'}};

// Runs one saga against a store of the movements reducer.
const runWith = (movements: any, saga: any, ...args: any[]) => {
  const dispatched: any[] = [];
  const store = {movements};
  const io = {
    dispatch: (action: any) => {
      dispatched.push(action);
      store.movements = movementsReducer(store.movements, action);
    },
    getState: () => ({movements: store.movements, auth: {data: ADMIN}}),
  };
  const done = runSaga(io, saga, ...args).toPromise();
  return {done, dispatched, store};
};

const listMock = remote.loadMovementList as jest.Mock;
const versionMock = remote.loadMovementsVersion as jest.Mock;
const listQueries = () => listMock.mock.calls.map(([query]) => query);

describe('modules', () => {
  describe('movements', () => {
    describe('sagas (movement list through the API)', () => {
      beforeEach(() => {
        jest.clearAllMocks();
        listMock.mockReset();
        versionMock.mockReset();
      });

      it('uses pages of 20, a poll every 15 s and bounded follow-up requests', () => {
        expect(sagas.PAGE_SIZE).toEqual(20);
        expect(sagas.POLL_INTERVAL_MS).toEqual(15000);
        expect(sagas.MAX_EMPTY_PAGES).toEqual(5);
        expect(sagas.MAX_REFRESH_CHUNKS).toEqual(10);
      });

      describe('loadMovements', () => {
        it('loads the first page and replaces the window', async () => {
          const rows = [row('a1', 'arrival', '09:00'), row('d1', 'departure', '10:00')];
          const associatedMovements = {
            departures: {d1: {type: 'arrival', key: 'a1'}},
            arrivals: {a1: null},
          };
          const answer = answerOf(rows, {version: 7, next: 1491890400000, associatedMovements});
          listMock.mockResolvedValue(answer);
          const before = stateWith({
            data: new ImmutableItemsArray([row('old', 'departure', '08:00')]),
            byKey: {x: {key: 'x'}},
            associatedMovements: {departures: {old: {type: 'none'}}, arrivals: {}},
            next: 42,
            version: 3,
          });

          const {done, dispatched, store} = runWith(before, sagas.loadMovements, actions.loadMovements(true));
          await done;

          expect(listQueries()).toEqual([{limit: 20}]);
          expect(dispatched).toEqual([
            actions.setMovementsLoading(),
            actions.clearMovementsByKey(),
            actions.setAssociatedMovements(associatedMovements, true),
            actions.setMovementListWindow({next: 1491890400000, truncated: false, version: 7}),
            actions.setMovements(sorted(rows)),
          ]);
          expect(store.movements.data.array.map((m: any) => m.key)).toEqual(['d1', 'a1']);
          expect(store.movements.associatedMovements).toEqual(associatedMovements);
          expect(store.movements.byKey).toEqual({});
          expect(store.movements.loading).toEqual(false);
          expect(store.movements.next).toEqual(1491890400000);
          expect(store.movements.version).toEqual(7);
        });

        it('appends the next older page before the cursor, keeping the version', async () => {
          const listed = [row('d1', 'departure', '10:00')];
          const older = [row('a0', 'arrival', '07:00')];
          const answer = answerOf(older, {version: 9, next: 1491880000000});
          listMock.mockResolvedValue(answer);
          const before = stateWith({
            data: new ImmutableItemsArray(listed),
            associatedMovements: associationsOf(listed),
            byKey: {x: {key: 'x'}},
            next: 1491890400000,
            version: 7,
          });

          const {done, dispatched, store} = runWith(before, sagas.loadMovements, actions.loadMovements(false));
          await done;

          expect(listQueries()).toEqual([{limit: 20, before: 1491890400000}]);
          expect(dispatched).toEqual([
            actions.setMovementsLoading(),
            actions.setAssociatedMovements(answer.associatedMovements, false),
            actions.setMovementListWindow({next: 1491880000000, truncated: false}),
            actions.setMovements(new ImmutableItemsArray(listed).insertAll(older, compareDescending)),
          ]);
          expect(store.movements.data.array.map((m: any) => m.key)).toEqual(['d1', 'a0']);
          expect(store.movements.associatedMovements).toEqual(associationsOf([...listed, ...older]));
          expect(store.movements.byKey).toEqual({x: {key: 'x'}});
          expect(store.movements.version).toEqual(7);
          expect(store.movements.next).toEqual(1491880000000);
        });

        it('loads the span of the date filter, with its truncation and without a cursor', async () => {
          const rows = [row('d1', 'departure', '10:00')];
          const answer = answerOf(rows, {version: 4, next: 1491900000000, truncated: true});
          listMock.mockResolvedValue(answer);

          const {done, dispatched, store} = runWith(stateWith({filter: FILTER}), sagas.loadMovements,
            actions.loadMovements(true));
          await done;

          expect(listQueries()).toEqual([FILTER_SPAN]);
          expect(dispatched).toEqual([
            actions.setMovementsLoading(),
            actions.clearMovementsByKey(),
            actions.setAssociatedMovements(answer.associatedMovements, true),
            actions.setMovementListWindow({next: null, truncated: true, version: 4}),
            actions.setMovements(sorted(rows)),
          ]);
          expect(store.movements.truncated).toEqual(true);
          expect(store.movements.next).toBeNull();
        });

        // Today such a filter gave an empty database range: an empty list,
        // never an error. The server would answer 400.
        it('shows an empty window without a request when the filter\'s start lies after its end', async () => {
          const {done, dispatched, store} = runWith(
            stateWith({filter: INVERTED_FILTER, data: new ImmutableItemsArray([row('d1', 'departure', '10:00')])}),
            sagas.loadMovements, actions.loadMovements(true));
          await done;

          expect(listMock).not.toHaveBeenCalled();
          expect(dispatched).toEqual([
            actions.setMovementsLoading(),
            actions.clearMovementsByKey(),
            actions.setAssociatedMovements(NO_ASSOCIATIONS, true),
            actions.setMovementListWindow({next: null, truncated: false}),
            actions.setMovements(new ImmutableItemsArray([])),
          ]);
          expect(store.movements.data.array).toEqual([]);
          expect(store.movements.loading).toEqual(false);
        });

        it.each([
          ['nothing older exists (no cursor)', stateWith({next: null, version: 1})],
          ['the filter\'s span is loaded whole', stateWith({filter: FILTER, next: 5, version: 1})],
          ['a load is running', stateWith({loading: true, next: 5, version: 1})],
        ])('loads no older page when %s', async (label, before) => {
          const {done, dispatched} = runWith(before, sagas.loadMovements, actions.loadMovements(false));
          await done;

          expect(listMock).not.toHaveBeenCalled();
          expect(dispatched).toEqual([]);
        });

        it('loads nothing while a load is running, also for a new window', async () => {
          const {done, dispatched} = runWith(stateWith({loading: true}), sagas.loadMovements,
            actions.loadMovements(true));
          await done;

          expect(listMock).not.toHaveBeenCalled();
          expect(dispatched).toEqual([]);
        });

        it('reports a failed load and logs it, without throwing', async () => {
          const failure = new AppApiError('Failed to GET', 500, null);
          listMock.mockRejectedValue(failure);

          const {done, dispatched, store} = runWith(stateWith(), sagas.loadMovements, actions.loadMovements(true));
          await expect(done).resolves.toBeUndefined();

          expect(dispatched).toEqual([actions.setMovementsLoading(), actions.loadMovementsFailure()]);
          expect(logError).toHaveBeenCalledWith('Failed to load movements', failure);
          expect(store.movements.loadingFailed).toEqual(true);
          expect(store.movements.loading).toEqual(false);
        });

        // Rows the server does not list (e.g. foreign rows in the owner's
        // order-key range) can fill a page: it comes back empty with `next`.
        // An empty list neither grows nor scrolls, so AutoLoad would never ask
        // for more; the saga loads on by itself.
        it('loads on at once after a page without rows whose cursor is set', async () => {
          const rows = [row('d1', 'departure', '10:00')];
          listMock
            .mockResolvedValueOnce(answerOf([], {version: 9, next: 1491900000000}))
            .mockResolvedValueOnce(answerOf([], {version: 10, next: 1491890000000}))
            .mockResolvedValueOnce(answerOf(rows, {version: 11, next: 1491880000000}));

          const {done, dispatched, store} = runWith(stateWith(), sagas.loadMovements, actions.loadMovements(true));
          await done;

          expect(listQueries()).toEqual([
            {limit: 20},
            {limit: 20, before: 1491900000000},
            {limit: 20, before: 1491890000000},
          ]);
          expect(dispatched).toEqual([
            actions.setMovementsLoading(),
            actions.clearMovementsByKey(),
            actions.setAssociatedMovements(associationsOf(rows), true),
            // the version of the first answer: read before any of the data
            actions.setMovementListWindow({next: 1491880000000, truncated: false, version: 9}),
            actions.setMovements(sorted(rows)),
          ]);
          expect(store.movements.version).toEqual(9);
        });

        it('follows at most five empty pages in a row and keeps the last cursor', async () => {
          let next = 1491900000000;
          listMock.mockImplementation(() => {
            next -= 1000;
            return Promise.resolve(answerOf([], {version: 20 + listMock.mock.calls.length, next}));
          });

          const {done, dispatched, store} = runWith(stateWith(), sagas.loadMovements, actions.loadMovements(true));
          await done;

          expect(listMock).toHaveBeenCalledTimes(1 + sagas.MAX_EMPTY_PAGES);
          expect(listQueries().slice(1)).toEqual([
            {limit: 20, before: 1491899999000},
            {limit: 20, before: 1491899998000},
            {limit: 20, before: 1491899997000},
            {limit: 20, before: 1491899996000},
            {limit: 20, before: 1491899995000},
          ]);
          expect(dispatched[dispatched.length - 2])
            .toEqual(actions.setMovementListWindow({next: 1491899994000, truncated: false, version: 21}));
          expect(store.movements.data.array).toEqual([]);
          expect(store.movements.next).toEqual(1491899994000);
        });

        it('stops loading on when an empty page has no cursor', async () => {
          listMock
            .mockResolvedValueOnce(answerOf([], {version: 9, next: 1491900000000}))
            .mockResolvedValueOnce(answerOf([], {version: 10, next: null}));

          const {done, store} = runWith(stateWith(), sagas.loadMovements, actions.loadMovements(true));
          await done;

          expect(listMock).toHaveBeenCalledTimes(2);
          expect(store.movements.next).toBeNull();
          expect(store.movements.version).toEqual(9);
        });

        it('does not load on in the filter\'s span (its answer is whole)', async () => {
          listMock.mockResolvedValue(answerOf([], {version: 9, next: 1491900000000, truncated: true}));

          const {done} = runWith(stateWith({filter: FILTER}), sagas.loadMovements, actions.loadMovements(true));
          await done;

          expect(listQueries()).toEqual([FILTER_SPAN]);
        });
      });

      describe('refreshMovementList', () => {
        const LISTED = [row('d1', 'departure', '10:00'), row('a1', 'arrival', '09:00')];
        const WINDOW = stateWith({
          data: sorted(LISTED),
          associatedMovements: associationsOf(LISTED),
          byKey: {a9: {key: 'a9'}},
          next: 1491890400000,
          version: 7,
        });

        it.each([
          ['before the first load (no version yet)', {...WINDOW, version: null}],
          ['while a load is running', {...WINDOW, loading: true}],
        ])('does nothing %s', async (label, before) => {
          const {done, dispatched} = runWith(before, sagas.refreshMovementList, false);
          await done;

          expect(versionMock).not.toHaveBeenCalled();
          expect(listMock).not.toHaveBeenCalled();
          expect(dispatched).toEqual([]);
        });

        it('asks only for the version while it is unchanged', async () => {
          versionMock.mockResolvedValue(7);

          const {done, dispatched} = runWith(WINDOW, sagas.refreshMovementList, false);
          await done;

          expect(versionMock).toHaveBeenCalledTimes(1);
          expect(listMock).not.toHaveBeenCalled();
          expect(dispatched).toEqual([]);
        });

        it('reads the loaded window again when the version changed', async () => {
          versionMock.mockResolvedValue(8);
          const rows = [row('d2', 'departure', '11:00'), row('d1', 'departure', '10:00', {remarks: 'changed'})];
          const answer = answerOf(rows, {version: 8, next: null});
          listMock.mockResolvedValue(answer);

          const {done, dispatched, store} = runWith(WINDOW, sagas.refreshMovementList, false);
          await done;

          // From the cursor on (inclusive): exactly the rows of the window.
          expect(listQueries()).toEqual([{from: 1491890400000}]);
          expect(dispatched).toEqual([
            actions.setAssociatedMovements(answer.associatedMovements, true),
            actions.setMovementListWindow({next: 1491890400000, truncated: false, version: 8}),
            actions.setMovements(sorted(rows)),
          ]);
          expect(store.movements.data.array.map((m: any) => m.key)).toEqual(['d2', 'd1']);
          expect(store.movements.data.getByKey('d1').remarks).toEqual('changed');
          expect(store.movements.version).toEqual(8);
          // as with the listeners, the loaded partners are kept
          expect(store.movements.byKey).toEqual({a9: {key: 'a9'}});
        });

        it('reads from the beginning of time when the window holds every movement', async () => {
          versionMock.mockResolvedValue(8);
          listMock.mockResolvedValue(answerOf(LISTED, {version: 8}));

          const {done, store} = runWith({...WINDOW, next: null}, sagas.refreshMovementList, false);
          await done;

          expect(listQueries()).toEqual([{from: 0}]);
          expect(store.movements.next).toBeNull();
        });

        it('reads the window without asking for the version when forced (after own writes)', async () => {
          listMock.mockResolvedValue(answerOf(LISTED, {version: 7}));

          const {done, dispatched} = runWith(WINDOW, sagas.refreshMovementList, true);
          await done;

          expect(versionMock).not.toHaveBeenCalled();
          expect(listQueries()).toEqual([{from: 1491890400000}]);
          expect(dispatched).toHaveLength(3);
        });

        // Meanwhile a page was appended, a row deleted, the filter changed
        // or a load started: the answer belongs to an old window. The stored
        // version stays old, so the next tick fetches again.
        it.each([
          ['the rows changed', (s: any) => ({...s, data: s.data.remove('a1')})],
          ['the cursor moved', (s: any) => ({...s, next: 1491880000000})],
          ['the filter changed', (s: any) => ({...s, filter: FILTER})],
          ['a load started', (s: any) => ({...s, loading: true})],
        ])('drops the answer when %s while it was read', async (label, change) => {
          versionMock.mockResolvedValue(8);
          let run: any;
          listMock.mockImplementation(() => {
            run.store.movements = change(run.store.movements);
            return Promise.resolve(answerOf(LISTED, {version: 8}));
          });

          run = runWith(WINDOW, sagas.refreshMovementList, false);
          await run.done;

          expect(listMock).toHaveBeenCalledTimes(1);
          expect(run.dispatched).toEqual([]);
          expect(run.store.movements.version).toEqual(7);
        });

        it('reads the filter\'s span again with its truncation', async () => {
          versionMock.mockResolvedValue(8);
          const answer = answerOf(LISTED, {version: 8, next: 1491900000000, truncated: true});
          listMock.mockResolvedValue(answer);

          const {done, dispatched} = runWith({...WINDOW, filter: FILTER, next: null}, sagas.refreshMovementList,
            false);
          await done;

          expect(listQueries()).toEqual([FILTER_SPAN]);
          expect(dispatched).toEqual([
            actions.setAssociatedMovements(answer.associatedMovements, true),
            actions.setMovementListWindow({next: null, truncated: true, version: 8}),
            actions.setMovements(sorted(LISTED)),
          ]);
        });

        it.each([true, false])('reads nothing for a filter whose start lies after its end (forced: %p)', async force => {
          versionMock.mockResolvedValue(8);

          const {done, dispatched} = runWith({...WINDOW, filter: INVERTED_FILTER, next: null},
            sagas.refreshMovementList, force);
          await done;

          expect(listMock).not.toHaveBeenCalled();
          expect(dispatched).toEqual([]);
        });

        // A window scrolled beyond one answer's cap: the spans join at the
        // server's cuts (each answer holds every movement in [next, to]), so
        // the window keeps its length and scroll position.
        it('reads a window longer than one answer in consecutive spans', async () => {
          versionMock.mockResolvedValue(8);
          const first = [row('d3', 'departure', '12:00')];
          const second = [row('d2', 'departure', '11:00')];
          const third = [row('d1', 'departure', '10:00'), row('a1', 'arrival', '09:00')];
          listMock
            .mockResolvedValueOnce(answerOf(first, {version: 8, next: 1491900000000, truncated: true}))
            .mockResolvedValueOnce(answerOf(second, {version: 9, next: 1491895000000, truncated: true}))
            .mockResolvedValueOnce(answerOf(third, {version: 10, next: null}));

          const {done, dispatched, store} = runWith(WINDOW, sagas.refreshMovementList, false);
          await done;

          expect(listQueries()).toEqual([
            {from: 1491890400000},
            {from: 1491890400000, to: 1491899999999},
            {from: 1491890400000, to: 1491894999999},
          ]);
          expect(dispatched).toEqual([
            actions.setAssociatedMovements(associationsOf([...first, ...second, ...third]), true),
            actions.setMovementListWindow({next: 1491890400000, truncated: false, version: 8}),
            actions.setMovements(sorted([...first, ...second, ...third])),
          ]);
          expect(store.movements.data.array.map((m: any) => m.key)).toEqual(['d3', 'd2', 'd1', 'a1']);
        });

        it('reads at most ten spans and then keeps the cursor of the last', async () => {
          versionMock.mockResolvedValue(8);
          let next = 1491990000000;
          listMock.mockImplementation(() => {
            next -= 1000;
            const n = listMock.mock.calls.length;
            return Promise.resolve(answerOf([row(`d${n}`, 'departure', `${String(n).padStart(2, '0')}:00`)],
              {version: 8, next, truncated: true}));
          });

          const {done, store} = runWith(WINDOW, sagas.refreshMovementList, false);
          await done;

          expect(listMock).toHaveBeenCalledTimes(sagas.MAX_REFRESH_CHUNKS);
          expect(listQueries()[9]).toEqual({from: 1491890400000, to: 1491989990999});
          expect(store.movements.next).toEqual(1491989990000);
          expect(store.movements.data.array).toHaveLength(10);
        });

        it('passes a failure on to the polling loop', async () => {
          const failure = new AppApiError('Failed', 500, null);
          versionMock.mockRejectedValue(failure);

          const {done, dispatched} = runWith(WINDOW, sagas.refreshMovementList, false);

          await expect(done).rejects.toBe(failure);
          expect(dispatched).toEqual([]);
        });
      });

      describe('isPollingControl', () => {
        it.each([
          ['the start', actions.startMovementPolling(), true],
          ['the stop', actions.stopMovementPolling(), true],
          ['a sign-out', firebaseAuthenticationEvent(null), true],
          ['a sign-in', firebaseAuthenticationEvent({uid: 'u1'}), false],
          ['a refresh', actions.refreshMovements(), false],
          ['a load', actions.loadMovements(true), false],
        ])('is %s: %p', (label, action, expected) => {
          expect(sagas.isPollingControl(action as any)).toBe(expected);
        });
      });

      // The loop through the real root saga, with fake timers.
      describe('pollMovements', () => {
        const LISTED = [row('d1', 'departure', '10:00')];
        let store: any;
        let channel: any;
        let task: any;
        let emitVisible: () => void;
        let closeVisibility: jest.Mock;

        const dispatch = (action: any) => {
          store.movements = movementsReducer(store.movements, action);
          channel.put(action);
        };

        const settle = async () => {
          for (let i = 0; i < 20; i++) {
            // eslint-disable-next-line no-await-in-loop
            await Promise.resolve();
          }
        };

        const advance = async (ms: number) => {
          await jest.advanceTimersByTimeAsync(ms);
          await settle();
        };

        beforeEach(() => {
          jest.useFakeTimers();
          store = {movements: stateWith({data: sorted(LISTED), next: null, version: 7})};
          channel = stdChannel();
          closeVisibility = jest.fn();
          (createVisibilityChannel as jest.Mock).mockImplementation(() => eventChannel(emitter => {
            emitVisible = () => emitter(true);
            return closeVisibility;
          }));
          (isDocumentHidden as jest.Mock).mockReturnValue(false);
          versionMock.mockResolvedValue(7);
          listMock.mockResolvedValue(answerOf(LISTED, {version: 8}));
          task = runSaga({
            channel,
            dispatch,
            getState: () => ({movements: store.movements, auth: {data: ADMIN}}),
          }, sagas.default);
        });

        afterEach(() => {
          task.cancel();
          jest.useRealTimers();
        });

        it('asks for the version every 15 s once started', async () => {
          await advance(15000);
          expect(versionMock).not.toHaveBeenCalled();

          dispatch(actions.startMovementPolling());
          await advance(14999);
          expect(versionMock).not.toHaveBeenCalled();

          await advance(1);
          expect(versionMock).toHaveBeenCalledTimes(1);
          expect(listMock).not.toHaveBeenCalled();

          await advance(15000);
          expect(versionMock).toHaveBeenCalledTimes(2);
        });

        it('reads the window again when the version changed', async () => {
          versionMock.mockResolvedValue(8);
          dispatch(actions.startMovementPolling());

          await advance(15000);

          expect(listQueries()).toEqual([{from: 0}]);
          expect(store.movements.version).toEqual(8);
        });

        it('reads the window at once on a refresh (after own writes), without the version', async () => {
          dispatch(actions.startMovementPolling());
          await settle();

          dispatch(actions.refreshMovements());
          await settle();

          expect(versionMock).not.toHaveBeenCalled();
          expect(listQueries()).toEqual([{from: 0}]);
        });

        it('ignores a refresh while no loop runs', async () => {
          dispatch(actions.refreshMovements());
          await settle();
          dispatch(actions.startMovementPolling());
          await settle();

          expect(listMock).not.toHaveBeenCalled();
          expect(versionMock).not.toHaveBeenCalled();
        });

        it('sends no request while the tab is hidden and asks at once when it becomes visible', async () => {
          (isDocumentHidden as jest.Mock).mockReturnValue(true);
          dispatch(actions.startMovementPolling());

          await advance(45000);
          expect(versionMock).not.toHaveBeenCalled();

          (isDocumentHidden as jest.Mock).mockReturnValue(false);
          emitVisible();
          await settle();

          expect(versionMock).toHaveBeenCalledTimes(1);
        });

        it('still reads the window on a refresh while the tab is hidden', async () => {
          (isDocumentHidden as jest.Mock).mockReturnValue(true);
          dispatch(actions.startMovementPolling());
          await settle();

          dispatch(actions.refreshMovements());
          await settle();

          expect(listMock).toHaveBeenCalledTimes(1);
        });

        it.each([
          ['a 401 of the version', () => versionMock.mockRejectedValue(new AppApiError('x', 401, null))],
          ['a 403 of the version', () => versionMock.mockRejectedValue(new AppApiError('x', 403, 'shared-session'))],
          ['a 401 of the list', () => {
            versionMock.mockResolvedValue(8);
            listMock.mockRejectedValue(new AppApiError('x', 401, null));
          }],
          ['a 403 of the list', () => {
            versionMock.mockResolvedValue(8);
            listMock.mockRejectedValue(new AppApiError('x', 403, 'shared-session'));
          }],
        ])('ends the loop on %s until the list starts it again', async (label, refuse) => {
          refuse();
          dispatch(actions.startMovementPolling());
          await advance(15000);
          expect(versionMock).toHaveBeenCalledTimes(1);

          await advance(60000);
          expect(versionMock).toHaveBeenCalledTimes(1);
          expect(logError).not.toHaveBeenCalled();
          expect(closeVisibility).toHaveBeenCalledTimes(1);

          versionMock.mockResolvedValue(7);
          dispatch(actions.startMovementPolling());
          await advance(15000);
          expect(versionMock).toHaveBeenCalledTimes(2);
        });

        it('logs other failures once per streak and keeps polling', async () => {
          const first = new TypeError('Failed to fetch');
          const second = new AppApiError('x', 500, null);
          versionMock
            .mockRejectedValueOnce(first)
            .mockRejectedValueOnce(first)
            .mockResolvedValueOnce(7)
            .mockRejectedValueOnce(second);
          dispatch(actions.startMovementPolling());

          await advance(15000);
          await advance(15000);
          expect(logError).toHaveBeenCalledTimes(1);
          expect(logError).toHaveBeenCalledWith('Failed to refresh movements', first);

          await advance(15000);
          await advance(15000);
          expect(versionMock).toHaveBeenCalledTimes(4);
          expect(logError).toHaveBeenCalledTimes(2);
          expect(logError).toHaveBeenLastCalledWith('Failed to refresh movements', second);
          // the list on screen is left as it is
          expect(store.movements.loadingFailed).toEqual(false);
        });

        it('loads the list again on the next poll when the first load failed, and clears the failure', async () => {
          store.movements = stateWith();
          listMock.mockRejectedValueOnce(new AppApiError('x', 500, null));
          dispatch(actions.loadMovements(true));
          await settle();
          expect(store.movements.loadingFailed).toEqual(true);
          expect(store.movements.version).toBeNull();

          dispatch(actions.startMovementPolling());
          await advance(15000);

          expect(listQueries()).toEqual([{limit: 20}, {limit: 20}]);
          expect(versionMock).not.toHaveBeenCalled();
          expect(store.movements.loadingFailed).toEqual(false);
          expect(store.movements.version).toEqual(8);
          expect(store.movements.data.array).toEqual(LISTED);

          // From then on the loop polls the version as usual
          versionMock.mockResolvedValue(8);
          await advance(15000);
          expect(versionMock).toHaveBeenCalledTimes(1);
          expect(listMock).toHaveBeenCalledTimes(2);
        });

        it('retries a failed first load also on a refresh, and keeps retrying while it fails', async () => {
          store.movements = stateWith({loadingFailed: true});
          listMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
          dispatch(actions.startMovementPolling());
          await settle();

          dispatch(actions.refreshMovements());
          await settle();
          expect(listQueries()).toEqual([{limit: 20}]);
          expect(store.movements.loadingFailed).toEqual(true);

          await advance(15000);
          expect(listQueries()).toEqual([{limit: 20}, {limit: 20}]);
          expect(store.movements.loadingFailed).toEqual(false);
        });

        // A session revoked elsewhere (the code sign-in revokes the other
        // sessions) or a shared session: the loop must not ask every 15 s.
        it.each([
          ['a 401', new AppApiError('x', 401, null)],
          ['a 403', new AppApiError('x', 403, 'shared-session')],
        ])('ends the loop when the retried first load gets %s', async (_label, refusal) => {
          store.movements = stateWith({loadingFailed: true});
          listMock.mockRejectedValue(refusal);
          dispatch(actions.startMovementPolling());

          await advance(15000);
          expect(listMock).toHaveBeenCalledTimes(1);
          expect(store.movements.loadingFailed).toEqual(true);
          expect(store.movements.loading).not.toEqual(true);

          await advance(60000);
          expect(listMock).toHaveBeenCalledTimes(1);
          expect(versionMock).not.toHaveBeenCalled();
          expect(logError).not.toHaveBeenCalled();
          expect(closeVisibility).toHaveBeenCalledTimes(1);
        });

        it('keeps retrying a first load that fails otherwise, logging once per streak', async () => {
          store.movements = stateWith({loadingFailed: true});
          const failure = new AppApiError('x', 500, null);
          listMock.mockRejectedValue(failure);
          dispatch(actions.startMovementPolling());

          await advance(15000);
          await advance(15000);
          await advance(15000);
          expect(listMock).toHaveBeenCalledTimes(3);
          expect(logError).toHaveBeenCalledTimes(1);
          expect(logError).toHaveBeenCalledWith('Failed to load movements', failure);
          expect(store.movements.loadingFailed).toEqual(true);
          expect(store.movements.loading).not.toEqual(true);

          // A success ends the streak: the next failure is logged again
          listMock.mockResolvedValueOnce(answerOf(LISTED, {version: 8}));
          await advance(15000);
          expect(store.movements.version).toEqual(8);
          versionMock.mockRejectedValueOnce(failure);
          await advance(15000);
          expect(logError).toHaveBeenCalledTimes(2);
        });

        it('does not retry while the tab is hidden', async () => {
          store.movements = stateWith({loadingFailed: true});
          (isDocumentHidden as jest.Mock).mockReturnValue(true);
          dispatch(actions.startMovementPolling());

          await advance(45000);

          expect(listMock).not.toHaveBeenCalled();
        });

        it('clears the failure of a load when a later refresh puts fresh rows on screen', async () => {
          store.movements = stateWith({data: sorted([]), next: null, version: 7, loadingFailed: true});
          versionMock.mockResolvedValue(8);
          dispatch(actions.startMovementPolling());

          await advance(15000);

          expect(listQueries()).toEqual([{from: 0}]);
          expect(store.movements.loadingFailed).toEqual(false);
          expect(store.movements.data.array).toEqual(LISTED);
        });

        // remote.ts aborts a hung request after its timeout.
        it('keeps polling after a request was aborted for its timeout', async () => {
          const aborted = new DOMException('The operation was aborted.', 'AbortError');
          versionMock.mockResolvedValueOnce(8).mockResolvedValueOnce(9);
          listMock.mockRejectedValueOnce(aborted);
          dispatch(actions.startMovementPolling());

          await advance(15000);
          expect(logError).toHaveBeenCalledWith('Failed to refresh movements', aborted);

          await advance(15000);
          expect(versionMock).toHaveBeenCalledTimes(2);
          expect(listMock).toHaveBeenCalledTimes(2);
        });

        it('stops on the stop (the list unmounted) and closes its channels', async () => {
          dispatch(actions.startMovementPolling());
          await settle();
          dispatch(actions.stopMovementPolling());
          await settle();

          expect(closeVisibility).toHaveBeenCalledTimes(1);

          await advance(60000);
          dispatch(actions.refreshMovements());
          await settle();
          expect(versionMock).not.toHaveBeenCalled();
          expect(listMock).not.toHaveBeenCalled();
        });

        it('stops on a sign-out, not on a sign-in', async () => {
          dispatch(actions.startMovementPolling());
          await settle();

          dispatch({type: FIREBASE_AUTHENTICATION_EVENT, payload: {authData: {uid: 'u2'}}});
          await advance(15000);
          expect(versionMock).toHaveBeenCalledTimes(1);

          dispatch(firebaseAuthenticationEvent(null));
          await advance(60000);
          expect(versionMock).toHaveBeenCalledTimes(1);
          expect(closeVisibility).toHaveBeenCalledTimes(1);
        });

        it('runs one loop only when started again', async () => {
          dispatch(actions.startMovementPolling());
          await advance(5000);
          dispatch(actions.startMovementPolling());
          await advance(10000);
          expect(versionMock).not.toHaveBeenCalled();

          await advance(5000);
          expect(versionMock).toHaveBeenCalledTimes(1);
          expect(createVisibilityChannel).toHaveBeenCalledTimes(2);
          expect(closeVisibility).toHaveBeenCalledTimes(1);
        });
      });

      describe('removeListedMovement', () => {
        it('removes a listed row', async () => {
          const listed = [row('d1', 'departure', '10:00'), row('a1', 'arrival', '09:00')];
          const {done, dispatched, store} = runWith(stateWith({data: sorted(listed)}),
            sagas.removeListedMovement, 'd1');
          await done;

          expect(dispatched).toEqual([actions.setMovements(sorted(listed).remove('d1'))]);
          expect(store.movements.data.array.map((m: any) => m.key)).toEqual(['a1']);
        });

        it('changes nothing for a row that is not listed', async () => {
          const {done, dispatched} = runWith(stateWith({data: sorted([row('a1', 'arrival', '09:00')])}),
            sagas.removeListedMovement, 'd1');
          await done;

          expect(dispatched).toEqual([]);
        });
      });

      describe('root saga', () => {
        const rootEffects = () => {
          const root = sagas.default();
          return (root.next().value as any).payload as any[];
        };

        it('watches the list, the polling and the rest without a channel', () => {
          const effects = rootEffects();

          expect(effects).toContainEqual(takeEvery(actions.LOAD_MOVEMENTS, sagas.loadMovements));
          expect(effects).toContainEqual(takeEvery(actions.SET_MOVEMENTS_FILTER, sagas.filterMovements));
          expect(effects).toContainEqual(takeEvery(actions.LOAD_MOVEMENT, sagas.loadMovement));
          expect(effects).toContainEqual(takeEvery(actions.DELETE_MOVEMENT, sagas.deleteMovement));
          expect(effects).toContainEqual(takeLatest(sagas.isPollingControl, sagas.pollMovements));
          expect(effects).toContainEqual(takeLatest(sagas.wizardInitPatterns(), sagas.initWizard));
          // The payment method is recorded by the server's payment route only
          const patterns = effects.map((e: any) => e.payload && e.payload.args && e.payload.args[0]);
          expect(patterns).not.toContain('SAVE_MOVEMENT_PAYMENT_METHOD');
        });

        it('has no live database listeners any more', () => {
          const effects = rootEffects();
          const patterns = effects.map((e: any) => e.payload && e.payload.args && e.payload.args[0]);

          expect(patterns).not.toContain('MOVEMENT_ADDED');
          expect(patterns).not.toContain('MOVEMENT_CHANGED');
          expect(patterns).not.toContain('MOVEMENT_DELETED');
          expect(patterns).not.toContain(FIREBASE_AUTHENTICATION_EVENT);
          expect(effects).toHaveLength(7);
          expect((sagas as any).monitorRef).toBeUndefined();
          expect((sagas as any).teardownOnAuthLost).toBeUndefined();
          expect((sagas as any).monitorAssociations).toBeUndefined();
        });
      });
    });
  });
});
