import {all, call, fork, takeEvery} from 'redux-saga/effects';
import * as actions from './actions';
import {loadSettingWhileAdmin} from '../loadSettingWhileAdmin';
import {saveSetting} from '../saveSetting';

const SETTING = 'movement-retention-days';

export function* setMovementRetentionDays(action: ReturnType<typeof actions.setMovementRetentionDays>) {
  yield call(saveSetting, SETTING, action.payload.days, {
    saving: actions.setMovementRetentionDaysSaving,
    loaded: actions.movementRetentionDaysLoaded,
    saved: actions.setMovementRetentionDaysSuccess,
  });
}

export default function* sagas() {
  yield all([
    fork(loadSettingWhileAdmin, SETTING, actions.movementRetentionDaysLoaded),
    takeEvery(actions.SET_MOVEMENT_RETENTION_DAYS, setMovementRetentionDays),
  ])
}
