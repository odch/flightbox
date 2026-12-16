import {all, call, fork, takeEvery} from 'redux-saga/effects';
import * as actions from './actions';
import {loadSettingWhileAdmin} from '../loadSettingWhileAdmin';
import {saveSetting} from '../saveSetting';

const SETTING = 'message-retention-days';

export function* setMessageRetentionDays(action: ReturnType<typeof actions.setMessageRetentionDays>) {
  yield call(saveSetting, SETTING, action.payload.days, {
    saving: actions.setMessageRetentionDaysSaving,
    loaded: actions.messageRetentionDaysLoaded,
    saved: actions.setMessageRetentionDaysSuccess,
  });
}

export default function* sagas() {
  yield all([
    fork(loadSettingWhileAdmin, SETTING, actions.messageRetentionDaysLoaded),
    takeEvery(actions.SET_MESSAGE_RETENTION_DAYS, setMessageRetentionDays),
  ])
}
