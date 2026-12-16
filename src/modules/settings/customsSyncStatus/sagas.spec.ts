import {all, call, delay, fork, takeLatest} from 'redux-saga/effects';
import * as actions from './actions';
import sagas, {reloadSyncStatus, SYNC_DELAY_MS} from './sagas';
import {loadForAdmin, loadSettingWhileAdmin} from '../loadSettingWhileAdmin';

jest.mock('../../../util/firebase');

describe('modules', () => {
  describe('settings', () => {
    describe('customsSyncStatus', () => {
      describe('sagas', () => {
        it('should load the setting while an admin is signed in and reload it on request', () => {
          const generator: any = sagas();
          expect(generator.next().value).toEqual(all([
            fork(loadSettingWhileAdmin, 'customs-sync-status', actions.customsSyncStatusLoaded),
            takeLatest(actions.RELOAD_CUSTOMS_SYNC_STATUS, reloadSyncStatus),
          ]));
        });

        it('should reload the status after a moment', () => {
          const generator: any = reloadSyncStatus();
          expect(generator.next().value).toEqual(delay(SYNC_DELAY_MS));
          const effect: any = generator.next().value;
          expect(effect.type).toBe(call(loadForAdmin, () => Promise.resolve(null), actions.customsSyncStatusLoaded, '').type);
          expect(effect.payload.fn).toBe(loadForAdmin);
          expect(effect.payload.args[1]).toBe(actions.customsSyncStatusLoaded);
          expect(generator.next().done).toBe(true);
        });
      });
    });
  });
});
