import {all, call, fork, takeEvery} from 'redux-saga/effects';
import * as actions from './actions';
import * as sagas from './sagas';
import {loadSettingWhileAdmin} from '../loadSettingWhileAdmin';
import {saveSetting} from '../saveSetting';

describe('modules', () => {
  describe('settings', () => {
    describe('movementRetentionDays', () => {
      describe('sagas', () => {
        describe('default', () => {
          it('should load the setting while an admin is signed in and handle saves', () => {
            const generator: any = sagas.default();
            expect(generator.next().value).toEqual(all([
              fork(loadSettingWhileAdmin, 'movement-retention-days', actions.movementRetentionDaysLoaded),
              takeEvery(actions.SET_MOVEMENT_RETENTION_DAYS, sagas.setMovementRetentionDays),
            ]));
          });
        });

        describe('setMovementRetentionDays', () => {
          it.each([[365], [null]])('should save %p through the API', days => {
            const generator: any = sagas.setMovementRetentionDays(actions.setMovementRetentionDays(days));

            expect(generator.next().value).toEqual(call(saveSetting, 'movement-retention-days', days, {
              saving: actions.setMovementRetentionDaysSaving,
              loaded: actions.movementRetentionDaysLoaded,
              saved: actions.setMovementRetentionDaysSuccess,
            }));
            expect(generator.next().done).toEqual(true);
          });
        });
      });
    });
  });
});
