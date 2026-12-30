import {all, call, fork, put, takeEvery} from 'redux-saga/effects';
import * as actions from './actions';
import {loadSettingValue} from '../settingsApi';
import {saveSetting} from '../saveSetting';
import {reloadCustomsSyncStatus} from '../customsSyncStatus/actions';
import {error} from '../../../util/log';

const SETTING = 'privacy-policy-url';

// Public: loaded once at the start, before anybody signs in (the footer
// links it)
export function* loadPrivacyPolicyUrl() {
  try {
    const url: unknown = yield call(loadSettingValue, SETTING, null);
    yield put(actions.privacyPolicyUrlLoaded(typeof url === 'string' ? url : null));
  } catch (e) {
    error('Failed to load the privacy policy URL', e);
  }
}

export function* setPrivacyPolicyUrl(action: ReturnType<typeof actions.setPrivacyPolicyUrl>) {
  yield call(saveSetting, SETTING, action.payload.url, {
    saving: actions.setPrivacyPolicyUrlSaving,
    loaded: (url: unknown) => actions.privacyPolicyUrlLoaded(typeof url === 'string' ? url : null),
    saved: actions.setPrivacyPolicyUrlSuccess,
  });
  // The link is pushed to the customs app (functions/customs)
  yield put(reloadCustomsSyncStatus());
}

export default function* sagas() {
  yield all([
    fork(loadPrivacyPolicyUrl),
    takeEvery(actions.SET_PRIVACY_POLICY_URL, setPrivacyPolicyUrl),
  ])
}
