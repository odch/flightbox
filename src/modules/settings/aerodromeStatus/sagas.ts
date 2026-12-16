import {all, call, put, select, takeEvery, takeLeading, delay} from 'redux-saga/effects';
import * as actions from './actions';
import * as remote from './remote';
import ImmutableItemsArray from "../../../util/ImmutableItemsArray"
import {getIdToken} from '../../../util/firebase';

export const authSelector = (state: any) => state.auth.data;

// How often the public status page / banner refetch the current status. The
// former Firebase onValue subscription pushed updates instantly; polling trades
// that for a small, bounded delay in exchange for not reading the DB directly.
export const POLL_INTERVAL_MS = 60000;

// The last changes through the API (functions/aerodromeStatus), admins
// only, newest first: the newest is the current status the form shows.
export function* loadAerodromeStatus() {
  try {
    yield put(actions.aerodromeStatusLoading());
    const token: string = yield call(getIdToken);
    const history: remote.StatusEntry[] = yield call(remote.loadHistory, token);

    const current = history[0];
    const data = {
      status: current ? current.status : null,
      details: current && typeof current.details === 'string' ? current.details : '',
    };

    yield put(actions.aerodromeStatusLoaded(data, new ImmutableItemsArray(history)));
  } catch(e) {
    if (console && typeof console.error === 'function') {
      console.error('Failed to load aerodrome status', e);
    }
  }
}

// The server stores who made the change, from the token and the profile
export function* saveAerodromeStatus(action: any) {
  try {
    yield put(actions.setAerodromeStatusSaving());

    const auth = yield select(authSelector);

    if (!auth || auth.admin !== true) {
      throw new Error('Current user is not authenticated as admin');
    }

    const {status, details} = action.payload.data;
    const token: string = yield call(getIdToken);
    yield call(remote.save, {status, details}, token);
    yield put(actions.saveAerodromeStatusSuccess());

    yield call(loadAerodromeStatus);
  } catch(e) {
    if (console && typeof console.error === 'function') {
      console.error('Failed to save aerodrome status', e);
    }
  }
}

// Map the public status API response onto the shape the page/banner render
// (status code, message text, and a numeric timestamp).
export function mapCurrentStatus(response: any) {
  if (!response || !response.status) {
    return null;
  }
  return {
    status: response.status,
    details: response.message,
    timestamp: response.last_update_date
      ? new Date(response.last_update_date).getTime()
      : undefined,
  };
}

// Poll the public status API instead of subscribing to /status in the database
// directly, so the raw node can be restricted to admins and the read path is
// backend-agnostic. Started once (takeLeading) even though both the public
// status page and the start-page banner dispatch the watch action.
export function* pollCurrentAerodromeStatus() {
  while (true) {
    try {
      const response = yield call(remote.fetchCurrentStatus);
      yield put(actions.setCurrentAerodromeStatus(mapCurrentStatus(response)));
    } catch (e) {
      if (console && typeof console.error === 'function') {
        console.error('Failed to load aerodrome status', e);
      }
    }
    yield delay(POLL_INTERVAL_MS);
  }
}

export default function* sagas() {
  yield all([
    takeEvery(actions.LOAD_AERODROME_STATUS, loadAerodromeStatus),
    takeEvery(actions.SAVE_AERODROME_STATUS, saveAerodromeStatus),
    takeLeading(actions.WATCH_CURRENT_AERODROME_STATUS, pollCurrentAerodromeStatus),
  ])
}
