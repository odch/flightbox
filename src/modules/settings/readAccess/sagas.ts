import {actionChannel, all, call, put, take, takeLatest} from 'redux-saga/effects';
import {getIdToken} from '../../../util/firebase';
import * as actions from './actions';
import * as remote from './remote';

// Loaded each time the admin tab opens
export function* loadReadAccess() {
  try {
    const idToken = yield call(getIdToken);
    const emails = yield call(remote.loadReadAccess, idToken);
    yield put(actions.readAccessLoaded(emails));
  } catch (e) {
    if (console && typeof console.error === 'function') {
      console.error('Failed to load the logins with read access', e);
    }
    yield put(actions.readAccessLoadFailed());
  }
}

type ChangeAction = ReturnType<typeof actions.grantReadAccess> | ReturnType<typeof actions.revokeReadAccess>;

export function* changeReadAccess(action: ChangeAction) {
  try {
    const idToken = yield call(getIdToken);
    const change = action.type === actions.GRANT_READ_ACCESS ? remote.grantReadAccess : remote.revokeReadAccess;
    const emails = yield call(change, action.payload.email, idToken);
    yield put(actions.readAccessChanged(emails));
  } catch (e) {
    if (console && typeof console.error === 'function') {
      console.error('Failed to change the logins with read access', e);
    }
    const reason = e instanceof remote.ReadAccessError ? e.reason : 'failed';
    yield put(actions.readAccessChangeFailed(reason));
  }
}

// One change after the other: each answer holds the whole list, so answers
// of changes sent at the same time could arrive in the wrong order and show
// a list without the other change.
export function* changeReadAccessInTurn() {
  const changes = yield actionChannel([actions.GRANT_READ_ACCESS, actions.REVOKE_READ_ACCESS]);
  while (true) {
    const action = yield take(changes);
    yield call(changeReadAccess, action);
  }
}

export default function* sagas() {
  yield all([
    takeLatest(actions.LOAD_READ_ACCESS, loadReadAccess),
    call(changeReadAccessInTurn),
  ]);
}
