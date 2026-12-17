import {all, call, put, select, takeEvery} from 'redux-saga/effects'
import * as actions from './actions';
import {AircraftItem} from './actions';
import {getIdToken} from '../../util/firebase';
import {error} from '../../util/log';
import {loadAircraftRegister, RegisteredAircraft} from '../../util/referenceDataApi';

export const aircraftsSelector = (state: any) => state.aircrafts;

export const toItem = ({registration, ...fields}: RegisteredAircraft): AircraftItem => ({key: registration, ...fields});

// The aircraft register through the API (functions/referenceData), loaded
// for each aircraft dropdown; the browser keeps the answer for an hour.
export function* loadAircrafts() {
  const aircrafts = yield select(aircraftsSelector);
  if (aircrafts.loading !== true) {
    yield put(actions.setAircraftsLoading());
    try {
      const token: string = yield call(getIdToken);
      const register: RegisteredAircraft[] = yield call(loadAircraftRegister, token);
      yield put(actions.aircraftsLoaded(register.map(toItem)));
    } catch (e) {
      error('Failed to load the aircraft register', e);
      yield put(actions.loadAircraftsFailed());
    }
  }
}

export default function* sagas() {
  yield all([
    takeEvery(actions.LOAD_AIRCRAFTS, loadAircrafts),
  ])
}
