import {buffers} from 'redux-saga';
import {
  actionChannel, all, call, delay, put, race, select, take, takeEvery, takeLatest,
} from 'redux-saga/effects';
import * as actions from './actions';
import * as remote from './remote';
import {SAVE_MOVEMENT_SUCCESS} from '../movements/actions';
import {FIREBASE_AUTHENTICATION_EVENT} from '../auth/actions';
import {editTargetOf, rowSelector} from './selectors';
import {ActionErrorCode, OPERATOR_CHECK_PATH, PerformActionPayload} from './types';
import {getIdToken} from '../../util/firebase';
import {AppApiError, noteRefusal} from '../../util/appApi';
import {createVisibilityChannel, isDocumentHidden} from '../../util/visibilityChannel';
import {error as logError} from '../../util/log';
import {history} from '../../history';
import {functionsUrl} from '../../util/functionsUrl';

export const authSelector = (state: any) => state.auth && state.auth.data;
export const dateSelector = (state: any): string => state.movementDetections.date;
export const pendingRecordSelector = (state: any) => state.movementDetections.pendingRecord;

export const actionsUrl = (date: string) =>
  functionsUrl(`api/v1/movement-detections/${date}/actions`);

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

// Logs the HTTP status or the error type only, never a body or a message
// (the message of an API error names its path).
const logFailure = (message: string, cause: number | unknown) => {
  let detail = 'unknown error';
  if (typeof cause === 'number') {
    detail = `HTTP ${cause}`;
  } else if (cause instanceof AppApiError) {
    detail = `HTTP ${cause.status}`;
  } else if (cause instanceof Error) {
    detail = cause.name;
  }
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

export const POLL_INTERVAL_MS = 30000;
export const FOLLOW_UP_DELAYS_MS = [3000, 6000, 12000];
export const RETRY_BASE_MS = 5000;
export const MAX_RETRY_MS = 300000;
// One day request at its timeout (remote.DAY_TIMEOUT_MS), plus a margin
export const REFRESH_WAIT_MS = 35000;

// The wait before the next poll: the backoff after `failures` failed polls
// in a row; else, after the first `polls` successful polls of the loop,
// short follow-ups (the movement trigger recomputes the day some seconds
// after a movement saved from the check, usually after the check has
// loaded the day again), then the interval.
export const nextDelay = (failures: number, polls: number): number => {
  if (failures > 0) {
    return Math.min(RETRY_BASE_MS * 2 ** (failures - 1), MAX_RETRY_MS);
  }
  const followUp = FOLLOW_UP_DELAYS_MS[polls - 1];
  return followUp === undefined ? POLL_INTERVAL_MS : followUp;
};

// Own changes number their refresh requests; a day loaded after request n
// was issued answers every request up to n (also one issued while no loop
// ran: the next loop's first load answers it).
let refreshRequests = 0;

export const requestRefreshId = (): number => {
  refreshRequests += 1;
  return refreshRequests;
};

export const issuedRefreshId = (): number => refreshRequests;

export const isRefreshedFor = (id: number) => (action: any): boolean =>
  action.type === actions.DAY_REFRESHED && action.payload.id >= id;

// The check is closed (unmount) or the user signed out.
export const isDayStop = (action: any): boolean => action.type === actions.WATCH_DAY_STOP
  || (action.type === FIREBASE_AUTHENTICATION_EVENT && !(action.payload && action.payload.authData));

// Polls the selected day while the operator check is open (admins only;
// the API decides who sees it). A new date or a new start replaces the
// loop (takeLatest); closing the check or signing out ends it.
export function* watchDay() {
  const auth = yield select(authSelector);
  if (!auth || auth.admin !== true) {
    return;
  }
  const date = yield select(dateSelector);
  yield race({
    poll: call(pollDay, date),
    stop: take(isDayStop),
  });
}

// Loads the day at once, then asks for its version (one number) after the
// follow-ups and every POLL_INTERVAL_MS, and loads the day again when the
// version changed. A refresh request (an own change) loads the day in full
// at once, also in a hidden tab and again after a failed attempt, and is
// answered with dayRefreshed once a load that started after it succeeded.
// A hidden tab polls nothing; becoming visible polls at once. A transient
// failure keeps the day on screen and retries with a backoff (logged once
// per streak); a refusal of the API (401, 403, 404) or an invalid date
// (400, or one the client does not send) shows no data and ends the loop
// until the check is opened again or another date is chosen.
export function* pollDay(date: string): any {
  const refreshes = yield actionChannel(actions.REFRESH_DAY, buffers.sliding(1));
  const visibility = yield call(createVisibilityChannel);
  let version: number | null | undefined; // undefined: not loaded yet
  let failures = 0;
  let polls = 0; // successful polls of this loop
  let refresh = false; // an own change asked for the day; until a load succeeds
  let answered = 0; // the highest refresh request this loop has answered
  let wake: any = {};
  try {
    while (true) {
      refresh = refresh || Boolean(wake.refresh);
      if (version === undefined || refresh || !isDocumentHidden()) {
        try {
          // Read before the load starts: a request issued while a load runs
          // is not answered by that load
          const issued = yield call(issuedRefreshId);
          if (version === undefined || refresh || (yield call(remote.loadDayVersion, date)) !== version) {
            const answer = yield call(remote.loadDay, date);
            version = answer.version;
            yield put(actions.dayLoaded(answer.day));
            refresh = false;
            if (issued > answered) {
              answered = issued;
              yield put(actions.dayRefreshed(issued));
            }
          }
          failures = 0;
          polls += 1;
        } catch (e) {
          if (remote.isFinal(e)) {
            yield put(actions.dayLoaded(null));
            return;
          }
          if (failures === 0) {
            logFailure('Failed to load the movement detection day', e);
          }
          failures += 1;
        }
      }
      wake = yield race({
        tick: delay(nextDelay(failures, polls)),
        refresh: take(refreshes),
        visible: take(visibility),
      });
    }
  } finally {
    refreshes.close();
    visibility.close();
  }
}

// Asks the loop for the day at once and waits until a day loaded after the
// request is on screen; at most REFRESH_WAIT_MS (a loop that keeps failing,
// or none running, answers nothing).
export function* refreshAndWait() {
  const id = yield call(requestRefreshId);
  yield put(actions.refreshDay(id));
  yield race({
    refreshed: take(isRefreshedFor(id)),
    timeout: delay(REFRESH_WAIT_MS),
  });
}

// Returns null on success, else the error code. The caller refreshes the
// day; nothing is merged locally.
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
    noteRefusal(response.status, idToken);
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

// Success and conflict (someone else changed the rows) keep the row
// pending until the day loaded after the POST is on screen, so its buttons
// never act on the old status. A failed request (network, timeout, 5xx)
// shows its error at once but still reads the day again: the server may
// have applied it. A refused or invalid request changed nothing.
export function* performAction(action: ReturnType<typeof actions.performAction>) {
  const key = actions.actionKey(action.payload.detectionIds);
  const date = yield select(dateSelector);
  const code = yield call(postAction, date, action.payload);
  if (code === null || code === 'conflict') {
    yield call(refreshAndWait);
  } else if (code === 'failed') {
    const id = yield call(requestRefreshId);
    yield put(actions.refreshDay(id));
  }
  if (code) {
    yield put(actions.actionFailed(key, code));
  } else {
    yield put(actions.actionSucceeded(key));
  }
}

// Names, e-mail and last date of who flew the aircraft recently, as the
// server picks them (no movement reaches the browser).
export function* loadPilots(action: ReturnType<typeof actions.loadPilots>) {
  const {registration} = action.payload;
  try {
    const hints = yield call(remote.loadPilotHints, registration);
    yield put(actions.pilotsLoaded(registration, hints));
  } catch (e) {
    logFailure('Failed to load recent pilots', e);
    yield put(actions.pilotsLoaded(registration, null));
  }
}

// The recorded movements of the day a row can be linked to, as the server
// projects them.
export function* loadLinkCandidates(action: ReturnType<typeof actions.loadLinkCandidates>) {
  const {date} = action.payload;
  try {
    const candidates = yield call(remote.loadLinkCandidates, date);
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

// Links the detections of a row to the movement recorded from it, and asks
// for the day again unless the request was refused or invalid (without
// waiting: the link marks no row pending, and the check is usually not open
// while the wizard saves; when it is, this shows the link, else the first
// load on its return does).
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
  if (code !== 'forbidden' && code !== 'invalid_request') {
    const id = yield call(requestRefreshId);
    yield put(actions.refreshDay(id));
  }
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
