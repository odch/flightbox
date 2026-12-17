import {all, call, delay, fork, takeLatest} from 'redux-saga/effects';
import * as actions from './actions';
import {loadForAdmin, loadSettingWhileAdmin, settingLoader} from '../loadSettingWhileAdmin';

const SETTING = 'customs-sync-status';

// About as long as the trigger takes to push a list to the customs app
export const SYNC_DELAY_MS = 3000;

export function* reloadSyncStatus() {
  yield delay(SYNC_DELAY_MS);
  yield call(loadForAdmin, settingLoader(SETTING), actions.customsSyncStatusLoaded, 'the customs sync status');
}

export default function* sagas() {
  yield all([
    fork(loadSettingWhileAdmin, SETTING, actions.customsSyncStatusLoaded),
    takeLatest(actions.RELOAD_CUSTOMS_SYNC_STATUS, reloadSyncStatus),
  ])
}
