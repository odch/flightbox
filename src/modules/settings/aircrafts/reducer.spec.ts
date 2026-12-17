import reducer from './reducer';
import * as actions from './actions';

const INITIAL_STATE = {};

describe('modules', () => {
  describe('settings', () => {
    describe('aircrafts', () => {
      describe('reducer', () => {
        it('should handle initial state', () => {
          expect(
            reducer(undefined, {} as any)
          ).toEqual(INITIAL_STATE);
        });

        describe('LOAD_AIRCRAFT_SETTINGS_SUCCESS', () => {
          it('should store aircrafts under the given type key', () => {
            const aircrafts = ['HB-KOF', 'HB-PBY'] as any;
            expect(
              reducer({}, actions.loadAircraftSettingsSuccess('airplanes', aircrafts))
            ).toEqual({
              airplanes: aircrafts,
            });
          });

          it('should add a new type without affecting existing ones', () => {
            const airplanes = ['HB-KOF'] as any;
            const gliders = ['HB-PBY'] as any;
            expect(
              reducer({
                airplanes,
              }, actions.loadAircraftSettingsSuccess('gliders', gliders))
            ).toEqual({
              airplanes,
              gliders,
            });
          });

          it('should override existing data for the same type', () => {
            const oldAircrafts = ['HB-OLD'] as any;
            const newAircrafts = ['HB-KOF', 'HB-NEW'] as any;
            expect(
              reducer({
                airplanes: oldAircrafts,
              }, actions.loadAircraftSettingsSuccess('airplanes', newAircrafts))
            ).toEqual({
              airplanes: newAircrafts,
            });
          });
        });

        // Required interface: the action creator
        // `loadAircraftSettingsFailure(type)` in ./actions (loading the list
        // `type` failed). How the state records the failure is free; the
        // specs of ArrivalPageContainer and DeparturePageContainer check
        // through this reducer what the wizards make of it.
        describe('a failed load of a list', () => {
          // While the action creator is missing, an action the reducer does
          // not know stands in, so the tests below fail on the state
          const failed = (type: string) => {
            const loadAircraftSettingsFailure = (actions as any).loadAircraftSettingsFailure;
            return typeof loadAircraftSettingsFailure === 'function'
              ? loadAircraftSettingsFailure(type)
              : {type: 'MISSING_loadAircraftSettingsFailure', payload: {type}} as any;
          };
          const CLUB = {HBKOF: true};
          const HOME_BASE = {HBABC: true};

          it('should have an action creator', () => {
            expect(typeof (actions as any).loadAircraftSettingsFailure).toBe('function');
          });

          it('should record the failure of a list that was never loaded', () => {
            expect(reducer(INITIAL_STATE, failed('club'))).not.toEqual(INITIAL_STATE);
          });

          it('should not make up a list that was never loaded', () => {
            const state = reducer(INITIAL_STATE, failed('club'));

            expect(state.club).toBeUndefined();
          });

          it('should keep a list loaded before', () => {
            const state = reducer({club: CLUB, homeBase: HOME_BASE}, failed('club'));

            expect(state.club).toEqual(CLUB);
            expect(state.homeBase).toEqual(HOME_BASE);
          });

          it('should leave the other list alone', () => {
            const state = reducer({homeBase: HOME_BASE}, failed('club'));

            expect(state.homeBase).toEqual(HOME_BASE);
          });

          it('should store the list of a later successful load', () => {
            const state = reducer(
              reducer(INITIAL_STATE, failed('club')),
              actions.loadAircraftSettingsSuccess('club', CLUB)
            );

            expect(state.club).toEqual(CLUB);
          });
        });
      });
    });
  });
});
