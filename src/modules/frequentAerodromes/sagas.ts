import {all, call, put, select, takeLatest} from 'redux-saga/effects'
import * as actions from './actions';
import * as remote from './remote';
import {authSelector, canSeeAllMovements} from '../movements/sagas';

export const stateSelector = (state: any) => state.frequentAerodromes;

/**
 * Only admins / logins with read access need this request: their movement list
 * is club-wide, so their own movements may not be in the loaded window (the "row
 * 51" problem). The server counts their own newest movements (GET
 * app/movements/frequent-aerodromes). Regular users already have their own
 * movements in `state.movements` and derive favourites client-side without any
 * request.
 */
export function* loadFrequentAerodromes() {
  try {
    if (typeof __CONF__ !== 'undefined' && __CONF__.profileEnabled === false) {
      return;
    }

    const auth = yield select(authSelector);

    if (!canSeeAllMovements(auth) || !auth.email || auth.guest || auth.kiosk) {
      return;
    }

    const state = yield select(stateSelector);
    if (state.loaded) {
      return;
    }

    // Already without the home aerodrome and cut to the most frequent.
    const data = yield call(remote.loadFrequentAerodromes);

    yield put(actions.frequentAerodromesLoaded(data));
  } catch (e) {
    if (console && typeof console.error === 'function') {
      console.error('Failed to load frequent aerodromes', e);
    }
  }
}

export default function* sagas() {
  yield all([
    takeLatest(actions.LOAD_FREQUENT_AERODROMES, loadFrequentAerodromes),
  ])
}
