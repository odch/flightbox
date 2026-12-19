import {all, put, select, takeEvery} from 'redux-saga/effects'
import {
  SAVE_MOVEMENT,
  SAVE_MOVEMENT_FAILED,
  SAVE_MOVEMENT_SUCCESS,
  START_INITIALIZE_WIZARD,
  WIZARD_INITIALIZED
} from '../../movements';
import * as actions from './actions';
import {reset as arrivalPaymentReset} from '../arrivalPayment'
import {history} from '../../../history'
import {finishPathSelector} from '../../movementDetections/selectors'
import {clearReturnTo} from '../../movementDetections/actions'

export function* init() {
  yield put(actions.reset());
  yield put(arrivalPaymentReset());
}

export function* setInitialized(action: any) {
  yield put(actions.setInitialized(action.payload.values));
}

export function* setCommitted(action: any) {
  yield put(actions.setCommitted(action.payload.key, action.payload.values));
}

export function* setSaving() {
  yield put(actions.setSaving());
}

export function* setCommitError(action: any) {
  yield put(actions.setCommitError(action.payload.error));
}

// Back to where the wizard was started from: the operator check when it
// saved the movement started there (movement detection), else the start
// page. With movementDetectionEnabled off the selector always gives null.
export function* finish() {
  const path = yield select(finishPathSelector);
  history.push(path || '/');
  if (path) {
    yield put(clearReturnTo());
  }
  yield put(actions.reset());
}

export default function* sagas() {
  yield all([
    takeEvery(START_INITIALIZE_WIZARD, init),
    takeEvery(WIZARD_INITIALIZED, setInitialized),
    takeEvery(SAVE_MOVEMENT, setSaving),
    takeEvery(SAVE_MOVEMENT_SUCCESS, setCommitted),
    takeEvery(actions.WIZARD_FINISH, finish),
    takeEvery(SAVE_MOVEMENT_FAILED, setCommitError)
  ])
}
