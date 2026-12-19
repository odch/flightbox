import reducer, {initialState} from './reducer';
import * as actions from './actions';
import {saveMovementSuccess, startInitializeWizard} from '../movements/actions';
import {addDays} from './selectors';
import dates from '../../util/dates';
import {DATE, dayData} from './testFixtures';
import {MovementDetectionsState} from './types';

const withDay = (overrides: Partial<MovementDetectionsState> = {}): MovementDetectionsState => ({
  ...initialState(),
  date: DATE,
  day: {loading: false, data: dayData},
  ...overrides,
});

const PENDING = {
  date: DATE,
  rowId: 'd_adsb_icao_4b1a2c_T_29712345',
  movementType: 'departure' as const,
  detectionIds: ['adsb_icao_4b1a2c_T_29712345'],
};

describe('modules', () => {
  describe('movementDetections', () => {
    describe('reducer', () => {
      it('has an inert default state with yesterday as date', () => {
        expect(reducer(undefined, {type: '@@INIT'})).toEqual({
          date: addDays(dates.localDate(), -1),
          filter: 'open',
          day: {loading: false, data: null},
          pendingActions: {},
          actionError: null,
          pilots: {},
          linkCandidates: {date: null, loading: false, data: []},
          pendingRecord: null,
          returnTo: null,
        });
      });

      it('returns the same state for unknown actions', () => {
        const state = withDay();
        expect(reducer(state, {type: 'UNKNOWN'})).toBe(state);
      });

      it('WATCH_DAY_START sets loading, keeps the data and a link error and clears returnTo', () => {
        // The error of a failed link after the wizard saved must survive the
        // remount of the check that dispatches WATCH_DAY_START.
        const state = withDay({
          returnTo: {path: '/admin?tab=operator-check', movementType: 'arrival', key: 'k'},
          actionError: {key: 'a', code: 'failed', origin: 'linkAfterSave'},
        });
        expect(reducer(state, actions.watchDayStart())).toEqual({
          ...state,
          day: {loading: true, data: dayData},
          returnTo: null,
          actionError: {key: 'a', code: 'failed', origin: 'linkAfterSave'},
        });
      });

      it('WATCH_DAY_START clears the error of a row action of the previous visit', () => {
        const state = withDay({actionError: {key: 'a', code: 'conflict'}});
        expect(reducer(state, actions.watchDayStart()).actionError).toBeNull();
      });

      it('WATCH_DAY_STOP changes nothing', () => {
        const state = withDay();
        expect(reducer(state, actions.watchDayStop())).toBe(state);
      });

      it('REFRESH_DAY and DAY_REFRESHED change nothing (the polling and the pending rows use them)', () => {
        const state = withDay({pendingActions: {'a,b': true}});
        expect(reducer(state, actions.refreshDay(3))).toBe(state);
        expect(reducer(state, actions.dayRefreshed(3))).toBe(state);
      });

      it('SET_DATE sets the date and resets the day, the error and the link candidates', () => {
        const state = withDay({
          linkCandidates: {date: DATE, loading: false, data: [{type: 'arrival', key: 'k', time: '10:00', immatriculation: 'HBXYZ'}]},
          pilots: {HBXYZ: {loading: false, data: []}},
          actionError: {key: 'a', code: 'failed'},
        });
        expect(reducer(state, actions.setDate('2026-07-13'))).toEqual({
          ...state,
          date: '2026-07-13',
          day: {loading: true, data: null},
          actionError: null,
          linkCandidates: {date: null, loading: false, data: []},
        });
      });

      it('SET_FILTER sets the filter', () => {
        expect(reducer(withDay(), actions.setFilter('all')).filter).toBe('all');
      });

      it('DAY_LOADED stores the data', () => {
        const state = {...initialState(), day: {loading: true, data: null}};
        expect(reducer(state, actions.dayLoaded(dayData)).day).toEqual({loading: false, data: dayData});
        expect(reducer(state, actions.dayLoaded(null)).day).toEqual({loading: false, data: null});
      });

      it('PERFORM_ACTION marks the row pending and clears the error', () => {
        const state = withDay({actionError: {key: 'x', code: 'failed'}});
        const next = reducer(state, actions.performAction({action: 'reopen', detectionIds: ['a', 'b']}));
        expect(next.pendingActions).toEqual({'a,b': true});
        expect(next.actionError).toBeNull();
      });

      it('ACTION_SUCCEEDED clears the pending flag', () => {
        const state = withDay({pendingActions: {'a,b': true, c: true}});
        expect(reducer(state, actions.actionSucceeded('a,b')).pendingActions).toEqual({c: true});
      });

      it('ACTION_FAILED clears the pending flag and stores the error', () => {
        const state = withDay({pendingActions: {a: true}});
        const next = reducer(state, actions.actionFailed('a', 'conflict'));
        expect(next.pendingActions).toEqual({});
        expect(next.actionError).toEqual({key: 'a', code: 'conflict'});
        expect(reducer(state, actions.actionFailed('a', 'invalid_request', 'linkAfterSave')).actionError)
          .toEqual({key: 'a', code: 'invalid_request', origin: 'linkAfterSave'});
      });

      it('CLEAR_ACTION_ERROR clears the error', () => {
        const state = withDay({actionError: {key: 'a', code: 'failed', origin: 'linkAfterSave'}});
        expect(reducer(state, actions.clearActionError()).actionError).toBeNull();
        const clean = withDay();
        expect(reducer(clean, actions.clearActionError())).toBe(clean);
      });

      it('does not show an old link error after a later successful Record flow and a remount', () => {
        let state = withDay();
        state = reducer(state, actions.actionFailed('rowA', 'invalid_request', 'linkAfterSave'));
        state = reducer(state, actions.watchDayStop());
        state = reducer(state, actions.watchDayStart());
        expect(state.actionError).toEqual({key: 'rowA', code: 'invalid_request', origin: 'linkAfterSave'});
        state = reducer(state, actions.recordFromRow('d_adsb_icao_4b1a2c_T_29712345'));
        expect(state.actionError).toBeNull();
        state = reducer(state, actions.actionFailed('rowB', 'failed', 'linkAfterSave'));
        state = reducer(state, actions.setPendingRecord(null));
        state = reducer(state, actions.clearActionError());
        state = reducer(state, actions.watchDayStop());
        state = reducer(state, actions.watchDayStart());
        expect(state.actionError).toBeNull();
      });

      it('LOAD_PILOTS and PILOTS_LOADED track the pilots per registration', () => {
        let state = reducer(withDay(), actions.loadPilots('HBXYZ'));
        expect(state.pilots).toEqual({HBXYZ: {loading: true}});

        const hints = [{firstname: 'Erika', lastname: 'Muster', email: 'pilot@example.ch', lastDate: '2026-07-01'}];
        state = reducer(state, actions.pilotsLoaded('HBXYZ', hints));
        expect(state.pilots).toEqual({HBXYZ: {loading: false, data: hints}});

        state = reducer(state, actions.pilotsLoaded('HBXYZ', null));
        expect(state.pilots).toEqual({HBXYZ: {loading: false, error: true}});
      });

      it('LOAD_LINK_CANDIDATES and LINK_CANDIDATES_LOADED track the candidates of a date', () => {
        const candidates = [{type: 'arrival' as const, key: 'k', time: '10:00', immatriculation: 'HBXYZ'}];
        let state = reducer(withDay(), actions.loadLinkCandidates(DATE));
        expect(state.linkCandidates).toEqual({date: DATE, loading: true, data: []});

        expect(reducer(state, actions.linkCandidatesLoaded('2026-07-13', candidates))).toBe(state);

        state = reducer(state, actions.linkCandidatesLoaded(DATE, candidates));
        expect(state.linkCandidates).toEqual({date: DATE, loading: false, data: candidates});
      });

      describe('RECORD_FROM_ROW', () => {
        it('sets returnTo with the movement type of the prefill and the row id', () => {
          const next = reducer(withDay(), actions.recordFromRow('d_adsb_icao_4b1a2c_T_29712345'));
          expect(next.returnTo).toEqual({
            path: '/admin?tab=operator-check',
            movementType: 'departure',
            rowId: 'd_adsb_icao_4b1a2c_T_29712345',
          });
        });

        it('clears an old error', () => {
          const state = withDay({actionError: {key: 'a', code: 'invalid_request', origin: 'linkAfterSave'}});
          expect(reducer(state, actions.recordFromRow('d_adsb_icao_4b1a2c_T_29712345')).actionError).toBeNull();
        });

        it('changes nothing for an unknown row or a row without prefill', () => {
          const state = withDay();
          expect(reducer(state, actions.recordFromRow('d_unknown'))).toBe(state);
          expect(reducer(state, actions.recordFromRow('c_arrival_-Narr1'))).toBe(state);
          const empty = {...initialState()};
          expect(reducer(empty, actions.recordFromRow('d_adsb_icao_4b1a2c_T_29712345'))).toBe(empty);
        });
      });

      describe('EDIT_FROM_ROW', () => {
        it('sets returnTo with the movement of the row', () => {
          expect(reducer(withDay(), actions.editFromRow('c_arrival_-Narr1')).returnTo).toEqual({
            path: '/admin?tab=operator-check',
            movementType: 'arrival',
            key: '-Narr1',
          });
        });

        it('clears an old error', () => {
          const state = withDay({actionError: {key: 'a', code: 'conflict'}});
          expect(reducer(state, actions.editFromRow('c_arrival_-Narr1')).actionError).toBeNull();
        });

        it('uses the first arrival of a tow plane row', () => {
          expect(reducer(withDay(), actions.editFromRow('t_HBTOW2')).returnTo).toEqual({
            path: '/admin?tab=operator-check',
            movementType: 'arrival',
            key: '-Ntow3',
          });
        });

        it('changes nothing for a row without movement', () => {
          const state = withDay();
          expect(reducer(state, actions.editFromRow('d_adsb_icao_4b1a2c_T_29712345'))).toBe(state);
        });
      });

      it('SET_PENDING_RECORD sets and clears the pending record', () => {
        let state = reducer(withDay(), actions.setPendingRecord(PENDING));
        expect(state.pendingRecord).toEqual(PENDING);
        state = reducer(state, actions.setPendingRecord(null));
        expect(state.pendingRecord).toBeNull();
      });

      it('CLEAR_RETURN_TO clears returnTo', () => {
        const state = withDay({returnTo: {path: '/admin?tab=operator-check', movementType: 'arrival', key: 'k'}});
        expect(reducer(state, actions.clearReturnTo()).returnTo).toBeNull();
      });

      describe('SAVE_MOVEMENT_SUCCESS', () => {
        const recording = withDay({
          returnTo: {path: '/admin?tab=operator-check', movementType: 'departure', rowId: PENDING.rowId},
          pendingRecord: PENDING,
        });

        it('fills returnTo.key for the movement recorded from the row', () => {
          const next = reducer(recording, saveMovementSuccess('-Nnew', {type: 'departure'}));
          expect(next.returnTo).toEqual({
            path: '/admin?tab=operator-check',
            movementType: 'departure',
            rowId: PENDING.rowId,
            key: '-Nnew',
          });
        });

        it('ignores a movement of another type', () => {
          expect(reducer(recording, saveMovementSuccess('-Nnew', {type: 'arrival'}))).toBe(recording);
        });

        it('ignores a save without a matching pending record', () => {
          const other = {...recording, pendingRecord: {...PENDING, rowId: 'd_other'}};
          expect(reducer(other, saveMovementSuccess('-Nnew', {type: 'departure'}))).toBe(other);
          const none = {...recording, pendingRecord: null};
          expect(reducer(none, saveMovementSuccess('-Nnew', {type: 'departure'}))).toBe(none);
        });

        it('keeps a key that is already set', () => {
          const state = {...recording, returnTo: {...recording.returnTo!, key: '-Nfirst'}};
          expect(reducer(state, saveMovementSuccess('-Nsecond', {type: 'departure'}))).toBe(state);
        });

        it('changes nothing without returnTo (feature off)', () => {
          const state = initialState();
          expect(reducer(state, saveMovementSuccess('-Nnew', {type: 'departure'}))).toBe(state);
        });
      });

      it('START_INITIALIZE_WIZARD clears the pending record', () => {
        const state = withDay({pendingRecord: PENDING});
        expect(reducer(state, startInitializeWizard()).pendingRecord).toBeNull();
        const clean = withDay();
        expect(reducer(clean, startInitializeWizard())).toBe(clean);
      });
    });
  });
});
