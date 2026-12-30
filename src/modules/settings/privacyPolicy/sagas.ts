import {all, call, put, takeLatest, takeLeading} from 'redux-saga/effects';
import {getIdToken} from '../../../util/firebase';
import {error} from '../../../util/log';
import {
  loadPolicyDetails as loadPolicyDetailsFromApi,
  loadVisiblePolicy,
  publishPolicy,
} from '../settingsApi';
import {privacyPolicyUrlLoaded} from '../privacyPolicyUrl/actions';
import {reloadCustomsSyncStatus} from '../customsSyncStatus/actions';
import * as actions from './actions';

// Public: visitors read it before they sign in
export function* loadPrivacyPolicy() {
  try {
    const policy: actions.VisiblePrivacyPolicy | null = yield call(loadVisiblePolicy);
    yield put(actions.privacyPolicyLoaded(policy));
  } catch (e) {
    error('Failed to load the privacy policy', e);
    yield put(actions.privacyPolicyLoadFailed());
  }
}

export function* loadPrivacyPolicyDetails() {
  try {
    const token: string = yield call(getIdToken);
    const answer: actions.PolicyDetailsAnswer = yield call(loadPolicyDetailsFromApi, token);
    yield put(actions.privacyPolicyDetailsLoaded(answer));
  } catch (e) {
    error('Failed to load the privacy policy details', e);
    yield put(actions.privacyPolicyDetailsLoadFailed());
  }
}

export function* publishPrivacyPolicy(action: ReturnType<typeof actions.publishPrivacyPolicy>) {
  try {
    const token: string = yield call(getIdToken);
    const answer: actions.PolicyDetailsAnswer = yield call(publishPolicy, action.payload.details, token);
    // Publishing makes the page the link of the aerodrome
    yield put(privacyPolicyUrlLoaded(answer.url));
    yield put(actions.publishPrivacyPolicySuccess(answer));
    // The link is pushed to the customs app (functions/customs)
    yield put(reloadCustomsSyncStatus());
  } catch (e) {
    error('Failed to publish the privacy policy', e);
    yield put(actions.publishPrivacyPolicyFailure());
  }
}

export default function* sagas() {
  yield all([
    takeLatest(actions.LOAD_PRIVACY_POLICY, loadPrivacyPolicy),
    takeLatest(actions.LOAD_PRIVACY_POLICY_DETAILS, loadPrivacyPolicyDetails),
    takeLeading(actions.PUBLISH_PRIVACY_POLICY, publishPrivacyPolicy),
  ]);
}
