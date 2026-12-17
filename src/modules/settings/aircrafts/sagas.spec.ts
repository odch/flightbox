import {actionChannel, all, call, put, take, takeLatest} from 'redux-saga/effects';
import * as actions from './actions';
import * as sagas from './sagas';
import {getIdToken} from '../../../util/firebase';
import {changeSettingList, loadSettingList} from '../settingsApi';
import {error} from '../../../util/log';

jest.mock('../../../util/firebase');
jest.mock('../../../util/log', () => ({error: jest.fn()}));

describe('modules', () => {
  describe('settings', () => {
    describe('aircrafts', () => {
      describe('sagas', () => {
        beforeEach(() => {
          jest.clearAllMocks();
        });

        it('should load on request and change in turn', () => {
          expect(sagas.default().next().value).toEqual(all([
            takeLatest(actions.LOAD_AIRCRAFT_SETTINGS, sagas.loadAircraftSettings),
            call(sagas.changeAircraftInTurn),
          ]));
        });

        it('should keep the registrations of an answer as a set', () => {
          expect(sagas.asSet(['HBABC', 'HBKOF', 7, null])).toEqual({HBABC: true, HBKOF: true});
          expect(sagas.asSet([])).toEqual({});
        });

        describe('loadAircraftSettings', () => {
          it('should load both lists', () => {
            expect(sagas.loadAircraftSettings().next().value).toEqual(all([
              call(sagas.loadList, 'club'),
              call(sagas.loadList, 'homeBase'),
            ]));
          });
        });

        describe('loadList', () => {
          it('should load a list through the API', () => {
            const generator: any = sagas.loadList('homeBase');

            expect(generator.next().value).toEqual(call(getIdToken));
            expect(generator.next('id-token').value)
              .toEqual(call(loadSettingList, 'home-base-aircraft', 'registrations', 'id-token'));
            expect(generator.next(['HBKOF']).value)
              .toEqual(put(actions.loadAircraftSettingsSuccess('homeBase', {HBKOF: true})));
            expect(generator.next().done).toBe(true);
          });

          it('should log a failure', () => {
            const generator: any = sagas.loadList('club');
            generator.next();

            // The failure is put next (see 'loadList failures')
            generator.throw(new Error('offline'));
            expect(error).toHaveBeenCalledWith('Failed to load the aircraft list club', expect.any(Error));
          });
        });

        // Required interface: the action creator
        // `loadAircraftSettingsFailure(type)` in ./actions, put when loading
        // the list `type` fails, so the arrival wizard can offer to try again.
        describe('loadList failures', () => {
          const failed = (type: string) => (actions as any).loadAircraftSettingsFailure(type);

          it('should put the failure of the list when its token cannot be had', () => {
            const generator: any = sagas.loadList('club');
            generator.next();

            const step = generator.throw(new Error('offline'));

            expect(step.done).toBe(false);
            expect(step.value).toEqual(put(failed('club')));
            expect(generator.next().done).toBe(true);
          });

          it('should put the failure of the list when the API refuses it', () => {
            const generator: any = sagas.loadList('homeBase');
            generator.next();
            generator.next('id-token');

            const step = generator.throw(new Error('500'));

            expect(step.done).toBe(false);
            expect(step.value).toEqual(put(failed('homeBase')));
            expect(generator.next().done).toBe(true);
          });

          it('should put no failure when the list loads', () => {
            const generator: any = sagas.loadList('club');
            generator.next();
            generator.next('id-token');
            generator.next(['HBKOF']);

            expect(generator.next().done).toBe(true);
          });
        });

        describe('changeAircraft', () => {
          it('should add a registration, show the answered list and clear the input', () => {
            const generator: any = sagas.changeAircraft(actions.addAircraft('club', 'HBKOF'));

            expect(generator.next().value).toEqual(call(getIdToken));
            expect(generator.next('id-token').value)
              .toEqual(call(changeSettingList, 'PUT', 'club-aircraft/HBKOF', 'registrations', 'id-token'));
            expect(generator.next(['HBABC', 'HBKOF']).value)
              .toEqual(put(actions.loadAircraftSettingsSuccess('club', {HBABC: true, HBKOF: true})));
            expect(generator.next().value).toEqual(put(actions.addAircraftSuccess('club', 'HBKOF')));
            expect(generator.next().done).toBe(true);
          });

          it('should remove a registration as stored, encoded in the path', () => {
            const generator: any = sagas.changeAircraft(actions.removeAircraft('homeBase', 'HB-KOF'));

            generator.next();
            expect(generator.next('id-token').value)
              .toEqual(call(changeSettingList, 'DELETE', 'home-base-aircraft/HB-KOF', 'registrations', 'id-token'));
            expect(generator.next([]).value).toEqual(put(actions.loadAircraftSettingsSuccess('homeBase', {})));
            expect(generator.next().done).toBe(true);
          });

          it('should do nothing without a registration', () => {
            expect(sagas.changeAircraft(actions.addAircraft('club', '')).next().done).toBe(true);
          });

          it('should load the stored list again when a change fails', () => {
            const generator: any = sagas.changeAircraft(actions.addAircraft('club', 'HBNEW'));
            generator.next();
            generator.next('id-token');

            expect(generator.throw(new Error('409')).value).toEqual(call(sagas.loadList, 'club'));
            expect(error).toHaveBeenCalledWith('Failed to change the aircraft list club', expect.any(Error));
            expect(generator.next().done).toBe(true);
          });
        });

        describe('changeAircraftInTurn', () => {
          it('should handle one change after the other', () => {
            const generator: any = sagas.changeAircraftInTurn();
            const channel: any = {};

            expect(generator.next().value).toEqual(actionChannel([actions.ADD_AIRCRAFT, actions.REMOVE_AIRCRAFT]));
            expect(generator.next(channel).value).toEqual(take(channel));
            const action = actions.removeAircraft('club', 'HBKOF');
            expect(generator.next(action).value).toEqual(call(sagas.changeAircraft, action));
            expect(generator.next().value).toEqual(take(channel));
          });
        });
      });
    });
  });
});
