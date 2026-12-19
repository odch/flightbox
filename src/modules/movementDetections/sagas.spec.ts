import {all, call, delay, put, race, select, take, takeEvery, takeLatest} from 'redux-saga/effects';
import {eventChannel, runSaga, stdChannel} from 'redux-saga';
import * as actions from './actions';
import * as sagas from './sagas';
import * as remote from './remote';
import reducer, {initialState} from './reducer';
import {SAVE_MOVEMENT_SUCCESS, saveMovementSuccess} from '../movements/actions';
import {firebaseAuthenticationEvent} from '../auth/actions';
import {editTargetOf, finishPathSelector, rowSelector} from './selectors';
import {getIdToken} from '../../util/firebase';
import {AppApiError} from '../../util/appApi';
import {error as logError} from '../../util/log';
import {createVisibilityChannel, isDocumentHidden} from '../../util/visibilityChannel';
import {history} from '../../history';
import {DATE, dayData, rows} from './testFixtures';

jest.mock('../../util/firebase', () => ({
  __esModule: true,
  default: jest.fn(),
  getIdToken: jest.fn(),
}));
jest.mock('../../util/log', () => ({error: jest.fn()}));
jest.mock('../../history', () => ({history: {push: jest.fn(), replace: jest.fn()}}));
jest.mock('../../util/visibilityChannel', () => ({
  createVisibilityChannel: jest.fn(),
  isDocumentHidden: jest.fn(),
}));
jest.mock('./remote', () => ({
  loadDay: jest.fn(),
  loadDayVersion: jest.fn(),
  loadRow: jest.fn(),
  loadPilotHints: jest.fn(),
  loadLinkCandidates: jest.fn(),
  isRefusal: jest.fn(),
  isFinal: jest.fn(),
  InvalidDateError: jest.requireActual('./remote').InvalidDateError,
}));

/**
 * The operator check reads its day through the app API: the sagas poll
 * GET app/movement-detections/days/<date>/version and load the day when it
 * changed, instead of a live database listener. An own action keeps its row
 * pending until a day loaded after the action is on screen.
 */

const URL = 'https://europe-west1-test-project.cloudfunctions.net/api/v1/movement-detections/2026-07-14/actions';
const ID_TOKEN = 'test-token';
const ADMIN = {uid: 'admin-uid', email: 'admin@example.com', admin: true};

const loadDay = remote.loadDay as jest.Mock;
const loadDayVersion = remote.loadDayVersion as jest.Mock;

const refusalStatuses = [401, 403, 404];
const realIsRefusal = (e: unknown) => e instanceof AppApiError && refusalStatuses.includes(e.status);

// A channel-like object for the generator steps (take(channel) needs take
// and close).
const fakeChannel = () => ({take: jest.fn(), put: jest.fn(), flush: jest.fn(), close: jest.fn()});

const deferred = <T, >() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {promise, resolve, reject};
};

describe('modules', () => {
  describe('movementDetections', () => {
    describe('sagas', () => {
      beforeEach(() => {
        jest.clearAllMocks();
        (global as any).__FIREBASE_PROJECT_ID__ = 'test-project';
        global.fetch = jest.fn();
        (remote.isRefusal as jest.Mock).mockImplementation(realIsRefusal);
        (remote.isFinal as jest.Mock).mockImplementation(jest.requireActual('./remote').isFinal);
        (isDocumentHidden as jest.Mock).mockReturnValue(false);
      });

      it('registers the watchers', () => {
        const generator = sagas.default();
        expect(generator.next().value).toEqual(all([
          takeLatest([actions.WATCH_DAY_START, actions.SET_DATE], sagas.watchDay),
          takeEvery(actions.PERFORM_ACTION, sagas.performAction),
          takeEvery(actions.LOAD_PILOTS, sagas.loadPilots),
          takeLatest(actions.LOAD_LINK_CANDIDATES, sagas.loadLinkCandidates),
          takeEvery(actions.RECORD_FROM_ROW, sagas.recordFromRow),
          takeEvery(actions.EDIT_FROM_ROW, sagas.editFromRow),
          takeEvery(SAVE_MOVEMENT_SUCCESS, sagas.linkAfterSave),
        ]));
      });

      it('reads the database no more: no listener and no queries in the sagas', () => {
        const exported = sagas as any;
        expect(exported.createDayChannel).toBeUndefined();
        expect(exported.listenToDay).toBeUndefined();
        expect(exported.toPilotHints).toBeUndefined();
        expect(exported.toLinkCandidates).toBeUndefined();
        expect(exported.MAX_PILOT_HINTS).toBeUndefined();
      });

      describe('errorCode', () => {
        it('maps HTTP status codes', () => {
          expect(sagas.errorCode(400)).toBe('invalid_request');
          expect(sagas.errorCode(401)).toBe('forbidden');
          expect(sagas.errorCode(403)).toBe('forbidden');
          expect(sagas.errorCode(409)).toBe('conflict');
          expect(sagas.errorCode(500)).toBe('failed');
          expect(sagas.errorCode(404)).toBe('failed');
        });
      });

      describe('polling constants', () => {
        it('polls every 30 s with follow-ups at 3, 6 and 12 s and backs off from 5 s to 5 min', () => {
          expect(sagas.POLL_INTERVAL_MS).toBe(30000);
          expect(sagas.FOLLOW_UP_DELAYS_MS).toEqual([3000, 6000, 12000]);
          expect(sagas.RETRY_BASE_MS).toBe(5000);
          expect(sagas.MAX_RETRY_MS).toBe(300000);
          expect(sagas.REFRESH_WAIT_MS).toBe(35000);
        });
      });

      describe('nextDelay', () => {
        it.each([
          [0, 0, 30000],
          [0, 1, 3000],
          [0, 2, 6000],
          [0, 3, 12000],
          [0, 4, 30000],
          [0, 50, 30000],
          [1, 0, 5000],
          [2, 7, 10000],
          [3, 1, 20000],
          [4, 0, 40000],
          [5, 0, 80000],
          [6, 0, 160000],
          [7, 0, 300000],
          [8, 2, 300000],
          [40, 0, 300000],
        ])('waits for %i failures after %i polls %i ms', (failures, polls, expected) => {
          expect(sagas.nextDelay(failures, polls)).toBe(expected);
        });
      });

      describe('refresh request ids', () => {
        it('counts the requests up; the issued id does not count', () => {
          const first = sagas.requestRefreshId();
          expect(sagas.issuedRefreshId()).toBe(first);
          expect(sagas.issuedRefreshId()).toBe(first);
          expect(sagas.requestRefreshId()).toBe(first + 1);
          expect(sagas.issuedRefreshId()).toBe(first + 1);
        });

        it('takes a refreshed day of the id or a later one', () => {
          const isRefreshed = sagas.isRefreshedFor(5);
          expect(isRefreshed(actions.dayRefreshed(5))).toBe(true);
          expect(isRefreshed(actions.dayRefreshed(6))).toBe(true);
          expect(isRefreshed(actions.dayRefreshed(4))).toBe(false);
          expect(isRefreshed(actions.refreshDay(5))).toBe(false);
          expect(isRefreshed(actions.dayLoaded(null))).toBe(false);
        });
      });

      describe('isDayStop', () => {
        it('stops on unmount and sign-out', () => {
          expect(sagas.isDayStop(actions.watchDayStop())).toBe(true);
          expect(sagas.isDayStop(firebaseAuthenticationEvent(null))).toBe(true);
          expect(sagas.isDayStop(firebaseAuthenticationEvent(undefined))).toBe(true);
        });

        it('does not stop on a sign-in or other actions', () => {
          expect(sagas.isDayStop(firebaseAuthenticationEvent({uid: 'admin-uid'}))).toBe(false);
          expect(sagas.isDayStop(actions.watchDayStart())).toBe(false);
          expect(sagas.isDayStop(actions.setDate(DATE))).toBe(false);
          expect(sagas.isDayStop(actions.dayLoaded(null))).toBe(false);
          expect(sagas.isDayStop(actions.refreshDay(1))).toBe(false);
        });
      });

      describe('watchDay', () => {
        it('polls nothing for non-admins', () => {
          const generator = sagas.watchDay();
          expect(generator.next().value).toEqual(select(sagas.authSelector));
          expect(generator.next({uid: 'u', admin: false}).done).toBe(true);
        });

        it('polls nothing without auth data', () => {
          const generator = sagas.watchDay();
          generator.next();
          expect(generator.next(null).done).toBe(true);
        });

        it('polls the day of an admin until stopped', () => {
          const generator = sagas.watchDay();
          generator.next();
          expect(generator.next({uid: 'a', admin: true}).value).toEqual(select(sagas.dateSelector));
          expect(generator.next(DATE).value).toEqual(race({
            poll: call(sagas.pollDay, DATE),
            stop: take(sagas.isDayStop),
          }));
          expect(generator.next({stop: actions.watchDayStop()}).done).toBe(true);
        });
      });

      describe('pollDay', () => {
        let refreshes: ReturnType<typeof fakeChannel>;
        let visibility: ReturnType<typeof fakeChannel>;

        beforeEach(() => {
          refreshes = fakeChannel();
          visibility = fakeChannel();
        });

        const waitFor = (ms: number) => race({
          tick: delay(ms),
          refresh: take(refreshes as any),
          visible: take(visibility as any),
        });

        // Runs the loop to its first wait: the first load (no version call),
        // answered with `answer` while `issued` refresh requests were issued.
        const start = (answer: any = {version: 3, day: dayData}, issued = 0) => {
          const generator = sagas.pollDay(DATE);
          const channelEffect = generator.next().value as any;
          expect(channelEffect.type).toBe('ACTION_CHANNEL');
          expect(channelEffect.payload.pattern).toBe(actions.REFRESH_DAY);
          // A sliding buffer of one: a burst of requests loads once.
          const buffer = channelEffect.payload.buffer;
          buffer.put(actions.refreshDay(1));
          buffer.put(actions.refreshDay(2));
          expect(buffer.take()).toEqual(actions.refreshDay(2));
          expect(buffer.isEmpty()).toBe(true);

          expect(generator.next(refreshes).value).toEqual(call(createVisibilityChannel));
          expect(generator.next(visibility).value).toEqual(call(sagas.issuedRefreshId));
          expect(generator.next(issued).value).toEqual(call(remote.loadDay, DATE));
          expect(generator.next(answer).value).toEqual(put(actions.dayLoaded(answer.day)));
          return generator;
        };

        // A visible tick: the version is asked; `version` is its answer.
        const tickWithVersion = (generator: any, version: number | null, issued = 0) => {
          expect(generator.next({tick: true}).value).toEqual(call(sagas.issuedRefreshId));
          expect(generator.next(issued).value).toEqual(call(remote.loadDayVersion, DATE));
          return generator.next(version).value;
        };

        it('loads the day at once, then asks for the version after 3, 6 and 12 s and every 30 s', () => {
          const generator = start();
          expect(generator.next().value).toEqual(waitFor(3000));
          expect(tickWithVersion(generator, 3)).toEqual(waitFor(6000));
          expect(tickWithVersion(generator, 3)).toEqual(waitFor(12000));
          expect(tickWithVersion(generator, 3)).toEqual(waitFor(30000));
          expect(tickWithVersion(generator, 3)).toEqual(waitFor(30000));
          expect(loadDay).not.toHaveBeenCalled();
          expect(logError).not.toHaveBeenCalled();
        });

        it('loads the day again when the version changed', () => {
          const generator = start();
          generator.next();
          expect(tickWithVersion(generator, 4)).toEqual(call(remote.loadDay, DATE));
          const changed = {...dayData, match: {...dayData.match, summary: {...dayData.match!.summary!, detected: 1}}};
          expect(generator.next({version: 4, day: changed}).value).toEqual(put(actions.dayLoaded(changed)));
          expect(generator.next().value).toEqual(waitFor(6000));
        });

        it('loads the day when the version goes from null to a number and back', () => {
          const generator = start({version: null, day: null});
          generator.next();
          expect(tickWithVersion(generator, 3)).toEqual(call(remote.loadDay, DATE));
          expect(generator.next({version: 3, day: dayData}).value).toEqual(put(actions.dayLoaded(dayData)));
          generator.next();
          expect(tickWithVersion(generator, null)).toEqual(call(remote.loadDay, DATE));
          expect(generator.next({version: null, day: null}).value).toEqual(put(actions.dayLoaded(null)));
        });

        it('skips the ticks of a hidden tab without a request', () => {
          const generator = start();
          generator.next();
          (isDocumentHidden as jest.Mock).mockReturnValue(true);
          // No poll ran, so the follow-up of 3 s is still next.
          expect(generator.next({tick: true}).value).toEqual(waitFor(3000));
          expect(generator.next({tick: true}).value).toEqual(waitFor(3000));
        });

        it('asks for the version at once when the tab becomes visible', () => {
          const generator = start();
          generator.next();
          expect(generator.next({visible: true}).value).toEqual(call(sagas.issuedRefreshId));
          expect(generator.next(0).value).toEqual(call(remote.loadDayVersion, DATE));
        });

        it('loads the day in full on a refresh request, also hidden, and answers the request', () => {
          const generator = start();
          generator.next();
          (isDocumentHidden as jest.Mock).mockReturnValue(true);
          expect(generator.next({refresh: actions.refreshDay(4)}).value).toEqual(call(sagas.issuedRefreshId));
          expect(generator.next(4).value).toEqual(call(remote.loadDay, DATE));
          expect(generator.next({version: 4, day: dayData}).value).toEqual(put(actions.dayLoaded(dayData)));
          expect(generator.next().value).toEqual(put(actions.dayRefreshed(4)));
          expect(generator.next().value).toEqual(waitFor(6000));
          expect(loadDayVersion).not.toHaveBeenCalled();
        });

        it('answers a refresh request only once', () => {
          const generator = start();
          generator.next();
          generator.next({refresh: actions.refreshDay(4)});
          generator.next(4);
          generator.next({version: 4, day: dayData});
          expect(generator.next().value).toEqual(put(actions.dayRefreshed(4)));
          generator.next();
          // A later load while still only request 4 was issued
          expect(tickWithVersion(generator, 5, 4)).toEqual(call(remote.loadDay, DATE));
          expect(generator.next({version: 5, day: dayData}).value).toEqual(put(actions.dayLoaded(dayData)));
          expect(generator.next().value).toEqual(waitFor(12000));
        });

        it('answers a request issued before the loop with its first load', () => {
          const generator = start({version: 3, day: dayData}, 9);
          expect(generator.next().value).toEqual(put(actions.dayRefreshed(9)));
          expect(generator.next().value).toEqual(waitFor(3000));
        });

        it('keeps a refresh whose load failed and loads in full again at the retry', () => {
          const generator = start();
          generator.next();
          generator.next({refresh: actions.refreshDay(5)});
          expect(generator.next(5).value).toEqual(call(remote.loadDay, DATE));
          expect(generator.throw(new TypeError('Failed to fetch')).value).toEqual(waitFor(5000));
          (isDocumentHidden as jest.Mock).mockReturnValue(true);
          expect(generator.next({tick: true}).value).toEqual(call(sagas.issuedRefreshId));
          expect(generator.next(5).value).toEqual(call(remote.loadDay, DATE));
          expect(generator.next({version: 4, day: dayData}).value).toEqual(put(actions.dayLoaded(dayData)));
          expect(generator.next().value).toEqual(put(actions.dayRefreshed(5)));
          expect(loadDayVersion).not.toHaveBeenCalled();
        });

        it.each([[401], [403], [404]])('shows no data and ends on %i of the version', status => {
          const generator = start();
          generator.next();
          generator.next({tick: true});
          generator.next(0);
          expect(generator.throw(new AppApiError('Failed', status, null)).value).toEqual(put(actions.dayLoaded(null)));
          expect(generator.next().done).toBe(true);
          expect(refreshes.close).toHaveBeenCalledTimes(1);
          expect(visibility.close).toHaveBeenCalledTimes(1);
          expect(logError).not.toHaveBeenCalled();
        });

        it.each([[401], [403], [404]])('shows no data and ends on %i of the first load', status => {
          const generator = sagas.pollDay(DATE);
          generator.next();
          generator.next(refreshes);
          generator.next(visibility);
          generator.next(0);
          expect(generator.throw(new AppApiError('Failed', status, 'movement-detection-not-visible')).value)
            .toEqual(put(actions.dayLoaded(null)));
          expect(generator.next().done).toBe(true);
          expect(refreshes.close).toHaveBeenCalledTimes(1);
          expect(visibility.close).toHaveBeenCalledTimes(1);
        });

        it('keeps the day on transient failures, logs once and backs off', () => {
          const generator = sagas.pollDay(DATE);
          generator.next();
          generator.next(refreshes);
          generator.next(visibility);
          generator.next(0);
          const delays: any[] = [];
          const failures = [
            new AppApiError('Failed', 500, null), new TypeError('Failed to fetch'),
            new AppApiError('Failed', 503, null), new TypeError('Failed to fetch'),
            new TypeError('Failed to fetch'), new TypeError('Failed to fetch'),
            new TypeError('Failed to fetch'), new TypeError('Failed to fetch'),
          ];
          failures.forEach(failure => {
            const wait = generator.throw(failure).value;
            delays.push(wait);
            // Still the first load: in full, no version call
            expect(generator.next({tick: true}).value).toEqual(call(sagas.issuedRefreshId));
            expect(generator.next(0).value).toEqual(call(remote.loadDay, DATE));
          });
          expect(delays).toEqual([5000, 10000, 20000, 40000, 80000, 160000, 300000, 300000].map(waitFor));
          expect(logError).toHaveBeenCalledTimes(1);
          expect((logError as jest.Mock).mock.calls[0][0]).toBe('Failed to load the movement detection day');
          expect((logError as jest.Mock).mock.calls[0][1].message).toContain('HTTP 500');
          // A success ends the backoff: the follow-up of the first poll
          expect(generator.next({version: 3, day: dayData}).value).toEqual(put(actions.dayLoaded(dayData)));
          expect(generator.next().value).toEqual(waitFor(3000));
          // A new failure streak logs again
          generator.next({tick: true});
          generator.next(0);
          expect(generator.throw(new TypeError('Failed to fetch')).value).toEqual(waitFor(5000));
          expect(logError).toHaveBeenCalledTimes(2);
        });

        it('logs the status of a failed poll, not the message of the error', () => {
          const generator = start();
          generator.next();
          generator.next({tick: true});
          generator.next(0);
          const failure = new AppApiError(`Failed to GET app/movement-detections/days/${DATE}/version: 503`, 503, null);
          expect(generator.throw(failure).value).toEqual(waitFor(5000));
          expect(logError).toHaveBeenCalledTimes(1);
          const logged = (logError as jest.Mock).mock.calls[0][1].message;
          expect(logged).toContain('HTTP 503');
          expect(logged).not.toContain('app/movement-detections');
        });

        it('closes both channels when cancelled', () => {
          const generator = start();
          generator.next();
          generator.return(undefined);
          expect(refreshes.close).toHaveBeenCalledTimes(1);
          expect(visibility.close).toHaveBeenCalledTimes(1);
        });
      });

      describe('refreshAndWait', () => {
        it('asks the loop for the day and waits for a day loaded after the request, at most 35 s', () => {
          const generator = sagas.refreshAndWait();
          expect(generator.next().value).toEqual(call(sagas.requestRefreshId));
          expect(generator.next(7).value).toEqual(put(actions.refreshDay(7)));
          const raceEffect = generator.next().value as any;
          expect(raceEffect.type).toBe('RACE');
          expect(Object.keys(raceEffect.payload).sort()).toEqual(['refreshed', 'timeout']);
          expect(raceEffect.payload.timeout).toEqual(delay(sagas.REFRESH_WAIT_MS));
          expect(raceEffect.payload.refreshed.type).toBe('TAKE');
          const pattern = raceEffect.payload.refreshed.payload.pattern;
          expect(pattern(actions.dayRefreshed(7))).toBe(true);
          expect(pattern(actions.dayRefreshed(8))).toBe(true);
          expect(pattern(actions.dayRefreshed(6))).toBe(false);
          expect(generator.next({refreshed: actions.dayRefreshed(7)}).done).toBe(true);
        });
      });

      describe('the day polling with the saga runtime', () => {
        const OTHER_DATE = '2026-07-13';
        const PAYLOAD = {action: 'contact' as const, detectionIds: ['a', 'b']};
        let channel: ReturnType<typeof stdChannel>;
        let state: any;
        let dispatched: any[];
        let task: any;
        let emitVisible: () => void;
        let closeVisibility: jest.Mock;

        const dispatch = (action: any) => {
          dispatched.push(action);
          state = {...state, movementDetections: reducer(state.movementDetections, action)};
          channel.put(action);
        };

        const settle = async () => {
          for (let i = 0; i < 30; i++) {
            // eslint-disable-next-line no-await-in-loop
            await Promise.resolve();
          }
        };

        const advance = async (ms: number) => {
          await jest.advanceTimersByTimeAsync(ms);
          await settle();
        };

        const pending = () => state.movementDetections.pendingActions['a,b'] === true;
        const typesSince = (type: string) => {
          const types = dispatched.map(action => action.type);
          return types.slice(types.indexOf(type));
        };

        const run = (auth: any = ADMIN) => {
          state = {auth: {data: auth}, movementDetections: {...initialState(), date: DATE}};
          task = runSaga({channel, dispatch, getState: () => state}, sagas.default);
        };

        beforeEach(() => {
          jest.useFakeTimers();
          channel = stdChannel();
          dispatched = [];
          closeVisibility = jest.fn();
          (createVisibilityChannel as jest.Mock).mockImplementation(() => eventChannel(emitter => {
            emitVisible = () => emitter(true);
            return closeVisibility;
          }));
          (getIdToken as jest.Mock).mockResolvedValue(ID_TOKEN);
          (global.fetch as jest.Mock).mockResolvedValue({ok: true, status: 200});
          loadDay.mockResolvedValue({version: 3, day: dayData});
          loadDayVersion.mockResolvedValue(3);
        });

        afterEach(() => {
          task.cancel();
          jest.useRealTimers();
        });

        it('loads the day on start, then asks for the version after 3, 9 and 21 s and every 30 s', async () => {
          run();
          dispatch(actions.watchDayStart());
          await settle();
          expect(loadDay).toHaveBeenCalledTimes(1);
          expect(loadDay).toHaveBeenCalledWith(DATE);
          expect(loadDayVersion).not.toHaveBeenCalled();
          expect(state.movementDetections.day).toEqual({loading: false, data: dayData});

          await advance(2999);
          expect(loadDayVersion).toHaveBeenCalledTimes(0);
          await advance(1);
          expect(loadDayVersion).toHaveBeenCalledTimes(1);
          await advance(5999);
          expect(loadDayVersion).toHaveBeenCalledTimes(1);
          await advance(1);
          expect(loadDayVersion).toHaveBeenCalledTimes(2);
          await advance(11999);
          expect(loadDayVersion).toHaveBeenCalledTimes(2);
          await advance(1);
          expect(loadDayVersion).toHaveBeenCalledTimes(3);
          await advance(29999);
          expect(loadDayVersion).toHaveBeenCalledTimes(3);
          await advance(1);
          expect(loadDayVersion).toHaveBeenCalledTimes(4);
          await advance(30000);
          expect(loadDayVersion).toHaveBeenCalledTimes(5);
          expect(loadDayVersion.mock.calls.every(([date]) => date === DATE)).toBe(true);
          expect(loadDay).toHaveBeenCalledTimes(1);
        });

        it('loads the day again when the version changed', async () => {
          run();
          dispatch(actions.watchDayStart());
          await settle();
          const changed = {...dayData, match: {...dayData.match, summary: {...dayData.match!.summary!, detected: 1}}};
          loadDayVersion.mockResolvedValue(4);
          loadDay.mockResolvedValue({version: 4, day: changed});
          await advance(3000);
          expect(loadDay).toHaveBeenCalledTimes(2);
          expect(state.movementDetections.day.data).toEqual(changed);
          await advance(6000);
          expect(loadDay).toHaveBeenCalledTimes(2);
        });

        it('loads the day at once on a refresh request, without the version', async () => {
          run();
          dispatch(actions.watchDayStart());
          await settle();
          const id = sagas.requestRefreshId();
          dispatch(actions.refreshDay(id));
          await settle();
          expect(loadDay).toHaveBeenCalledTimes(2);
          expect(loadDayVersion).not.toHaveBeenCalled();
          expect(dispatched).toContainEqual(actions.dayRefreshed(id));
        });

        it('asks for nothing while the tab is hidden and at once when it becomes visible', async () => {
          run();
          dispatch(actions.watchDayStart());
          await settle();
          (isDocumentHidden as jest.Mock).mockReturnValue(true);
          await advance(120000);
          expect(loadDayVersion).not.toHaveBeenCalled();
          (isDocumentHidden as jest.Mock).mockReturnValue(false);
          emitVisible();
          await settle();
          expect(loadDayVersion).toHaveBeenCalledTimes(1);
        });

        it('loads the new date when the date changes and stops polling the old one', async () => {
          run();
          dispatch(actions.watchDayStart());
          await settle();
          dispatch(actions.setDate(OTHER_DATE));
          await settle();
          expect(loadDay).toHaveBeenLastCalledWith(OTHER_DATE);
          expect(closeVisibility).toHaveBeenCalledTimes(1);
          await advance(3000);
          expect(loadDayVersion).toHaveBeenCalledTimes(1);
          expect(loadDayVersion).toHaveBeenCalledWith(OTHER_DATE);
        });

        it.each([
          ['the unmount', actions.watchDayStop()],
          ['a sign-out', firebaseAuthenticationEvent(null)],
        ])('ends the polling on %s', async (label, stop) => {
          run();
          dispatch(actions.watchDayStart());
          await settle();
          dispatch(stop);
          await settle();
          expect(closeVisibility).toHaveBeenCalledTimes(1);
          await advance(300000);
          expect(loadDayVersion).not.toHaveBeenCalled();
          expect(loadDay).toHaveBeenCalledTimes(1);
        });

        it('polls nothing for a non-admin', async () => {
          run({uid: 'pilot-uid', admin: false});
          dispatch(actions.watchDayStart());
          await advance(120000);
          expect(loadDay).not.toHaveBeenCalled();
          expect(loadDayVersion).not.toHaveBeenCalled();
        });

        it('shows no data and stops when the API refuses', async () => {
          run();
          dispatch(actions.watchDayStart());
          await settle();
          loadDayVersion.mockRejectedValue(new AppApiError('Failed', 403, 'movement-detection-not-visible'));
          await advance(3000);
          expect(state.movementDetections.day.data).toBeNull();
          await advance(300000);
          expect(loadDayVersion).toHaveBeenCalledTimes(1);
          expect(loadDay).toHaveBeenCalledTimes(1);
        });

        // Asking again cannot help: the old listener answered no data for such
        // a day at once.
        it('shows no data and stops when the API finds the date invalid', async () => {
          loadDay.mockRejectedValue(new AppApiError('Failed', 400, 'validation-failed'));
          run();
          dispatch(actions.watchDayStart());
          await settle();
          expect(state.movementDetections.day).toEqual({loading: false, data: null});
          await advance(600000);
          expect(loadDay).toHaveBeenCalledTimes(1);
          expect(loadDayVersion).not.toHaveBeenCalled();
        });

        it('shows no data and stops for a date the client does not send', async () => {
          loadDay.mockRejectedValue(new remote.InvalidDateError());
          run();
          dispatch(actions.watchDayStart());
          await settle();
          expect(state.movementDetections.day).toEqual({loading: false, data: null});
          await advance(600000);
          expect(loadDay).toHaveBeenCalledTimes(1);
          expect(loadDayVersion).not.toHaveBeenCalled();
        });

        it('polls again when the check is opened again after a refusal', async () => {
          run();
          dispatch(actions.watchDayStart());
          await settle();
          loadDayVersion.mockRejectedValueOnce(new AppApiError('Failed', 404, null));
          await advance(3000);
          expect(state.movementDetections.day).toEqual({loading: false, data: null});

          dispatch(actions.watchDayStop());
          dispatch(actions.watchDayStart());
          await settle();
          expect(loadDay).toHaveBeenCalledTimes(2);
          expect(state.movementDetections.day).toEqual({loading: false, data: dayData});
          await advance(3000);
          expect(loadDayVersion).toHaveBeenCalledTimes(2);
        });

        it('keeps the day on screen when a poll fails and asks again 5 s later', async () => {
          run();
          dispatch(actions.watchDayStart());
          await settle();
          loadDayVersion.mockRejectedValueOnce(new TypeError('Failed to fetch'));
          await advance(3000);
          expect(loadDayVersion).toHaveBeenCalledTimes(1);
          expect(state.movementDetections.day).toEqual({loading: false, data: dayData});
          expect(logError).toHaveBeenCalledTimes(1);
          await advance(4999);
          expect(loadDayVersion).toHaveBeenCalledTimes(1);
          await advance(1);
          expect(loadDayVersion).toHaveBeenCalledTimes(2);
          expect(loadDay).toHaveBeenCalledTimes(1);
          expect(state.movementDetections.day).toEqual({loading: false, data: dayData});
          // The failure did not stop the other sagas
          dispatch(actions.performAction(PAYLOAD));
          await settle();
          expect(global.fetch).toHaveBeenCalledWith(URL, expect.objectContaining({method: 'POST'}));
        });

        it('keeps the spinner when the first load fails and shows the day of the retry', async () => {
          loadDay.mockRejectedValueOnce(new AppApiError('Failed', 500, null));
          run();
          dispatch(actions.watchDayStart());
          await settle();
          expect(state.movementDetections.day).toEqual({loading: true, data: null});
          await advance(5000);
          expect(loadDay).toHaveBeenCalledTimes(2);
          expect(loadDayVersion).not.toHaveBeenCalled();
          expect(state.movementDetections.day).toEqual({loading: false, data: dayData});
        });

        describe('the pending state of an own action', () => {
          it('stays until the day loaded after the action is on screen', async () => {
            run();
            dispatch(actions.watchDayStart());
            await settle();
            const refreshed = deferred<any>();
            loadDay.mockReturnValueOnce(refreshed.promise);

            dispatch(actions.performAction(PAYLOAD));
            await settle();
            expect(global.fetch).toHaveBeenCalledWith(URL, expect.objectContaining({method: 'POST'}));
            expect(loadDay).toHaveBeenCalledTimes(2);
            expect(pending()).toBe(true);

            refreshed.resolve({version: 4, day: dayData});
            await settle();
            expect(pending()).toBe(false);
            expect(typesSince(actions.PERFORM_ACTION)).toEqual([
              actions.PERFORM_ACTION, actions.REFRESH_DAY, actions.DAY_LOADED, actions.DAY_REFRESHED,
              actions.ACTION_SUCCEEDED,
            ]);
          });

          it('stays through a load that was already running when the action answered', async () => {
            run();
            dispatch(actions.watchDayStart());
            await settle();
            const posted = deferred<any>();
            const tickLoad = deferred<any>();
            const refreshLoad = deferred<any>();
            (global.fetch as jest.Mock).mockReturnValueOnce(posted.promise);
            loadDayVersion.mockResolvedValue(4);
            loadDay.mockReturnValueOnce(tickLoad.promise).mockReturnValueOnce(refreshLoad.promise);

            dispatch(actions.performAction(PAYLOAD));
            await advance(3000);
            expect(loadDay).toHaveBeenCalledTimes(2);
            posted.resolve({ok: true, status: 200});
            await settle();
            expect(pending()).toBe(true);

            tickLoad.resolve({version: 4, day: dayData});
            await settle();
            expect(pending()).toBe(true);
            expect(loadDay).toHaveBeenCalledTimes(3);

            refreshLoad.resolve({version: 4, day: dayData});
            await settle();
            expect(pending()).toBe(false);
            expect(typesSince(actions.PERFORM_ACTION)).toEqual([
              actions.PERFORM_ACTION, actions.REFRESH_DAY, actions.DAY_LOADED, actions.DAY_LOADED,
              actions.DAY_REFRESHED, actions.ACTION_SUCCEEDED,
            ]);
          });

          it('stays when the refresh load fails, until the retry 5 s later loads the day', async () => {
            run();
            dispatch(actions.watchDayStart());
            await settle();
            loadDay.mockRejectedValueOnce(new TypeError('Failed to fetch'));

            dispatch(actions.performAction(PAYLOAD));
            await settle();
            expect(loadDay).toHaveBeenCalledTimes(2);
            expect(pending()).toBe(true);
            await advance(4999);
            expect(pending()).toBe(true);
            await advance(1);
            expect(loadDay).toHaveBeenCalledTimes(3);
            expect(loadDayVersion).not.toHaveBeenCalled();
            expect(pending()).toBe(false);
          });

          it('is cleared by the first load of the next loop when no loop ran', async () => {
            run();
            dispatch(actions.watchDayStart());
            await settle();
            dispatch(actions.watchDayStop());
            await settle();

            dispatch(actions.performAction(PAYLOAD));
            await settle();
            expect(pending()).toBe(true);
            expect(loadDay).toHaveBeenCalledTimes(1);

            dispatch(actions.watchDayStart());
            await settle();
            expect(loadDay).toHaveBeenCalledTimes(2);
            expect(pending()).toBe(false);
          });

          it('is cleared after 35 s when no loop answers', async () => {
            run();
            dispatch(actions.performAction(PAYLOAD));
            await settle();
            expect(pending()).toBe(true);
            await advance(34999);
            expect(pending()).toBe(true);
            await advance(1);
            expect(pending()).toBe(false);
            expect(state.movementDetections.actionError).toBeNull();
          });

          it('is cleared at once for a failed action, and the day is loaded again', async () => {
            run();
            dispatch(actions.watchDayStart());
            await settle();
            (global.fetch as jest.Mock).mockRejectedValueOnce(new TypeError('Failed to fetch'));

            dispatch(actions.performAction(PAYLOAD));
            await settle();
            expect(pending()).toBe(false);
            expect(state.movementDetections.actionError).toEqual(expect.objectContaining({key: 'a,b', code: 'failed'}));
            expect(loadDay).toHaveBeenCalledTimes(2);
          });
        });
      });

      describe('toRequestBody', () => {
        it('sends only the given fields and no empty note', () => {
          expect(sagas.toRequestBody({action: 'contact', detectionIds: ['a'], note: '  '})).toEqual({
            action: 'contact',
            detectionIds: ['a'],
          });
          expect(sagas.toRequestBody({
            action: 'close',
            detectionIds: ['a', 'b'],
            note: ' x ',
            resolution: 'false_alarm',
            reason: 'other',
          })).toEqual({action: 'close', detectionIds: ['a', 'b'], note: 'x', resolution: 'false_alarm', reason: 'other'});
          expect(sagas.toRequestBody({
            action: 'link',
            detectionIds: ['a'],
            movement: {type: 'arrival', key: 'k', extra: 1} as any,
          })).toEqual({action: 'link', detectionIds: ['a'], movement: {type: 'arrival', key: 'k'}});
        });
      });

      describe('postAction', () => {
        const payload = {action: 'contact' as const, detectionIds: ['adsb_icao_4b1a2c_T_29712345'], note: 'Angerufen'};

        it('posts the action with the id token and returns null on success', () => {
          const generator = sagas.postAction(DATE, payload);
          expect(generator.next().value).toEqual(call(getIdToken));
          expect(generator.next(ID_TOKEN).value).toEqual(call(fetch, URL, {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${ID_TOKEN}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({action: 'contact', detectionIds: ['adsb_icao_4b1a2c_T_29712345'], note: 'Angerufen'}),
          }));
          const result = generator.next({ok: true, status: 200});
          expect(result).toEqual({done: true, value: null});
          expect(logError).not.toHaveBeenCalled();
        });

        it('maps 409 to conflict and logs the status only', () => {
          const generator = sagas.postAction(DATE, payload);
          generator.next();
          generator.next(ID_TOKEN);
          const response = {ok: false, status: 409, json: jest.fn()};
          expect(generator.next(response)).toEqual({done: true, value: 'conflict'});
          expect(response.json).not.toHaveBeenCalled();
          const logged = (logError as jest.Mock).mock.calls[0][1];
          expect(logged.message).toContain('HTTP 409');
          expect(logged.message).not.toContain('Angerufen');
        });

        it('returns failed on a network error', () => {
          const generator = sagas.postAction(DATE, payload);
          generator.next();
          generator.next(ID_TOKEN);
          expect(generator.throw(new TypeError('Failed to fetch'))).toEqual({done: true, value: 'failed'});
          expect((logError as jest.Mock).mock.calls[0][1].message).toContain('TypeError');
          expect((logError as jest.Mock).mock.calls[0][1].message).not.toContain('Failed to fetch');
        });
      });

      describe('performAction', () => {
        const payload = {action: 'reopen' as const, detectionIds: ['a', 'b']};

        const posted = (code: string | null) => {
          const generator = sagas.performAction(actions.performAction(payload));
          expect(generator.next().value).toEqual(select(sagas.dateSelector));
          expect(generator.next(DATE).value).toEqual(call(sagas.postAction, DATE, payload));
          return {generator, next: generator.next(code).value};
        };

        it('keeps the row pending until the refreshed day is on screen, then reports success', () => {
          const {generator, next} = posted(null);
          expect(next).toEqual(call(sagas.refreshAndWait));
          expect(generator.next().value).toEqual(put(actions.actionSucceeded('a,b')));
          expect(generator.next().done).toBe(true);
        });

        it('shows a conflict with the current day', () => {
          const {generator, next} = posted('conflict');
          expect(next).toEqual(call(sagas.refreshAndWait));
          expect(generator.next().value).toEqual(put(actions.actionFailed('a,b', 'conflict')));
          expect(generator.next().done).toBe(true);
        });

        it('shows a failure at once and asks for the day without waiting', () => {
          const {generator, next} = posted('failed');
          expect(next).toEqual(call(sagas.requestRefreshId));
          expect(generator.next(12).value).toEqual(put(actions.refreshDay(12)));
          expect(generator.next().value).toEqual(put(actions.actionFailed('a,b', 'failed')));
          expect(generator.next().done).toBe(true);
        });

        it.each([['forbidden'], ['invalid_request']])('reports %s without a refresh', code => {
          const {generator, next} = posted(code);
          expect(next).toEqual(put(actions.actionFailed('a,b', code as any)));
          expect(generator.next().done).toBe(true);
        });

        it('reports a network error as failed (end to end with postAction)', async () => {
          (getIdToken as jest.Mock).mockResolvedValue(ID_TOKEN);
          (global.fetch as jest.Mock).mockRejectedValue(new TypeError('Failed to fetch'));
          const dispatched: any[] = [];
          await runSaga({
            getState: () => ({movementDetections: {date: DATE}}),
            dispatch: (action: any) => dispatched.push(action),
          }, sagas.performAction, actions.performAction(payload)).toPromise();
          expect(dispatched).toEqual([
            {type: actions.REFRESH_DAY, payload: {id: expect.any(Number)}},
            actions.actionFailed('a,b', 'failed'),
          ]);
          expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe(URL);
        });
      });

      describe('loadPilots', () => {
        const HINTS = [
          {firstname: 'Erika', lastname: 'Muster', email: 'erika@example.ch', lastDate: '2026-07-10'},
          {firstname: 'Max', lastname: 'Beispiel', lastDate: '2026-07-05'},
        ];

        it('loads the pilot hints of the registration from the API', () => {
          const generator = sagas.loadPilots(actions.loadPilots('HBXYZ'));
          expect(generator.next().value).toEqual(call(remote.loadPilotHints, 'HBXYZ'));
          expect(generator.next(HINTS).value).toEqual(put(actions.pilotsLoaded('HBXYZ', HINTS)));
          expect(generator.next().done).toBe(true);
        });

        it('passes an empty list on', () => {
          const generator = sagas.loadPilots(actions.loadPilots('HBXYZ'));
          generator.next();
          expect(generator.next([]).value).toEqual(put(actions.pilotsLoaded('HBXYZ', [])));
        });

        it('reports and logs a failure', () => {
          const generator = sagas.loadPilots(actions.loadPilots('HBXYZ'));
          generator.next();
          expect(generator.throw(new AppApiError('Failed', 500, null)).value)
            .toEqual(put(actions.pilotsLoaded('HBXYZ', null)));
          expect(logError).toHaveBeenCalledTimes(1);
          expect((logError as jest.Mock).mock.calls[0][0]).toBe('Failed to load recent pilots');
        });

        it('logs neither the registration nor the message of the error', () => {
          const generator = sagas.loadPilots(actions.loadPilots('HBXYZ'));
          generator.next();
          generator.throw(new AppApiError(
            'Failed to GET app/movement-detections/pilot-hints?registration=HBXYZ: 500', 500, null));
          const logged = (logError as jest.Mock).mock.calls[0][1].message;
          expect(logged).toContain('HTTP 500');
          expect(logged).not.toContain('HBXYZ');
          expect(logged).not.toContain('registration');
        });
      });

      describe('loadLinkCandidates', () => {
        const CANDIDATES = [
          {type: 'arrival', key: 'arr1', time: '10:00', immatriculation: 'HBTST1', route: 'circuits', landingCount: 3},
          {type: 'departure', key: 'dep1', time: '11:30', immatriculation: 'HBXYZ', runway: '30', route: 'W'},
        ];

        it('loads the candidates of the day from the API', () => {
          const generator = sagas.loadLinkCandidates(actions.loadLinkCandidates(DATE));
          expect(generator.next().value).toEqual(call(remote.loadLinkCandidates, DATE));
          expect(generator.next(CANDIDATES).value).toEqual(put(actions.linkCandidatesLoaded(DATE, CANDIDATES as any)));
          expect(generator.next().done).toBe(true);
        });

        it('reports an empty list on failure and logs it', () => {
          const generator = sagas.loadLinkCandidates(actions.loadLinkCandidates(DATE));
          generator.next();
          expect(generator.throw(new Error('x')).value).toEqual(put(actions.linkCandidatesLoaded(DATE, [])));
          expect(logError).toHaveBeenCalledTimes(1);
        });

        it('logs the status of a refusal, not the message of the error', () => {
          const generator = sagas.loadLinkCandidates(actions.loadLinkCandidates(DATE));
          generator.next();
          generator.throw(new AppApiError(
            `Failed to GET app/movement-detections/days/${DATE}/link-candidates: 403`, 403, 'admin-required'));
          const logged = (logError as jest.Mock).mock.calls[0][1].message;
          expect(logged).toContain('HTTP 403');
          expect(logged).not.toContain('app/movement-detections');
        });
      });

      describe('recordFromRow', () => {
        const rowId = 'd_adsb_icao_4b1a2c_T_29712345';

        it('replaces the admin entry and opens the prefilled wizard', () => {
          const generator = sagas.recordFromRow(actions.recordFromRow(rowId));
          expect(generator.next().value).toEqual(select(rowSelector, rowId));
          expect(generator.next(rows[rowId]).value).toEqual(select(sagas.dateSelector));
          expect(generator.next(DATE).done).toBe(true);

          expect(history.replace).toHaveBeenCalledWith('/admin?tab=operator-check');
          expect(history.push).toHaveBeenCalledWith(`/departure/new/detection/2026-07-14/${rowId}`);
          expect((history.replace as jest.Mock).mock.invocationCallOrder[0])
            .toBeLessThan((history.push as jest.Mock).mock.invocationCallOrder[0]);
        });

        it('does nothing for a row without prefill', () => {
          const generator = sagas.recordFromRow(actions.recordFromRow('c_arrival_-Narr1'));
          generator.next();
          expect(generator.next(rows['c_arrival_-Narr1']).done).toBe(true);
          expect(history.push).not.toHaveBeenCalled();
          expect(history.replace).not.toHaveBeenCalled();
        });
      });

      describe('editFromRow', () => {
        it('opens the movement of the row', () => {
          const generator = sagas.editFromRow(actions.editFromRow('c_arrival_-Narr1'));
          expect(generator.next().value).toEqual(select(rowSelector, 'c_arrival_-Narr1'));
          expect(generator.next(rows['c_arrival_-Narr1']).done).toBe(true);
          expect(history.replace).toHaveBeenCalledWith('/admin?tab=operator-check');
          expect(history.push).toHaveBeenCalledWith('/arrival/-Narr1');
        });

        it('opens the first arrival of a tow plane row', () => {
          const generator = sagas.editFromRow(actions.editFromRow('t_HBTOW2'));
          generator.next();
          generator.next(rows.t_HBTOW2);
          expect(history.push).toHaveBeenCalledWith('/arrival/-Ntow3');
        });

        it('does nothing without a movement', () => {
          const generator = sagas.editFromRow(actions.editFromRow('x'));
          generator.next();
          expect(generator.next(undefined).done).toBe(true);
          expect(history.push).not.toHaveBeenCalled();
        });
      });

      describe('linkAfterSave', () => {
        const pending = {
          date: DATE,
          rowId: 'd_adsb_icao_4b1a2c_T_29712345',
          movementType: 'departure' as const,
          detectionIds: ['adsb_icao_4b1a2c_T_29712345'],
        };

        const linked = (code: string | null) => {
          const generator = sagas.linkAfterSave(saveMovementSuccess('-Nnew', {type: 'departure'}));
          expect(generator.next().value).toEqual(select(sagas.pendingRecordSelector));
          expect(generator.next(pending).value).toEqual(call(sagas.postAction, DATE, {
            action: 'recorded',
            detectionIds: ['adsb_icao_4b1a2c_T_29712345'],
            movement: {type: 'departure', key: '-Nnew'},
          }));
          return {generator, next: generator.next(code).value};
        };

        it('links the saved movement, asks for the day and clears the pending record', () => {
          const {generator, next} = linked(null);
          expect(next).toEqual(call(sagas.requestRefreshId));
          expect(generator.next(3).value).toEqual(put(actions.refreshDay(3)));
          expect(generator.next().value).toEqual(put(actions.setPendingRecord(null)));
          expect(generator.next().value).toEqual(put(actions.clearActionError()));
          expect(generator.next().done).toBe(true);
        });

        it.each([['conflict'], ['failed']])('asks for the day and stores the error on %s', code => {
          const {generator, next} = linked(code);
          expect(next).toEqual(call(sagas.requestRefreshId));
          expect(generator.next(4).value).toEqual(put(actions.refreshDay(4)));
          expect(generator.next().value)
            .toEqual(put(actions.actionFailed('adsb_icao_4b1a2c_T_29712345', code as any, 'linkAfterSave')));
          expect(generator.next().done).toBe(true);
        });

        it.each([['forbidden'], ['invalid_request']])('stores the error of %s without a refresh', code => {
          const {generator, next} = linked(code);
          expect(next)
            .toEqual(put(actions.actionFailed('adsb_icao_4b1a2c_T_29712345', code as any, 'linkAfterSave')));
          expect(generator.next().done).toBe(true);
        });

        it('does nothing for a movement of another type', () => {
          const generator = sagas.linkAfterSave(saveMovementSuccess('-Nnew', {type: 'arrival'}));
          generator.next();
          expect(generator.next(pending).done).toBe(true);
        });

        it('does nothing without a pending record', () => {
          const generator = sagas.linkAfterSave(saveMovementSuccess('-Nnew', {type: 'departure'}));
          generator.next();
          expect(generator.next(null).done).toBe(true);
        });
      });

      describe('finishPathSelector', () => {
        const returnTo = {path: '/admin?tab=operator-check', movementType: 'arrival', key: '-Narr9'};
        const state = (itemKey: string | undefined, rt: any) => ({
          ui: {wizard: {itemKey}},
          movementDetections: {returnTo: rt},
        });

        it('returns the path when the wizard saved the movement started from the check', () => {
          expect(finishPathSelector(state('-Narr9', returnTo))).toBe('/admin?tab=operator-check');
        });

        it('returns null without a key in returnTo', () => {
          expect(finishPathSelector(state('-Narr9', {...returnTo, key: undefined}))).toBeNull();
        });

        it('returns null for another wizard', () => {
          expect(finishPathSelector(state('-Nother', returnTo))).toBeNull();
        });

        it('returns null without returnTo or without the slice', () => {
          expect(finishPathSelector(state('-Narr9', null))).toBeNull();
          expect(finishPathSelector({ui: {wizard: {}}})).toBeNull();
        });
      });

      describe('rowSelector', () => {
        const rowId = Object.keys(rows)[0];
        const withDay = (data: any) => ({movementDetections: {day: {loading: false, data}}});

        it('returns the row of the loaded day', () => {
          expect(rowSelector(withDay(dayData), rowId)).toBe(rows[rowId]);
        });

        it('returns undefined for an unknown row', () => {
          expect(rowSelector(withDay(dayData), 'd_unknown')).toBeUndefined();
        });

        it('returns undefined without data, match or rows', () => {
          expect(rowSelector(withDay(null), rowId)).toBeUndefined();
          expect(rowSelector(withDay({sources: {}}), rowId)).toBeUndefined();
          expect(rowSelector(withDay({match: {}}), rowId)).toBeUndefined();
          expect(rowSelector({}, rowId)).toBeUndefined();
        });
      });

      describe('editTargetOf', () => {
        it('prefers the row movement, then the first arrival', () => {
          expect(editTargetOf(rows['c_arrival_-Narr1'])!.key).toBe('-Narr1');
          expect(editTargetOf(rows.t_HBTOW2)!.key).toBe('-Ntow3');
          expect(editTargetOf(rows['d_adsb_icao_4b1a2c_T_29712345'])).toBeNull();
          expect(editTargetOf(undefined)).toBeNull();
        });
      });
    });
  });
});
