import {filterSpan, toOrderKey} from './pagination';
import {buffers} from 'redux-saga';
import {
  actionChannel, all, call, cancelled, delay, fork, put, race, select, take, takeEvery, takeLatest
} from 'redux-saga/effects'
import * as actions from './actions';
import * as uiActions from '../ui/movements/actions';
import * as remote from './remote';
import {compareDescending, firebaseToLocal, localToFirebase, transferValues} from '../../util/movements';
import {error} from '../../util/log';
import dates from '../../util/dates';
import ImmutableItemsArray from '../../util/ImmutableItemsArray';
import {loadRemote} from '../profile'
import {profileLoaded} from '../profile/actions'
import {migrateProfile, toAircraftsArray} from '../profile/migration'
import {FIREBASE_AUTHENTICATION_EVENT} from '../auth'
import {history} from '../../history'
import {centralProfileEditUrl} from '../../util/centralSignIn'
import {getIdToken} from '../../util/firebase'
import {setPendingRecord} from '../movementDetections/actions'
import * as detectionsRemote from '../movementDetections/remote'
import {AppApiError} from '../../util/appApi'
import {createVisibilityChannel, isDocumentHidden} from '../../util/visibilityChannel'

export const stateSelector = (state: any) => state.movements;

export const movementSelector = (state: any, key: string) => state.movements.data.getByKey(key);

export const lastSavedMovementSelector = (state: any) => state.movements.lastSaved;

export const wizardFormValuesSelector = (state: any) => state.ui.wizard.values;

// Every new wizard gets a new session number (ui/wizard/reducer.ts reset).
export const wizardSessionSelector = (state: any) => state.ui.wizard.session;

export const authSelector = (state: any) => state.auth.data;

// Admins and the logins with read access (readAccess of GET
// /users/me/session, auth/sagas.ts loadSessionFlags), as the movement API
// decides it (functions/movements/domain/readAccess.js).
export const canSeeAllMovements = (auth: any) => !!(auth && (auth.admin || auth.readAccess));

// Personal access (loginForm email): pilots see their own movements only.
// Elsewhere every signed-in user sees all (functions/movements/domain/policy.js).
export const personalAccess = () =>
  typeof __CONF__ !== 'undefined' && __CONF__ !== null && __CONF__.loginForm === 'email';

export function* getProfileDefaultValues() {
  if (typeof __CONF__ !== 'undefined' && __CONF__.profileEnabled === false) {
    return {}
  }

  const auth = yield select(authSelector)

  if (!auth || !auth.uid || auth.guest === true || auth.kiosk === true) {
    return {}
  }

  // Without the profile the wizard starts with the address of the login
  let p: Record<string, any> = {};
  try {
    const token = yield call(getIdToken);
    const answer = yield call(loadRemote, token);
    p = answer || {};
  } catch (e) {
    error('Failed to load the profile for the defaults', e);
  }
  // A profile kept in the pilot app changes while this page is open. In the
  // store, the aircraft step offers its aircraft and the save prompt after
  // the wizard saves there. Any other profile changes on this page, whose
  // request queue keeps the answers in order (profile/sagas.ts).
  if (centralProfileEditUrl(p) !== null) {
    yield put(profileLoaded(migrateProfile(p).profile, auth.uid));
  }
  const result: Record<string, any> = {};
  for (const key of ['memberNr', 'email', 'firstname', 'lastname', 'phone']) {
    if (key in p) result[key] = p[key];
  }

  const aircrafts = toAircraftsArray(p.aircrafts) || [];
  if (aircrafts.length === 1) {
    const defaultAircraft = aircrafts[0];
    for (const key of ['immatriculation', 'aircraftCategory', 'aircraftType', 'mtow']) {
      if (key in defaultAircraft && defaultAircraft[key] != null) {
        result[key] = defaultAircraft[key];
      }
    }
  } else if (!p.aircrafts) {
    // Backwards compat: profile not yet migrated
    for (const key of ['immatriculation', 'aircraftCategory', 'aircraftType', 'mtow']) {
      if (key in p) result[key] = p[key];
    }
  }

  if (!result.email && auth.email) {
    result.email = auth.email;
  }
  return result;
}

// The values of a new movement that do not come from the profile
export function departureBaseValues(): Record<string, any> {
  return {
    type: 'departure',
    date: dates.localDate(),
    time: dates.localTimeRounded(15, 'up'),
  };
}

export function arrivalBaseValues(): Record<string, any> {
  return {
    type: 'arrival',
    date: dates.localDate(),
    time: dates.localTimeRounded(15, 'down'),
  };
}

export function* getDepartureDefaultValues() {
  const profileDefaultValues = yield call(getProfileDefaultValues)
  return {
    ...profileDefaultValues,
    ...departureBaseValues(),
  };
}

export function* getArrivalDefaultValues() {
  const profileDefaultValues = yield call(getProfileDefaultValues)
  return {
    ...profileDefaultValues,
    ...arrivalBaseValues(),
  };
}

// Resolves the movement a new wizard prefills from. Serves the just-saved
// movement out of memory: guest/kiosk sessions cannot read their own movements
// back where access is personal — they are ownerless and the token carries no
// email claim — so the API answers 404 for them and the cache is the only
// source.
//
// A refused, empty or failed read just means there is no source movement,
// and the wizard opens on plain defaults (a failed read is logged, not
// thrown). Letting it escape instead would send the user to the start page
// via initMovement's backstop — a dead end for a kiosk pilot who simply wants
// to file the departure for the arrival they just recorded.
export function* loadSourceMovement(movementType: string, key: string) {
  const lastSaved = yield select(lastSavedMovementSelector);
  if (lastSaved && lastSaved.key === key && lastSaved.type === movementType) {
    return lastSaved; // already in local form
  }

  // Checked outside the try: an unknown movement type is a programming error
  // and must surface, not degrade into a silently unprefilled form.
  getPathByMovementType(movementType);

  // Always the full record, never a row of the list: rows of others are
  // list views (masked contact data, no createdBy, no fees), and the
  // prefilled form is saved.
  try {
    const val = yield call(remote.loadMovementByKey, movementType, key);
    if (!val) {
      return null;
    }
    return toLocalMovement(val, movementType, key);
  } catch (e) {
    // The API's own 404 resolves to null above, so this is a real failure
    // (outage, functions without the route, an older API): log it like the
    // other readers do, then open the wizard on defaults all the same.
    error('Failed to load source movement', e);
    return null;
  }
}

export function* getDefaultValuesFromArrival(arrivalKey: string) {
  const arrival = yield call(loadSourceMovement, 'arrival', arrivalKey);

  const initialValues = yield call(getDepartureDefaultValues);

  if (arrival) {
    transferValues(arrival, initialValues, [
      'immatriculation',
      'aircraftType',
      'mtow',
      'aircraftCategory',
      'memberNr',
      'lastname',
      'firstname',
      'email',
      'phone',
      { name: 'passengerCount', defaultValue: 0 },
      'location',
      'flightType',
    ]);
  }

  return initialValues;
}

export function* getDefaultValuesFromDeparture(departureKey: string) {
  const departure = yield call(loadSourceMovement, 'departure', departureKey);

  const initialValues = yield call(getArrivalDefaultValues);

  if (departure) {
    transferValues(departure, initialValues, [
      'immatriculation',
      'aircraftType',
      'mtow',
      'aircraftCategory',
      'memberNr',
      'lastname',
      'firstname',
      'email',
      'phone',
      { name: 'passengerCount', defaultValue: 0 },
      'location',
      'flightType',
    ]);

    if (departure.departureRoute === 'circuits') {
      initialValues.arrivalRoute = 'circuits';
    }
  }

  return initialValues;
}

export const movementDetectionsSelector = (state: any) => state.movementDetections;

// The admin's own profile defaults must not end up in a movement recorded
// for somebody else: the values start without the profile (no request for
// it), and these fields are dropped once more should the base values
// ever carry one.
const PROFILE_DEFAULT_FIELDS = [
  'memberNr', 'lastname', 'firstname', 'email', 'phone',
  'immatriculation', 'aircraftType', 'mtow', 'aircraftCategory',
];

const DETECTION_PREFILL_FIELDS = [
  'date', 'time', 'immatriculation', 'aircraftType', 'runway',
  'departureRoute', 'arrivalRoute', 'location', 'landingCount', 'flightType',
];

// Initial values of a movement recorded from a row of the operator check.
// The row (with its server-computed prefill) comes from the day on screen,
// else from the API. Remembers the row, so the saved movement can be
// linked to its detections (movementDetections linkAfterSave).
export function* getDefaultValuesFromDetection(movementType: string, date: string, rowId: string) {
  const md = yield select(movementDetectionsSelector);
  let row: any;
  if (md && md.date === date) {
    const match = md.day && md.day.data && md.day.data.match;
    row = match && match.rows ? match.rows[rowId] : undefined;
  }
  if (!row) {
    try {
      row = yield call(detectionsRemote.loadRow, date, rowId);
    } catch (e) {
      // The wizard's backstop reports this error to Sentry: name the HTTP
      // status only. The AppApiError's message holds the path, whose row
      // id carries an aircraft address or a tow plane's registration.
      if (e instanceof AppApiError) {
        throw new Error(`Movement detection row load failed (HTTP ${e.status})`);
      }
      throw e;
    }
  }

  if (!row || !row.prefill || row.prefill.movementType !== movementType) {
    throw new Error('No prefill for this movement detection row');
  }

  const initialValues = movementType === 'departure'
    ? yield call(departureBaseValues)
    : yield call(arrivalBaseValues);

  PROFILE_DEFAULT_FIELDS.forEach(field => {
    delete initialValues[field];
  });

  const prefill = row.prefill;
  DETECTION_PREFILL_FIELDS.forEach(field => {
    if (prefill[field] !== undefined && prefill[field] !== null) {
      initialValues[field] = prefill[field];
    }
  });

  yield put(setPendingRecord({
    date,
    rowId,
    movementType: movementType as 'departure' | 'arrival',
    detectionIds: Object.keys(row.detectionIds || {}),
  }));

  return initialValues;
}

function hasFilterDateChanged(newFilter: any, previousFilter: any) {
  const newStart = newFilter.date.start
  const newEnd = newFilter.date.end

  const previousStart = previousFilter.date.start
  const previousEnd = previousFilter.date.end

  return newStart !== previousStart || newEnd !== previousEnd;
}

export function* filterMovements() {
  const {filter, previousFilter} = yield select(stateSelector);
  if (hasFilterDateChanged(filter, previousFilter)) {
    yield put(actions.loadMovements(true));
  }
}

// The movement list goes through the app API (GET app/movements/list,
// remote.loadMovementList); changes are noticed by polling its change
// marker (GET app/movements/version) instead of database listeners.

// Movements of both types together per page.
export const PAGE_SIZE = 20;

// How often the polling loop asks for the change marker.
export const POLL_INTERVAL_MS = 15000;

// Rows the server does not list (e.g. foreign rows in the owner's order-key
// range) can fill a page, which then comes back without rows but with a
// cursor. An empty list neither grows nor scrolls, so AutoLoad never asks
// for more: the load follows at most this many such pages at once.
export const MAX_EMPTY_PAGES = 5;

// A refetch of a window longer than one answer reads it in consecutive
// spans; at most this many requests.
export const MAX_REFRESH_CHUNKS = 10;

const EMPTY_ASSOCIATIONS = () => ({departures: {}, arrivals: {}});

const filterSet = (filter: any) => !!(filter && filter.date && filter.date.start && filter.date.end);

type ListAnswer = remote.MovementListAnswer;

function mergeAssociations(answers: ListAnswer[]) {
  const merged: actions.AssociatedMovementsByType = EMPTY_ASSOCIATIONS();
  answers.forEach(answer => {
    Object.assign(merged.departures, answer.associatedMovements.departures);
    Object.assign(merged.arrivals, answer.associatedMovements.arrivals);
  });
  return merged;
}

const rowsOf = (answers: ListAnswer[]) => answers.reduce<any[]>((rows, answer) => rows.concat(answer.movements), []);

// The first page (clear) or the next older one; with the admin date filter
// its whole span (capped by the server, with a note when cut). Loads nothing
// while a load runs, and no older page when none exists or the filter's
// answer is whole. A failure escapes to the caller (loadMovements, or the
// polling loop, which ends on a refusal).
export function* loadMovementPage(action: any) {
  const {clear} = action.payload;

  const state = yield select(stateSelector);
  if (state.loading === true) {
    return;
  }
  const filtered = filterSet(state.filter);
  if (!clear && (filtered || state.next === null)) {
    return;
  }

  yield put(actions.setMovementsLoading());

  let query: remote.MovementListQuery;
  if (filtered) {
    const span = filterSpan(state.filter);
    if (span === null) {
      // An empty period (start after end): the empty list, as an empty
      // database range gave it; the server would refuse it.
      yield put(actions.clearMovementsByKey());
      yield put(actions.setAssociatedMovements(EMPTY_ASSOCIATIONS(), true));
      yield put(actions.setMovementListWindow({next: null, truncated: false}));
      yield put(actions.setMovements(new ImmutableItemsArray([])));
      return;
    }
    query = span;
  } else {
    query = clear ? {limit: PAGE_SIZE} : {limit: PAGE_SIZE, before: state.next};
  }

  const first: ListAnswer = yield call(remote.loadMovementList, query);
  const answers = [first];
  let last = first;
  if (!filtered) {
    while (last.movements.length === 0 && last.next !== null && answers.length <= MAX_EMPTY_PAGES) {
      last = yield call(remote.loadMovementList, {limit: PAGE_SIZE, before: last.next});
      answers.push(last);
    }
  }

  const current = yield select(stateSelector);
  const data = (clear ? new ImmutableItemsArray([]) : current.data)
    .insertAll(rowsOf(answers), compareDescending);

  if (clear) {
    yield put(actions.clearMovementsByKey());
  }
  yield put(actions.setAssociatedMovements(mergeAssociations(answers), clear));
  // The version of the first answer: it was read before any of the data.
  // An older page appended keeps the stored one, so a change between the
  // loads is still noticed by the next poll.
  yield put(actions.setMovementListWindow({
    next: filtered ? null : last.next,
    truncated: filtered && last.truncated,
    ...(clear ? {version: first.version} : {}),
  }));
  yield put(actions.setMovements(data));
}

// LOAD_MOVEMENTS (the list's first page, the next older one, a filter):
// a failure is logged and shown as such.
export function* loadMovements(action: any) {
  try {
    yield call(loadMovementPage, action);
  } catch (e) {
    error('Failed to load movements', e);
    yield put(actions.loadMovementsFailure());
  }
}

// Reads the loaded window again when the change marker moved (or at once
// when forced, after own writes). Failures escape to the polling loop.
// The answer is dropped when the window changed while it was read (a page
// appended, a delete, a new filter, a load); the stored version is still
// the old one then, so the next tick fetches again.
export function* refreshMovementList(force: boolean) {
  const before = yield select(stateSelector);
  if (before.loading || before.version === null) {
    return;
  }

  if (!force) {
    const version: number = yield call(remote.loadMovementsVersion);
    if (version === before.version) {
      return;
    }
  }

  const filtered = filterSet(before.filter);
  const answers: ListAnswer[] = [];
  if (filtered) {
    const span = filterSpan(before.filter);
    if (span === null) {
      return;
    }
    answers.push(yield call(remote.loadMovementList, span));
  } else {
    // From the cursor on (inclusive): exactly the rows of the window. A
    // window longer than one answer is read in consecutive spans; each
    // answer holds every movement in [its next, to], so they join without
    // gap or overlap and the window keeps its length.
    const from = before.next === null ? 0 : before.next;
    answers.push(yield call(remote.loadMovementList, {from}));
    while (answers[answers.length - 1].next !== null && answers.length < MAX_REFRESH_CHUNKS) {
      const to = (answers[answers.length - 1].next as number) - 1;
      answers.push(yield call(remote.loadMovementList, {from, to}));
    }
  }
  const first = answers[0];
  const last = answers[answers.length - 1];

  const after = yield select(stateSelector);
  if (after.loading
    || after.data !== before.data
    || after.next !== before.next
    || after.filter !== before.filter) {
    return;
  }

  yield put(actions.setAssociatedMovements(mergeAssociations(answers), true));
  yield put(actions.setMovementListWindow({
    next: filtered ? null : (last.next !== null ? last.next : before.next),
    truncated: filtered && last.truncated,
    version: first.version,
  }));
  // byKey is kept: the partners loaded for display stay, as with the
  // listeners.
  yield put(actions.setMovements(new ImmutableItemsArray([]).insertAll(rowsOf(answers), compareDescending)));
}

// The actions that end a running polling loop; only the start begins a new
// one (takeLatest: one loop at a time).
export const isPollingControl = (action: any) =>
  action.type === actions.START_MOVEMENT_POLLING
  || action.type === actions.STOP_MOVEMENT_POLLING
  || (action.type === FIREBASE_AUTHENTICATION_EVENT && !(action.payload && action.payload.authData));

const isRefused = (e: unknown) => e instanceof AppApiError && (e.status === 401 || e.status === 403);

// Whether the list has never been loaded and its last load failed.
export function* isFirstLoadFailed() {
  const state = yield select(stateSelector);
  return state.version === null && state.loadingFailed === true && state.loading !== true;
}

// Polls the change marker every POLL_INTERVAL_MS while the list is mounted
// (MovementList starts and stops it) and the tab is visible; a tab that
// becomes visible asks at once, a REFRESH_MOVEMENTS (own writes) reads the
// window at once. A 401/403 (signed out, revoked, shared session) ends the
// loop until the list starts it again; other failures are logged once per
// streak and never change the list on screen.
export function* pollMovements(action: any) {
  if (action.type !== actions.START_MOVEMENT_POLLING) {
    return;
  }
  const refreshes = yield actionChannel(actions.REFRESH_MOVEMENTS, buffers.sliding(1));
  const visibility = yield call(createVisibilityChannel);
  let failing = false;
  try {
    while (true) {
      const wake = yield race({
        tick: delay(POLL_INTERVAL_MS),
        refresh: take(refreshes),
        visible: take(visibility),
      });
      if (isDocumentHidden() && !wake.refresh) {
        continue;
      }
      if (yield call(isFirstLoadFailed)) {
        // Nothing to refresh yet: the first load failed (a cold start
        // beyond the timeout, a network drop). Load it again in place of
        // the refresh; the empty list gives AutoLoad nothing to scroll.
        // A refusal ends the loop as for the refresh.
        try {
          yield call(loadMovementPage, actions.loadMovements(true));
          failing = false;
        } catch (e) {
          yield put(actions.loadMovementsFailure());
          if (isRefused(e)) {
            return;
          }
          if (!failing) {
            error('Failed to load movements', e);
          }
          failing = true;
        }
        continue;
      }
      try {
        yield call(refreshMovementList, !!wake.refresh);
        failing = false;
      } catch (e) {
        if (isRefused(e)) {
          return;
        }
        if (!failing) {
          error('Failed to refresh movements', e);
        }
        failing = true;
      }
    }
  } finally {
    refreshes.close();
    visibility.close();
  }
}

// Drops a row from the list at once (after its delete), if it is listed.
export function* removeListedMovement(key: string) {
  const {data} = yield select(stateSelector);
  if (data.getByKey(key)) {
    yield put(actions.setMovements(data.remove(key)));
  }
}

// The associated movement under a list entry (AssociatedMovement.tsx).
export function* loadMovement(action: any) {
  const {key, type} = action.payload;

  // A partner the user may not read comes without a key (the view shows
  // "recorded by another person"); a stray request does nothing.
  if (typeof key !== 'string') {
    return;
  }

  // Throws for an unknown type (a programming error).
  getPathByMovementType(type);

  // The paired movement is usually in the list too: take it from there
  // instead of one API call per expanded row. Display only: the list holds
  // only movements this user may see, in the view the server gives them.
  const listed = yield select(movementSelector, key);
  if (listed && listed.type === type) {
    yield put(actions.addMovementByKey(listed));
    return;
  }

  try {
    const val = yield call(remote.loadMovementByKey, type, key);

    if (!val) {
      // The API answers 404 both for none and for another pilot's movement.
      // Whoever may read every movement (admins, read access, everybody on
      // shared access) learns that there is none and may create it. A pilot
      // on personal access cannot tell the two apart: the movement may
      // exist, so the view says it was recorded by another person instead of
      // offering a duplicate.
      const auth = yield select(authSelector);
      yield put(canSeeAllMovements(auth) || !personalAccess()
        ? actions.movementByKeyUnavailable(key)
        : actions.movementByKeyForbidden(key));
      return;
    }

    yield put(actions.addMovementByKey(toLocalMovement(val, type, key)));
  } catch (e) {
    // The read failed (or functions without the route answered a 404 without
    // the API's envelope). Mark it forbidden so the associated-movement view
    // never offers to create a movement that may exist. Do not rethrow —
    // that would restart the movements saga.
    error('Failed to load movement', e);
    yield put(actions.movementByKeyForbidden(key));
  }
}

// The key of the movement the open delete dialog shows, if any.
export const deleteConfirmationKeySelector = (state: any): string | null => {
  const item = state.ui.movements.deleteConfirmation;
  return item && typeof item.key === 'string' ? item.key : null;
};

// The list's delete dialog. Never rethrows (that would restart the movements
// saga): a refusal keeps the row and the dialog, which shows the failure.
// The request can take seconds (cold start), and the user may close the
// dialog and open the one of another movement meanwhile: the outcome belongs
// to `key` only. The failure goes to the dialog only if it still shows `key`
// (decided in the ui reducer), the success action (closing the dialog) runs
// only then; the row goes either way, until the page reloads or the user
// signs out: the movements reducer keeps the key of every confirmed delete
// and drops it from any later list write (a page or a refetch read before
// the delete). The window is then read again at once, as others may have
// changed it too.
// A restart of the movements saga (another watcher threw) cancels the
// delete: it then ends as failed, so the mark of the running delete never
// outlives it; the row stays until the next poll reads the window again.
export function* deleteMovement(action: any) {
  const {movementType, key, successAction} = action.payload;
  try {
    try {
      yield call(remote.deleteMovementByKey, movementType, key);
    } catch (e) {
      // Already gone, or none this user may see (the API's own 404 not-found):
      // nothing to delete any more. Any other failure, also a 404 without that
      // reason (functions without the route), keeps the row and the dialog.
      if (!remote.isMovementNotFound(e)) {
        error('Failed to delete movement', e);
        const locked = e instanceof AppApiError && e.reason === 'movement-locked';
        yield put(uiActions.deleteMovementFailed(key, locked ? 'locked' : 'failed'));
        return;
      }
    }
    yield call(removeListedMovement, key);
    yield put(actions.refreshMovements());
    yield put(uiActions.deleteMovementSucceeded(key));
    const dialogKey = yield select(deleteConfirmationKeySelector);
    if (dialogKey === key) {
      yield put(successAction());
    }
  } finally {
    if (yield cancelled()) {
      yield put(uiActions.deleteMovementFailed(key, 'failed'));
    }
  }
}

export function* initNewMovement(action: any) {
  const {movementType} = action.payload;
  const loadInitialValuesSaga = movementType === 'departure'
    ? getDepartureDefaultValues
    : getArrivalDefaultValues;
  yield call(initMovement, loadInitialValuesSaga);
}

export function* initNewMovementFromMovement(action: any) {
  const {movementType, sourceMovementKey} = action.payload;
  const loadInitialValuesSaga = movementType === 'departure'
    ? getDefaultValuesFromArrival
    : getDefaultValuesFromDeparture;
  yield call(initMovement, loadInitialValuesSaga, sourceMovementKey);
}

export function* initNewMovementFromDetection(action: any) {
  const {movementType, date, rowId} = action.payload;
  yield call(initMovement, getDefaultValuesFromDetection, movementType, date, rowId);
}

export function* initMovement(loadInitialValuesSaga: (...args: any[]) => any, ...loadInitialValuesArgs: unknown[]) {
  yield put(actions.startInitializeWizard());
  let initialValues;
  try {
    initialValues = yield call(loadInitialValuesSaga, ...loadInitialValuesArgs);
  } catch (e) {
    // Backstop. The loaders above treat an unreadable source movement as a
    // normal outcome, so reaching this means something unexpected failed. Left
    // unhandled it would leave `ui.wizard.initialized` false forever — the
    // wizard would sit on its spinner with no way to recover, which is how the
    // kiosk "record departure" hang presented. Send the user home instead, as
    // editMovement does.
    error('Failed to initialize movement wizard', e);
    history.push('/');
    return;
  }
  yield put(actions.wizardInitialized(initialValues));
}

export function* editMovement(action: any) {
  const {movementType, key} = action.payload;
  yield put(actions.startInitializeWizard());
  // Always the full record through the API, never a row of the list: rows
  // of others are list views (masked contact data, no createdBy, no fees or
  // payment method) and must never fill a form that is saved. The arrival
  // payment page comes this way too.
  let val;
  try {
    val = yield(call(remote.loadMovementByKey, movementType, key));
  } catch (e) {
    // A failed read — send the user home rather than letting the rejection
    // restart the saga.
    error('Failed to load movement', e);
    history.push('/');
    return;
  }
  if (!val) {
    // None, or another pilot's movement (the API answers 404 for both).
    history.push('/');
    return;
  }
  yield put(actions.wizardInitialized(toLocalMovement(val, movementType, key)));
}

// Every way a wizard starts, and the ways it is left, under one takeLatest:
// a load for a wizard (the movement to edit, the one to prefill from) can
// take seconds through the API, and its late answer must never initialize a
// later wizard (with the old key, so that saving would change the old
// movement) or send the user home from the page they went to. A new start,
// cancelling the wizard or leaving its page cancels a load still running.
// The detection prefill is watched only where movement detection is on.
export function* initWizard(action: any) {
  switch (action.type) {
    case actions.EDIT_MOVEMENT:
      yield call(editMovement, action);
      break;
    case actions.INIT_NEW_MOVEMENT:
      yield call(initNewMovement, action);
      break;
    case actions.INIT_NEW_MOVEMENT_FROM_MOVEMENT:
      yield call(initNewMovementFromMovement, action);
      break;
    case actions.INIT_NEW_MOVEMENT_FROM_DETECTION:
      yield call(initNewMovementFromDetection, action);
      break;
    default:
      // CANCEL_WIZARD, LEAVE_WIZARD: nothing to start; takeLatest has
      // cancelled the load that was running.
      break;
  }
}

export function wizardInitPatterns(): string[] {
  return [
    actions.EDIT_MOVEMENT,
    actions.INIT_NEW_MOVEMENT,
    actions.INIT_NEW_MOVEMENT_FROM_MOVEMENT,
    ...(movementDetectionEnabled() ? [actions.INIT_NEW_MOVEMENT_FROM_DETECTION] : []),
    uiActions.CANCEL_WIZARD,
    actions.LEAVE_WIZARD,
  ];
}

export function* saveMovement(): Generator<any, void, any> {
  const values = yield select(wizardFormValuesSelector);
  const auth = yield select(authSelector);
  const session = yield select(wizardSessionSelector);
  let path: string | undefined;
  let key: string | undefined;

  // Everything that can throw is inside the try, so every save ends with
  // SAVE_MOVEMENT_SUCCESS or SAVE_MOVEMENT_FAILED (the saving notice always
  // ends) and no error reaches the watcher or the root saga.
  try {
    const movement = localToFirebase(values);

    path = getPathByMovementType(movement.type);

    key = movement.key;
    delete movement.key;

    delete movement.type;
    delete movement.associatedMovement;
    // The payment method is the server's (chosen through the payment API,
    // completed by the card payment trigger): an edit never sends it, so a
    // value loaded before the trigger completed it cannot be written back.
    // The write merges top-level fields, so the stored one stays.
    delete movement.paymentMethod;

    if (!key && auth.email) {
      movement.createdBy = auth.email
    }
    if (typeof movement.createdBy === 'string') {
      movement.createdBy_orderKey = toOrderKey(movement.createdBy, movement.negativeTimestamp as number)
    }

    const savedKey: string = yield call(remote.saveMovement, path, key, movement);
    key = savedKey;
    // Only the wizard that started this save shows its outcome.
    if ((yield select(wizardSessionSelector)) === session) {
      yield put(actions.saveMovementSuccess(savedKey, values))
    }
    // The list shows the saved movement at once (ignored while no polling
    // runs, e.g. the list is not on screen).
    yield put(actions.refreshMovements())
  } catch(e) {
    if (console && typeof console.error === 'function') {
      console.error('Failed to save movement', e);
      // Log only non-identifying context; the movement object holds PII
      // (name, email, phone, remarks, member number) that must not persist
      // in the browser console on shared/kiosk devices.
      console.error('movement path', path, 'key', key);
    }
    // Only the wizard that started this save shows its outcome.
    if ((yield select(wizardSessionSelector)) === session) {
      yield put(actions.saveMovementFailed(e))
    }
  }
}

// Saving goes through the app API: a create is not idempotent, and a save
// takes a round trip to the functions (a cold start can take seconds), so
// a second click on "Speichern" meanwhile would record the movement twice.
// A save is ignored while a save of the same wizard is running; once that
// one has ended, saved or failed, the next save starts normally, so a
// failed save can be retried. A save of another wizard (one started
// after the running save's wizard was left) starts at once: it is another
// movement and must not be dropped.
export function* watchSaveMovement() {
  const requests = yield actionChannel(actions.SAVE_MOVEMENT);
  const running = new Set<number>();
  while (true) {
    yield take(requests);
    const session: number = yield select(wizardSessionSelector);
    if (!running.has(session)) {
      running.add(session);
      yield fork(saveOfSession, session, running);
    }
  }
}

function* saveOfSession(session: number, running: Set<number>) {
  try {
    yield call(saveMovement);
  } finally {
    running.delete(session);
  }
}

function getPathByMovementType(type: string) {
  switch(type) {
    case 'departure':
      return '/departures';
    case 'arrival':
      return '/arrivals';
    default:
      throw new Error('Unknown movement type ' + type);
  }
}

// A movement as the API gives it (as stored, without key and type) in the
// local form of the state and the wizard.
function toLocalMovement(stored: any, movementType: string, key: string) {
  const movement = firebaseToLocal(stored);
  movement.key = key;
  movement.type = movementType;
  return movement;
}

const movementDetectionEnabled = () =>
  typeof __CONF__ !== 'undefined' && __CONF__ !== null && __CONF__.movementDetectionEnabled === true;

export default function* sagas() {
  yield all([
    takeEvery(actions.LOAD_MOVEMENTS, loadMovements),
    takeEvery(actions.SET_MOVEMENTS_FILTER, filterMovements),
    takeEvery(actions.LOAD_MOVEMENT, loadMovement),
    takeEvery(actions.DELETE_MOVEMENT, deleteMovement),
    // The patterns are evaluated when the saga starts, never at module load.
    takeLatest(wizardInitPatterns(), initWizard),
    fork(watchSaveMovement),
    // One polling loop at a time; the start, the stop and a sign-out end
    // the running one.
    takeLatest(isPollingControl, pollMovements),
  ])
}
