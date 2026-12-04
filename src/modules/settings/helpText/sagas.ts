import {all, call, put, takeLatest, takeLeading} from 'redux-saga/effects';
import {getIdToken} from '../../../util/firebase';
import * as actions from './actions';
import * as remote from './remote';

// Loaded where it is shown (help page, admin tab) each time, so a changed
// text shows on the next visit without listening to the database
export function* loadHelpText() {
  try {
    const idToken = yield call(getIdToken);
    const text = yield call(remote.loadHelpText, idToken);
    yield put(actions.helpTextLoaded(text));
  } catch (e) {
    if (console && typeof console.error === 'function') {
      console.error('Failed to load the help text', e);
    }
    yield put(actions.helpTextLoadFailed());
  }
}

export function* saveHelpText(action: ReturnType<typeof actions.saveHelpText>) {
  try {
    const idToken = yield call(getIdToken);
    const text = yield call(remote.saveHelpText, action.payload.text, idToken);
    yield put(actions.saveHelpTextSuccess(text));
  } catch (e) {
    if (console && typeof console.error === 'function') {
      console.error('Failed to save the help text', e);
    }
    yield put(actions.saveHelpTextFailure());
  }
}

export default function* sagas() {
  yield all([
    takeLatest(actions.LOAD_HELP_TEXT, loadHelpText),
    takeLeading(actions.SAVE_HELP_TEXT, saveHelpText),
  ]);
}
