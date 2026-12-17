import {all, call, put, select, takeLatest} from 'redux-saga/effects'
import * as actions from './actions';
import {AerodromeItem} from './actions';
import {getIdToken} from '../../util/firebase';
import {error} from '../../util/log';
import {Aerodrome, loadAerodromes as loadAerodromeList} from '../../util/referenceDataApi';

export const aerodromesSelector = (state: any) => state.aerodromes;

export const toItem = ({icao, ...fields}: Aerodrome): AerodromeItem => ({key: icao, ...fields});

// The aerodromes through the API (functions/referenceData); the browser
// keeps the answer for an hour.
export function* loadAerodromes() {
  const aerodromes = yield select(aerodromesSelector);
  if (aerodromes.loading !== true) {
    yield put(actions.setAerodromesLoading());
    try {
      const token: string = yield call(getIdToken);
      const list: Aerodrome[] = yield call(loadAerodromeList, token);
      yield put(actions.aerodromesLoaded(list.map(toItem)));
    } catch (e) {
      error('Failed to load the aerodromes', e);
      yield put(actions.loadAerodromesFailed());
    }
  }
}

export default function* sagas() {
  yield all([
    takeLatest(actions.LOAD_AERODROMES, loadAerodromes),
  ])
}
