import {actionChannel, all, call, put, take, takeLatest} from 'redux-saga/effects';
import * as actions from './actions';
import {getIdToken} from '../../../util/firebase';
import {error} from '../../../util/log';
import {changeSettingList, entryPath, loadSettingList} from '../settingsApi';

// The club and the home-base aircraft through the settings API: every
// signed-in user reads them, admins change them entry by entry; each answer
// holds the whole list.
export const LISTS: Record<string, string> = {
  club: 'club-aircraft',
  homeBase: 'home-base-aircraft',
};
const FIELD = 'registrations';

// The registrations as the state keeps them (registration -> true)
export function asSet(list: unknown[]): Record<string, boolean> {
  const aircrafts: Record<string, boolean> = {};
  list
    .filter((registration): registration is string => typeof registration === 'string')
    .forEach(registration => {
      aircrafts[registration] = true;
    });
  return aircrafts;
}

export function* loadList(type: string) {
  try {
    const token: string = yield call(getIdToken);
    const list: unknown[] = yield call(loadSettingList, LISTS[type], FIELD, token);
    yield put(actions.loadAircraftSettingsSuccess(type, asSet(list)));
  } catch (e) {
    error(`Failed to load the aircraft list ${type}`, e);
    yield put(actions.loadAircraftSettingsFailure(type));
  }
}

// Loaded each time a page that uses them opens
export function* loadAircraftSettings() {
  yield all([
    call(loadList, 'club'),
    call(loadList, 'homeBase'),
  ]);
}

type ChangeAction = ReturnType<typeof actions.addAircraft> | ReturnType<typeof actions.removeAircraft>;

// A refused change (e.g. a full list) shows the stored list again
export function* changeAircraft(action: ChangeAction) {
  const {type, name} = action.payload;
  if (!name) {
    return;
  }
  const adding = action.type === actions.ADD_AIRCRAFT;
  try {
    const token: string = yield call(getIdToken);
    const list: unknown[] = yield call(changeSettingList, adding ? 'PUT' : 'DELETE',
      entryPath(LISTS[type], name), FIELD, token);
    yield put(actions.loadAircraftSettingsSuccess(type, asSet(list)));
    if (adding) {
      yield put(actions.addAircraftSuccess(type, name));
    }
  } catch (e) {
    error(`Failed to change the aircraft list ${type}`, e);
    yield call(loadList, type);
  }
}

// One change after the other: each answer holds the whole list, so answers
// of changes sent at the same time could arrive in the wrong order.
export function* changeAircraftInTurn() {
  const changes = yield actionChannel([actions.ADD_AIRCRAFT, actions.REMOVE_AIRCRAFT]);
  while (true) {
    const action: ChangeAction = yield take(changes);
    yield call(changeAircraft, action);
  }
}

export default function* sagas() {
  yield all([
    takeLatest(actions.LOAD_AIRCRAFT_SETTINGS, loadAircraftSettings),
    call(changeAircraftInTurn),
  ])
}
