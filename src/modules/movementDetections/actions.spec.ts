import * as actions from './actions';

describe('modules', () => {
  describe('movementDetections', () => {
    describe('actions', () => {
      it('creates the day actions', () => {
        expect(actions.watchDayStart()).toEqual({type: actions.WATCH_DAY_START});
        expect(actions.watchDayStop()).toEqual({type: actions.WATCH_DAY_STOP});
        expect(actions.setDate('2026-07-14')).toEqual({type: actions.SET_DATE, payload: {date: '2026-07-14'}});
        expect(actions.setFilter('done')).toEqual({type: actions.SET_FILTER, payload: {filter: 'done'}});
        expect(actions.dayLoaded(null)).toEqual({type: actions.DAY_LOADED, payload: {data: null}});
        expect(actions.dayLoaded({sources: {}})).toEqual({type: actions.DAY_LOADED, payload: {data: {sources: {}}}});
      });

      it('creates the refresh actions of the polling', () => {
        expect(actions.REFRESH_DAY).toBe('MOVEMENT_DETECTIONS_REFRESH_DAY');
        expect(actions.DAY_REFRESHED).toBe('MOVEMENT_DETECTIONS_DAY_REFRESHED');
        expect(actions.refreshDay(3)).toEqual({type: actions.REFRESH_DAY, payload: {id: 3}});
        expect(actions.dayRefreshed(3)).toEqual({type: actions.DAY_REFRESHED, payload: {id: 3}});
      });

      it('creates the operator action actions', () => {
        const payload = {action: 'contact' as const, detectionIds: ['adsb_icao_4b0001_T_1'], note: 'x'};
        expect(actions.performAction(payload)).toEqual({type: actions.PERFORM_ACTION, payload});
        expect(actions.actionSucceeded('a,b')).toEqual({type: actions.ACTION_SUCCEEDED, payload: {key: 'a,b'}});
        expect(actions.actionFailed('a', 'conflict')).toEqual({
          type: actions.ACTION_FAILED,
          payload: {key: 'a', code: 'conflict'},
        });
        expect(actions.actionFailed('a', 'failed', 'linkAfterSave')).toEqual({
          type: actions.ACTION_FAILED,
          payload: {key: 'a', code: 'failed', origin: 'linkAfterSave'},
        });
        expect(actions.clearActionError()).toEqual({type: actions.CLEAR_ACTION_ERROR});
      });

      it('creates the pilot and link candidate actions', () => {
        expect(actions.loadPilots('HBXYZ')).toEqual({type: actions.LOAD_PILOTS, payload: {registration: 'HBXYZ'}});
        expect(actions.pilotsLoaded('HBXYZ', null)).toEqual({
          type: actions.PILOTS_LOADED,
          payload: {registration: 'HBXYZ', data: null},
        });
        expect(actions.loadLinkCandidates('2026-07-14')).toEqual({
          type: actions.LOAD_LINK_CANDIDATES,
          payload: {date: '2026-07-14'},
        });
        expect(actions.linkCandidatesLoaded('2026-07-14', [])).toEqual({
          type: actions.LINK_CANDIDATES_LOADED,
          payload: {date: '2026-07-14', data: []},
        });
      });

      it('creates the navigation actions', () => {
        expect(actions.recordFromRow('d_x')).toEqual({type: actions.RECORD_FROM_ROW, payload: {rowId: 'd_x'}});
        expect(actions.editFromRow('c_x')).toEqual({type: actions.EDIT_FROM_ROW, payload: {rowId: 'c_x'}});
        expect(actions.setPendingRecord(null)).toEqual({type: actions.SET_PENDING_RECORD, payload: {pending: null}});
        expect(actions.clearReturnTo()).toEqual({type: actions.CLEAR_RETURN_TO});
      });

      it('keys actions by the joined detection ids', () => {
        expect(actions.actionKey(['a', 'b'])).toBe('a,b');
      });

      it('uses unique action types', () => {
        const types = Object.entries(actions)
          .filter(([name, value]) => /^[A-Z_]+$/.test(name) && typeof value === 'string')
          .map(([, value]) => value);
        expect(new Set(types).size).toBe(types.length);
        expect(types.length).toBe(19);
      });
    });
  });
});
