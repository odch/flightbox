import {all, fork} from 'redux-saga/effects';
import * as actions from './actions';
import {loadSettingWhileAdmin} from '../loadSettingWhileAdmin';

export default function* sagas() {
  yield all([
    fork(loadSettingWhileAdmin, 'kiosk-access-token', actions.kioskAccessTokenLoaded),
  ])
}
