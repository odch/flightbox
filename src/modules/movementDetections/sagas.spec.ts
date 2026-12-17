import {all, call, put, race, select, take, takeEvery, takeLatest} from 'redux-saga/effects';
import {END, runSaga, stdChannel} from 'redux-saga';
import {onValue} from 'firebase/database';
import * as actions from './actions';
import * as sagas from './sagas';
import * as remote from './remote';
import * as movementsRemote from '../movements/remote';
import {SAVE_MOVEMENT_SUCCESS, saveMovementSuccess} from '../movements/actions';
import {editTargetOf, finishPathSelector, rowSelector} from './selectors';
import firebase, {getIdToken} from '../../util/firebase';
import {error as logError} from '../../util/log';
import {history} from '../../history';
import dates from '../../util/dates';
import {DATE, dayData, rows} from './testFixtures';

jest.mock('../../util/firebase', () => ({
  __esModule: true,
  default: jest.fn((path: string) => ({path})),
  getIdToken: jest.fn(),
}));
jest.mock('../../util/log', () => ({error: jest.fn()}));
jest.mock('firebase/database', () => ({onValue: jest.fn()}));
jest.mock('../../history', () => ({history: {push: jest.fn(), replace: jest.fn()}}));
jest.mock('./remote');
jest.mock('../movements/remote');

const URL = 'https://europe-west1-test-project.cloudfunctions.net/api/v1/movement-detections/2026-07-14/actions';
const ID_TOKEN = 'test-token';

// A snapshot with children, like a Firebase query result.
const querySnapshot = (children: Record<string, any>) => ({
  val: () => children,
  forEach: (fn: (child: any) => void) => {
    Object.keys(children).forEach(key => fn({key, val: () => children[key]}));
  },
});

describe('modules', () => {
  describe('movementDetections', () => {
    describe('sagas', () => {
      beforeEach(() => {
        jest.clearAllMocks();
        (global as any).__FIREBASE_PROJECT_ID__ = 'test-project';
        global.fetch = jest.fn();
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

      describe('watchDay', () => {
        it('opens no listener for non-admins', () => {
          const generator = sagas.watchDay();
          expect(generator.next().value).toEqual(select(sagas.authSelector));
          expect(generator.next({uid: 'u', admin: false}).done).toBe(true);
        });

        it('opens no listener without auth data', () => {
          const generator = sagas.watchDay();
          generator.next();
          expect(generator.next(null).done).toBe(true);
        });

        it('listens to the day of an admin until stopped, then closes the channel', () => {
          const channel = {close: jest.fn()};
          const generator = sagas.watchDay();
          generator.next();
          expect(generator.next({uid: 'a', admin: true}).value).toEqual(select(sagas.dateSelector));
          expect(generator.next(DATE).value).toEqual(call(sagas.createDayChannel, DATE));
          expect(generator.next(channel).value).toEqual(race({
            listen: call(sagas.listenToDay, channel),
            stop: take(actions.WATCH_DAY_STOP),
          }));
          expect(channel.close).not.toHaveBeenCalled();
          expect(generator.next({stop: actions.watchDayStop()}).done).toBe(true);
          expect(channel.close).toHaveBeenCalledTimes(1);
        });

        it('closes the channel when cancelled (new date)', () => {
          const channel = {close: jest.fn()};
          const generator = sagas.watchDay();
          generator.next();
          generator.next({uid: 'a', admin: true});
          generator.next(DATE);
          generator.next(channel);
          generator.return(undefined);
          expect(channel.close).toHaveBeenCalledTimes(1);
        });

        it('forwards the channel actions', () => {
          const channel = {} as any;
          const generator = sagas.listenToDay(channel);
          expect(generator.next().value).toEqual(take(channel));
          expect(generator.next(actions.dayLoaded(dayData)).value).toEqual(put(actions.dayLoaded(dayData)));
        });
      });

      describe('createDayChannel', () => {
        it('emits the day values and unsubscribes on close', () => {
          const unsubscribe = jest.fn();
          (onValue as jest.Mock).mockReturnValue(unsubscribe);
          const channel = sagas.createDayChannel(DATE);

          expect(firebase).toHaveBeenCalledWith('/movementDetections/days/2026-07-14');
          const [ref, onData] = (onValue as jest.Mock).mock.calls[0];
          expect(ref).toEqual({path: '/movementDetections/days/2026-07-14'});

          const taken: any[] = [];
          channel.take(action => taken.push(action));
          onData({val: () => dayData});
          expect(taken).toEqual([actions.dayLoaded(dayData)]);

          channel.close();
          expect(unsubscribe).toHaveBeenCalledTimes(1);
        });

        it('logs a cancelled listener and emits an empty day', () => {
          (onValue as jest.Mock).mockReturnValue(jest.fn());
          const channel = sagas.createDayChannel(DATE);
          const [, , onCancel] = (onValue as jest.Mock).mock.calls[0];

          const denied = new Error('permission_denied');
          onCancel(denied);

          const taken: any[] = [];
          channel.take(action => taken.push(action));
          channel.take(action => taken.push(action));
          expect(taken).toEqual([actions.dayLoaded(null), END]);
          expect(logError).toHaveBeenCalledWith('Listener for /movementDetections/days/2026-07-14 was cancelled', denied);
        });
      });

      describe('watchDay with the saga runtime', () => {
        let channel: ReturnType<typeof stdChannel>;
        let dispatched: any[];
        let state: any;
        let task: any;
        let unsubscribes: jest.Mock[];

        beforeEach(() => {
          unsubscribes = [];
          (onValue as jest.Mock).mockImplementation(() => {
            const unsubscribe = jest.fn();
            unsubscribes.push(unsubscribe);
            return unsubscribe;
          });
          state = {auth: {data: {uid: 'a', admin: true}}, movementDetections: {date: DATE}};
          channel = stdChannel();
          dispatched = [];
          task = runSaga({
            channel,
            getState: () => state,
            dispatch: (action: any) => {
              dispatched.push(action);
              channel.put(action);
            },
          }, function* () {
            yield takeLatest([actions.WATCH_DAY_START, actions.SET_DATE], sagas.watchDay);
          });
        });

        afterEach(() => task.cancel());

        it('subscribes on start, dispatches the values and unsubscribes on stop', () => {
          channel.put(actions.watchDayStart());
          expect(onValue).toHaveBeenCalledTimes(1);

          const [, onData] = (onValue as jest.Mock).mock.calls[0];
          onData({val: () => dayData});
          expect(dispatched).toEqual([actions.dayLoaded(dayData)]);

          channel.put(actions.watchDayStop());
          expect(unsubscribes[0]).toHaveBeenCalledTimes(1);
        });

        it('replaces the listener when the date changes', () => {
          channel.put(actions.watchDayStart());
          state = {...state, movementDetections: {date: '2026-07-13'}};
          channel.put(actions.setDate('2026-07-13'));

          expect(unsubscribes[0]).toHaveBeenCalledTimes(1);
          expect(onValue).toHaveBeenCalledTimes(2);
          expect(firebase).toHaveBeenLastCalledWith('/movementDetections/days/2026-07-13');
        });

        it('does not subscribe for non-admins', () => {
          state = {...state, auth: {data: {uid: 'u', admin: false}}};
          channel.put(actions.watchDayStart());
          expect(onValue).not.toHaveBeenCalled();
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

        it('posts for the selected date and reports success', () => {
          const generator = sagas.performAction(actions.performAction(payload));
          expect(generator.next().value).toEqual(select(sagas.dateSelector));
          expect(generator.next(DATE).value).toEqual(call(sagas.postAction, DATE, payload));
          expect(generator.next(null).value).toEqual(put(actions.actionSucceeded('a,b')));
          expect(generator.next().done).toBe(true);
        });

        it('reports a conflict', () => {
          const generator = sagas.performAction(actions.performAction(payload));
          generator.next();
          generator.next(DATE);
          expect(generator.next('conflict').value).toEqual(put(actions.actionFailed('a,b', 'conflict')));
        });

        it('reports a network error as failed (end to end with postAction)', async () => {
          (getIdToken as jest.Mock).mockResolvedValue(ID_TOKEN);
          (global.fetch as jest.Mock).mockRejectedValue(new TypeError('Failed to fetch'));
          const dispatched: any[] = [];
          await runSaga({
            getState: () => ({movementDetections: {date: DATE}}),
            dispatch: (action: any) => dispatched.push(action),
          }, sagas.performAction, actions.performAction(payload)).toPromise();
          expect(dispatched).toEqual([actions.actionFailed('a,b', 'failed')]);
          expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe(URL);
        });
      });

      describe('toPilotHints', () => {
        it('merges, sorts newest first, deduplicates and keeps at most three', () => {
          const hints = sagas.toPilotHints([
            {dateTime: '2026-07-01T08:00:00.000Z', firstname: 'Erika', lastname: 'Muster', email: 'pilot@example.ch', phone: '+41000000000'},
            {dateTime: '2026-07-10T08:00:00.000Z', firstname: 'Erika', lastname: 'Muster', email: 'PILOT@example.ch', phone: '+41000000000'},
            {dateTime: '2026-07-05T08:00:00.000Z', firstname: 'Max', lastname: 'Beispiel'},
            {dateTime: '2026-07-04T08:00:00.000Z', firstname: 'Max', lastname: 'Beispiel'},
            {dateTime: '2026-07-03T08:00:00.000Z', firstname: 'Hans', lastname: 'Test', email: 'hans@example.ch'},
            {dateTime: '2026-07-02T08:00:00.000Z', firstname: 'Lea', lastname: 'Probe', email: 'lea@example.ch'},
            {dateTime: '2026-07-09T08:00:00.000Z'},
          ]);
          expect(hints).toEqual([
            {firstname: 'Erika', lastname: 'Muster', email: 'PILOT@example.ch', lastDate: '2026-07-10'},
            {firstname: 'Max', lastname: 'Beispiel', lastDate: '2026-07-05'},
            {firstname: 'Hans', lastname: 'Test', email: 'hans@example.ch', lastDate: '2026-07-03'},
          ]);
          expect(JSON.stringify(hints)).not.toContain('phone');
          expect(JSON.stringify(hints)).not.toContain('+41');
        });

        it('uses the local date', () => {
          expect(sagas.toPilotHints([{dateTime: '2026-07-01T22:30:00.000Z', email: 'pilot@example.ch'}]))
            .toEqual([{email: 'pilot@example.ch', lastDate: '2026-07-02'}]);
        });
      });

      describe('loadPilots', () => {
        it('loads departures and arrivals of the registration', () => {
          const generator = sagas.loadPilots(actions.loadPilots('HBXYZ'));
          expect(generator.next().value).toEqual(call(remote.loadRecentByImmatriculation, '/departures', 'HBXYZ'));
          const departures = querySnapshot({
            d1: {dateTime: '2026-07-01T08:00:00.000Z', firstname: 'Erika', lastname: 'Muster', email: 'pilot@example.ch', phone: '079'},
          });
          expect(generator.next(departures).value).toEqual(call(remote.loadRecentByImmatriculation, '/arrivals', 'HBXYZ'));
          const arrivals = querySnapshot({
            a1: {dateTime: '2026-07-02T08:00:00.000Z', firstname: 'Max', lastname: 'Beispiel', email: 'max@example.ch'},
          });
          expect(generator.next(arrivals).value).toEqual(put(actions.pilotsLoaded('HBXYZ', [
            {firstname: 'Max', lastname: 'Beispiel', email: 'max@example.ch', lastDate: '2026-07-02'},
            {firstname: 'Erika', lastname: 'Muster', email: 'pilot@example.ch', lastDate: '2026-07-01'},
          ])));
          expect(generator.next().done).toBe(true);
        });

        it('handles empty results', () => {
          const generator = sagas.loadPilots(actions.loadPilots('HBXYZ'));
          generator.next();
          generator.next({val: () => null});
          expect(generator.next({val: () => null}).value).toEqual(put(actions.pilotsLoaded('HBXYZ', [])));
        });

        it('reports a failure', () => {
          const generator = sagas.loadPilots(actions.loadPilots('HBXYZ'));
          generator.next();
          expect(generator.throw(new Error('permission_denied')).value)
            .toEqual(put(actions.pilotsLoaded('HBXYZ', null)));
        });
      });

      describe('loadLinkCandidates', () => {
        it('loads the movements of the day (bounds swapped) and sorts them by time', () => {
          const generator = sagas.loadLinkCandidates(actions.loadLinkCandidates(DATE));
          const start = dates.negativeTimestampEndOfDay(DATE);
          const end = dates.negativeTimestampStartOfDay(DATE);
          expect(start).toBeLessThan(end);
          expect(generator.next().value).toEqual(call(movementsRemote.loadLimited, '/departures', start, null, end));
          const departures = querySnapshot({
            dep1: {dateTime: '2026-07-14T09:30:00.000Z', immatriculation: 'HBXYZ', runway: '30', departureRoute: 'W', negativeTimestamp: -1},
            depAnon: {dateTime: '2026-07-14T07:00:00.000Z', anonymized: true},
          });
          expect(generator.next({snapshot: departures}).value)
            .toEqual(call(movementsRemote.loadLimited, '/arrivals', start, null, end));
          const arrivals = querySnapshot({
            arr1: {dateTime: '2026-07-14T08:00:00.000Z', immatriculation: 'HBTST1', arrivalRoute: 'circuits', landingCount: 3},
          });
          expect(generator.next({snapshot: arrivals}).value).toEqual(put(actions.linkCandidatesLoaded(DATE, [
            {type: 'arrival', key: 'arr1', time: '10:00', immatriculation: 'HBTST1', route: 'circuits', landingCount: 3},
            {type: 'departure', key: 'dep1', time: '11:30', immatriculation: 'HBXYZ', runway: '30', route: 'W'},
          ])));
        });

        it('reports an empty list on failure', () => {
          const generator = sagas.loadLinkCandidates(actions.loadLinkCandidates(DATE));
          generator.next();
          expect(generator.throw(new Error('x')).value).toEqual(put(actions.linkCandidatesLoaded(DATE, [])));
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

        it('links the saved movement to the detections of the row', () => {
          const generator = sagas.linkAfterSave(saveMovementSuccess('-Nnew', {type: 'departure'}));
          expect(generator.next().value).toEqual(select(sagas.pendingRecordSelector));
          expect(generator.next(pending).value).toEqual(call(sagas.postAction, DATE, {
            action: 'recorded',
            detectionIds: ['adsb_icao_4b1a2c_T_29712345'],
            movement: {type: 'departure', key: '-Nnew'},
          }));
          expect(generator.next(null).value).toEqual(put(actions.setPendingRecord(null)));
          expect(generator.next().value).toEqual(put(actions.clearActionError()));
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

        it('stores the error when linking fails', () => {
          const generator = sagas.linkAfterSave(saveMovementSuccess('-Nnew', {type: 'departure'}));
          generator.next();
          generator.next(pending);
          expect(generator.next('failed').value)
            .toEqual(put(actions.actionFailed('adsb_icao_4b1a2c_T_29712345', 'failed', 'linkAfterSave')));
          expect(generator.next().done).toBe(true);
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
