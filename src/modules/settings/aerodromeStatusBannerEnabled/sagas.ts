import {all, call, fork, put, takeEvery} from 'redux-saga/effects';
import * as actions from './actions';
import {loadSettingValue} from '../settingsApi';
import {saveSetting} from '../saveSetting';
import {error} from '../../../util/log';

const SETTING = 'aerodrome-status-banner';

// Public: loaded once at the start, before anybody signs in
export function* loadAerodromeStatusBannerEnabled() {
  try {
    const enabled: unknown = yield call(loadSettingValue, SETTING, null);
    yield put(actions.aerodromeStatusBannerEnabledLoaded(enabled === true));
  } catch (e) {
    error('Failed to load whether the aerodrome status banner is shown', e);
  }
}

export function* setAerodromeStatusBannerEnabled(action: ReturnType<typeof actions.setAerodromeStatusBannerEnabled>) {
  yield call(saveSetting, SETTING, action.payload.enabled, {
    saving: actions.setAerodromeStatusBannerEnabledSaving,
    loaded: (enabled: unknown) => actions.aerodromeStatusBannerEnabledLoaded(enabled === true),
    saved: actions.setAerodromeStatusBannerEnabledSuccess,
  });
}

export default function* sagas() {
  yield all([
    fork(loadAerodromeStatusBannerEnabled),
    takeEvery(actions.SET_AERODROME_STATUS_BANNER_ENABLED, setAerodromeStatusBannerEnabled),
  ])
}
