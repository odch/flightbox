import {call, put} from 'redux-saga/effects';
import {getIdToken} from '../../util/firebase';
import {error} from '../../util/log';
import {loadSettingValue, saveSettingValue} from './settingsApi';

type ActionCreator = () => { type: string };
type LoadedActionCreator = (value: any) => { type: string };

export interface SaveSettingActions {
  saving: ActionCreator;
  loaded: LoadedActionCreator;
  saved: ActionCreator;
}

// Saves a setting through the API (admins only) and shows the stored value
// the server answers. When saving fails, the stored value is loaded again,
// so the form does not keep showing a value that was not saved.
export function* saveSetting(name: string, value: unknown, {saving, loaded, saved}: SaveSettingActions) {
  yield put(saving());
  let token: string | null = null;
  try {
    token = yield call(getIdToken);
    const stored: unknown = yield call(saveSettingValue, name, value, token as string);
    yield put(loaded(stored));
  } catch (e) {
    error(`Failed to save the setting ${name}`, e);
    try {
      const stored: unknown = yield call(loadSettingValue, name, token);
      yield put(loaded(stored));
    } catch (reloadError) {
      error(`Failed to load the setting ${name}`, reloadError);
    }
  }
  yield put(saved());
}
