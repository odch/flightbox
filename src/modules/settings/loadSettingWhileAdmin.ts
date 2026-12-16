import {call, put, takeLatest} from 'redux-saga/effects';
import {FIREBASE_AUTHENTICATION_EVENT} from '../auth/actions';
import {getIdToken} from '../../util/firebase';
import {error} from '../../util/log';
import {loadSettingValue} from './settingsApi';

type LoadedActionCreator = (value: any) => { type: string };
type Loader = (token: string) => Promise<unknown>;

// Loads a setting only admins may read (functions/settings), with the ID
// token of the admin signed in
export const settingLoader = (name: string): Loader => token => loadSettingValue(name, token);

export function* loadForAdmin(load: Loader, loaded: LoadedActionCreator, what: string) {
  try {
    const token: string = yield call(getIdToken);
    const value: unknown = yield call(load, token);
    yield put(loaded(value));
  } catch (e) {
    error(`Failed to load ${what}`, e);
  }
}

// Admin-only settings are loaded when an admin signs in and reset when
// anybody else (or nobody) is signed in. Their changes answer the stored
// value, so the admin's own changes show at once; changes made elsewhere
// show after the next sign-in or reload.
export function* loadWhileAdmin(load: Loader, loaded: LoadedActionCreator, what: string) {
  yield takeLatest(FIREBASE_AUTHENTICATION_EVENT, function* (action: any) {
    const authData = action.payload.authData;
    if (authData && authData.admin === true) {
      yield call(loadForAdmin, load, loaded, what);
    } else {
      yield put(loaded(null));
    }
  });
}

export function loadSettingWhileAdmin(name: string, loaded: LoadedActionCreator) {
  return loadWhileAdmin(settingLoader(name), loaded, `the setting ${name}`);
}
