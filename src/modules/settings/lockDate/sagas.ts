import {all, call, put, select, takeEvery, takeLatest} from 'redux-saga/effects';
import * as actions from './actions';
import {getIdToken, isSignedIn} from '../../../util/firebase';
import {error} from '../../../util/log';
import {loadSettingValue} from '../settingsApi';
import {saveSetting} from '../saveSetting';

const SETTING = 'lock-date';

export const lockDateSelector = (state: any) => state.settings.lockDate.date;

// Loaded each time a page that needs it opens (movement list, wizards,
// admin form), for every signed-in session. A failure keeps the value
// loaded before; the server checks the lock on every write anyway.
export function* loadLockDate() {
  const signedIn: boolean = yield call(isSignedIn);
  if (!signedIn) {
    return;
  }
  yield put(actions.lockDateLoading());
  try {
    const token: string = yield call(getIdToken);
    const lockDate: any = yield call(loadSettingValue, SETTING, token);
    yield put(actions.lockDateLoaded(lockDate));
  } catch (e) {
    error('Failed to load the lock date', e);
    const current: any = yield select(lockDateSelector);
    yield put(actions.lockDateLoaded(current));
  }
}

export function* setLockDate(action: ReturnType<typeof actions.setLockDate>) {
  yield call(saveSetting, SETTING, action.payload.lockDate, {
    saving: actions.setLockDateSaving,
    loaded: actions.lockDateLoaded,
    saved: actions.setLockDateSuccess,
  });
}

export default function* sagas() {
  yield all([
    takeLatest(actions.LOAD_LOCK_DATE, loadLockDate),
    takeEvery(actions.SET_LOCK_DATE, setLockDate),
  ])
}
