import {buffers, END, eventChannel} from 'redux-saga';
import {all, call, put, race, select, take, takeEvery, takeLatest} from 'redux-saga/effects';
import {onValue} from 'firebase/database';
import * as actions from './actions';
import * as remote from './remote';
import * as movementsRemote from '../movements/remote';
import {SAVE_MOVEMENT_SUCCESS} from '../movements/actions';
import {editTargetOf, rowSelector} from './selectors';
import {
  ActionErrorCode,
  LinkCandidate,
  MovementType,
  OPERATOR_CHECK_PATH,
  PerformActionPayload,
  PilotHint,
} from './types';
import firebase, {getIdToken} from '../../util/firebase';
import {firebaseToLocal} from '../../util/movements';
import dates from '../../util/dates';
import {error as logError} from '../../util/log';
import {history} from '../../history';

export const MAX_PILOT_HINTS = 3;

export const authSelector = (state: any) => state.auth && state.auth.data;
export const dateSelector = (state: any): string => state.movementDetections.date;
export const pendingRecordSelector = (state: any) => state.movementDetections.pendingRecord;

export const actionsUrl = (date: string) =>
  `https://europe-west1-${__FIREBASE_PROJECT_ID__}.cloudfunctions.net/api/v1/movement-detections/${date}/actions`;

export const errorCode = (status: number): ActionErrorCode => {
  if (status === 400) {
    return 'invalid_request';
  }
  if (status === 401 || status === 403) {
    return 'forbidden';
  }
  if (status === 409) {
    return 'conflict';
  }
  return 'failed';
};

// Logs the HTTP status or the error type only, never a body or a message.
const logFailure = (message: string, cause: number | unknown) => {
  const detail = typeof cause === 'number'
    ? `HTTP ${cause}`
    : (cause instanceof Error ? cause.name : 'unknown error');
  logError(message, new Error(`${message} (${detail})`));
};

// Only the documented fields; an empty note is not sent.
export const toRequestBody = (payload: PerformActionPayload): Record<string, unknown> => {
  const body: Record<string, unknown> = {
    action: payload.action,
    detectionIds: payload.detectionIds,
  };
  const note = typeof payload.note === 'string' ? payload.note.trim() : '';
  if (note) {
    body.note = note;
  }
  if (payload.resolution) {
    body.resolution = payload.resolution;
  }
  if (payload.reason) {
    body.reason = payload.reason;
  }
  if (payload.movement) {
    body.movement = {type: payload.movement.type, key: payload.movement.key};
  }
  return body;
};

// Buffered, so the empty day emitted on a cancelled listener is not lost
// when it arrives while the saga is busy.
export function createDayChannel(date: string) {
  const path = `/movementDetections/days/${date}`;
  return eventChannel<ReturnType<typeof actions.dayLoaded>>(emit => onValue(
    firebase(path),
    snapshot => emit(actions.dayLoaded(snapshot.val())),
    e => {
      logError(`Listener for ${path} was cancelled`, e);
      emit(actions.dayLoaded(null));
      emit(END);
    }
  ), buffers.expanding<ReturnType<typeof actions.dayLoaded>>(4));
}

export function* listenToDay(channel: any) {
  while (true) {
    const action = yield take(channel);
    yield put(action);
  }
}

// Live listener on the selected day (admins only: the node is admin read).
// A new date or a new start replaces the listener (takeLatest); the stop
// action or a cancellation closes it.
export function* watchDay() {
  const auth = yield select(authSelector);
  if (!auth || auth.admin !== true) {
    return;
  }
  const date = yield select(dateSelector);
  const channel = yield call(createDayChannel, date);
  try {
    yield race({
      listen: call(listenToDay, channel),
      stop: take(actions.WATCH_DAY_STOP),
    });
  } finally {
    channel.close();
  }
}

// Returns null on success, else the error code. The live listener shows the
// result; nothing is merged locally.
export function* postAction(date: string, payload: PerformActionPayload) {
  try {
    const idToken = yield call(getIdToken);
    const response = yield call(fetch, actionsUrl(date), {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(toRequestBody(payload)),
    });
    if (!response.ok) {
      logFailure('Movement detection action failed', response.status);
      return errorCode(response.status);
    }
    return null;
  } catch (e) {
    logFailure('Movement detection action failed', e);
    return 'failed' as ActionErrorCode;
  }
}

export function* performAction(action: ReturnType<typeof actions.performAction>) {
  const key = actions.actionKey(action.payload.detectionIds);
  const date = yield select(dateSelector);
  const code = yield call(postAction, date, action.payload);
  if (code) {
    yield put(actions.actionFailed(key, code));
  } else {
    yield put(actions.actionSucceeded(key));
  }
}

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

const pilotKey = (movement: any): string => {
  const email = str(movement.email);
  if (email) {
    return email.toLowerCase();
  }
  return [str(movement.firstname), str(movement.lastname)]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
};

// Most recent first, one entry per person, at most three. Names and email
// only: nothing else of the movements (phone numbers above all) is kept.
export const toPilotHints = (movements: any[]): PilotHint[] => {
  const sorted = movements
    .filter(movement => movement && typeof movement.dateTime === 'string')
    .sort((a, b) => (a.dateTime < b.dateTime ? 1 : a.dateTime > b.dateTime ? -1 : 0));
  const seen = new Set<string>();
  const hints: PilotHint[] = [];
  for (const movement of sorted) {
    const key = pilotKey(movement);
    if (!key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    const hint: PilotHint = {lastDate: dates.isoUtcToLocal(movement.dateTime).date};
    const firstname = str(movement.firstname);
    const lastname = str(movement.lastname);
    const email = str(movement.email);
    if (firstname) {
      hint.firstname = firstname;
    }
    if (lastname) {
      hint.lastname = lastname;
    }
    if (email) {
      hint.email = email;
    }
    hints.push(hint);
    if (hints.length === MAX_PILOT_HINTS) {
      break;
    }
  }
  return hints;
};

const valuesOf = (snapshot: any): any[] => {
  const value = snapshot && snapshot.val();
  return value && typeof value === 'object' ? Object.values(value) : [];
};

export function* loadPilots(action: ReturnType<typeof actions.loadPilots>) {
  const {registration} = action.payload;
  try {
    const departures = yield call(remote.loadRecentByImmatriculation, '/departures', registration);
    const arrivals = yield call(remote.loadRecentByImmatriculation, '/arrivals', registration);
    const hints = toPilotHints([...valuesOf(departures), ...valuesOf(arrivals)]);
    yield put(actions.pilotsLoaded(registration, hints));
  } catch (e) {
    logFailure('Failed to load recent pilots', e);
    yield put(actions.pilotsLoaded(registration, null));
  }
}

export const toLinkCandidates = (snapshot: any, type: MovementType): LinkCandidate[] => {
  const candidates: LinkCandidate[] = [];
  if (!snapshot || typeof snapshot.forEach !== 'function') {
    return candidates;
  }
  snapshot.forEach((child: any) => {
    const value = child.val();
    if (!value || value.anonymized === true || !value.dateTime) {
      return;
    }
    const movement: any = firebaseToLocal(value);
    const candidate: LinkCandidate = {
      type,
      key: child.key,
      time: movement.time,
      immatriculation: movement.immatriculation || '',
    };
    if (movement.runway) {
      candidate.runway = movement.runway;
    }
    const route = type === 'departure' ? movement.departureRoute : movement.arrivalRoute;
    if (route) {
      candidate.route = route;
    }
    if (typeof movement.landingCount === 'number') {
      candidate.landingCount = movement.landingCount;
    }
    candidates.push(candidate);
  });
  return candidates;
};

const compareCandidates = (a: LinkCandidate, b: LinkCandidate) =>
  a.time.localeCompare(b.time) || a.type.localeCompare(b.type) || a.key.localeCompare(b.key);

export function* loadLinkCandidates(action: ReturnType<typeof actions.loadLinkCandidates>) {
  const {date} = action.payload;
  try {
    // start and end are swapped: the query sorts by negative timestamp
    const start = dates.negativeTimestampEndOfDay(date);
    const end = dates.negativeTimestampStartOfDay(date);
    const departures = yield call(movementsRemote.loadLimited, '/departures', start, null, end);
    const arrivals = yield call(movementsRemote.loadLimited, '/arrivals', start, null, end);
    const candidates = [
      ...toLinkCandidates(departures.snapshot, 'departure'),
      ...toLinkCandidates(arrivals.snapshot, 'arrival'),
    ].sort(compareCandidates);
    yield put(actions.linkCandidatesLoaded(date, candidates));
  } catch (e) {
    logFailure('Failed to load link candidates', e);
    yield put(actions.linkCandidatesLoaded(date, []));
  }
}

// The admin page entry is replaced by the operator check tab, so the
// browser's back button and the wizard's finish lead back to it.
export function* recordFromRow(action: ReturnType<typeof actions.recordFromRow>) {
  const {rowId} = action.payload;
  const row = yield select(rowSelector, rowId);
  if (!row || !row.prefill) {
    return;
  }
  const date = yield select(dateSelector);
  history.replace(OPERATOR_CHECK_PATH);
  history.push(`/${row.prefill.movementType}/new/detection/${date}/${rowId}`);
}

export function* editFromRow(action: ReturnType<typeof actions.editFromRow>) {
  const row = yield select(rowSelector, action.payload.rowId);
  const target = editTargetOf(row);
  if (!target) {
    return;
  }
  history.replace(OPERATOR_CHECK_PATH);
  history.push(`/${target.type}/${target.key}`);
}

// Links the detections of a row to the movement recorded from it.
export function* linkAfterSave(action: any) {
  const pending = yield select(pendingRecordSelector);
  const values = action.payload && action.payload.values;
  if (!pending || !values || values.type !== pending.movementType) {
    return;
  }
  const code = yield call(postAction, pending.date, {
    action: 'recorded',
    detectionIds: pending.detectionIds,
    movement: {type: pending.movementType, key: action.payload.key},
  });
  if (code) {
    yield put(actions.actionFailed(actions.actionKey(pending.detectionIds), code, 'linkAfterSave'));
  } else {
    yield put(actions.setPendingRecord(null));
    yield put(actions.clearActionError());
  }
}

export default function* sagas() {
  yield all([
    takeLatest([actions.WATCH_DAY_START, actions.SET_DATE], watchDay),
    takeEvery(actions.PERFORM_ACTION, performAction),
    takeEvery(actions.LOAD_PILOTS, loadPilots),
    takeLatest(actions.LOAD_LINK_CANDIDATES, loadLinkCandidates),
    takeEvery(actions.RECORD_FROM_ROW, recordFromRow),
    takeEvery(actions.EDIT_FROM_ROW, editFromRow),
    takeEvery(SAVE_MOVEMENT_SUCCESS, linkAfterSave),
  ]);
}
