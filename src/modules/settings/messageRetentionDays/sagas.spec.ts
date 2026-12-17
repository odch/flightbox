import {all, call, fork, takeEvery} from 'redux-saga/effects';
import * as actions from './actions';
import * as sagas from './sagas';
import {loadSettingWhileAdmin} from '../loadSettingWhileAdmin';
import {saveSetting} from '../saveSetting';

describe('modules', () => {
  describe('settings', () => {
    describe('messageRetentionDays', () => {
      describe('sagas', () => {
        describe('default', () => {
          it('should load the setting while an admin is signed in and handle saves', () => {
            const generator: any = sagas.default();
            expect(generator.next().value).toEqual(all([
              fork(loadSettingWhileAdmin, 'message-retention-days', actions.messageRetentionDaysLoaded),
              takeEvery(actions.SET_MESSAGE_RETENTION_DAYS, sagas.setMessageRetentionDays),
            ]));
          });
        });

        describe('setMessageRetentionDays', () => {
          it.each([[365], [null]])('should save %p through the API', days => {
            const generator: any = sagas.setMessageRetentionDays(actions.setMessageRetentionDays(days));

            expect(generator.next().value).toEqual(call(saveSetting, 'message-retention-days', days, {
              saving: actions.setMessageRetentionDaysSaving,
              loaded: actions.messageRetentionDaysLoaded,
              saved: actions.setMessageRetentionDaysSuccess,
            }));
            expect(generator.next().done).toEqual(true);
          });
        });
      });
    });
  });
});
