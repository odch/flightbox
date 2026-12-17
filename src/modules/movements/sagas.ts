import {onChildAdded, onChildChanged, onChildRemoved} from 'firebase/database';
import {getPagination, toOrderKey} from './pagination';
import {all, call, fork, put, select, takeEvery, takeLatest, takeLeading} from 'redux-saga/effects'
import createChannel, {monitor} from '../../util/createChannel';
import * as actions from './actions';
import * as remote from './remote';
import {addMovementAssociationListener, removeMovementAssociationListener, removeAllAssociationListeners} from './remote';
import {compareDescending, firebaseToLocal, localToFirebase, transferValues} from '../../util/movements';
import {error} from '../../util/log';
import dates from '../../util/dates';
import ImmutableItemsArray from '../../util/ImmutableItemsArray';
import {loadRemote} from '../profile'
import {toAircraftsArray} from '../profile/migration'
import {FIREBASE_AUTHENTICATION_EVENT} from '../auth'
import {history} from '../../history'
import {getIdToken, loadValue} from '../../util/firebase'
import {setPendingRecord} from '../movementDetections/actions'

export const stateSelector = (state: any) => state.movements;

export const movementSelector = (state: any, key: string) => state.movements.data.getByKey(key);

export const lastSavedMovementSelector = (state: any) => state.movements.lastSaved;

export const wizardFormValuesSelector = (state: any) => state.ui.wizard.values;

export const authSelector = (state: any) => state.auth.data;

// Admins and the logins with read access (readAccess of GET
// /users/me/session, auth/sagas.ts loadSessionFlags); the database rules'
// CAN_SEE_ALL_MOVEMENTS.
export const canSeeAllMovements = (auth: any) => !!(auth && (auth.admin || auth.readAccess));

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
// back — they are ownerless and the token carries no email claim — so the read
// below is denied for them and the cache is the only source.
//
// A denied or empty read is a normal outcome here, not an error: it just means
// there is no source movement, and the wizard opens on plain defaults. Letting
// it escape instead would send the user to the start page via initMovement's
// backstop — a dead end for a kiosk pilot who simply wants to file the
// departure for the arrival they just recorded.
export function* loadSourceMovement(movementType: string, key: string) {
  const lastSaved = yield select(lastSavedMovementSelector);
  if (lastSaved && lastSaved.key === key && lastSaved.type === movementType) {
    return lastSaved; // already in local form
  }

  // Resolved outside the try: an unknown movement type is a programming error
  // and must surface, not degrade into a silently unprefilled form.
  const path = getPathByMovementType(movementType);

  try {
    const snapshot = yield call(remote.loadByKey, path, key);
    const val = snapshot.val();
    if (!val) {
      return null;
    }
    const movement = firebaseToLocal(val);
    movement.key = snapshot.key;
    movement.type = movementType;
    return movement;
  } catch (e) {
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
// else from the database. Remembers the row, so the saved movement can be
// linked to its detections (movementDetections linkAfterSave).
export function* getDefaultValuesFromDetection(movementType: string, date: string, rowId: string) {
  const md = yield select(movementDetectionsSelector);
  let row: any;
  if (md && md.date === date) {
    const match = md.day && md.day.data && md.day.data.match;
    row = match && match.rows ? match.rows[rowId] : undefined;
  }
  if (!row) {
    const snapshot = yield call(loadValue, `/movementDetections/days/${date}/match/rows/${rowId}`);
    row = snapshot.val();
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

export function getOldest(snapshot: any) {
  let oldest: any = null;
  snapshot.forEach((item: any) => {
    const val = item.val();
    if (!oldest || oldest.negativeTimestamp < val.negativeTimestamp) {
      oldest = val
    }
  });
  return oldest;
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

export function* loadMovements(channel: any, action: any) {
  try {
    const {clear} = action.payload;

    const movements = yield select(stateSelector);
    if (movements.loading !== true) {
      yield put(actions.setMovementsLoading());

      const { departures, arrivals } = yield call(loadDeparturesAndArrivals, movements, clear);

      const eventActions = {
        added: actions.movementAdded,
        changed: actions.movementChanged,
        removed: actions.movementDeleted
      };

      yield call(monitorRef, departures.ref, channel, 'departure', eventActions);
      yield call(monitorRef, arrivals.ref, channel, 'arrival', eventActions);

      const existingMovements = clear ? new ImmutableItemsArray([]) : movements.data;

      yield call(addMovements, departures.snapshot, arrivals.snapshot, existingMovements, channel);

      if (clear) {
        yield put(actions.clearMovementsByKey())
        yield put(actions.clearAssociatedMovements())
      }
    }
  } catch(e) {
    error('Failed to load movements', e);
    channel.put(actions.loadMovementsFailure());
  }
}

export function* loadDeparturesAndArrivals(movements: any, clear: boolean) {
  if (movements.filter.date.start && movements.filter.date.end) {
    return yield call(loadDeparturesAndArrivalsFiltered, movements);
  } else {
    return yield call(loadLatestDeparturesAndArrivalsPaged, movements, clear);
  }
}

export function* loadDeparturesAndArrivalsFiltered(movements: any) {
  const auth = yield select(authSelector);
  // Non-admins read only their own movements; the bound also satisfies the
  // read rules, which deny unbounded (non-owner) queries.
  const createdBy = !canSeeAllMovements(auth) ? auth.email : undefined;

  // start and end is the other way round because we're sorting (ascending) by negative timestamp
  const start = dates.negativeTimestampEndOfDay(movements.filter.date.end);
  const end = dates.negativeTimestampStartOfDay(movements.filter.date.start);

  const departures = yield call(
    remote.loadLimited,
    '/departures',
    start,
    null,
    end,
    createdBy
  );

  const arrivals = yield call(
    remote.loadLimited,
    '/arrivals',
    start,
    null,
    end,
    createdBy
  );

  return {departures, arrivals};
}

export function getReloadParams(movements: any) {
  const oldestDeparture = getOldest(movements.departures.snapshot);
  const oldestArrival = getOldest(movements.arrivals.snapshot);

  if (oldestDeparture && oldestArrival) {
    if (oldestDeparture.negativeTimestamp > oldestArrival.negativeTimestamp) {
      return {
        reloadType: 'arrivals',
        reloadEnd: oldestDeparture.negativeTimestamp
      }
    } else {
      return {
        reloadType: 'departures',
        reloadEnd: oldestArrival.negativeTimestamp
      }
    }
  }

  if (oldestDeparture) {
    return {
      reloadType: 'arrivals',
      reloadEnd: oldestDeparture.negativeTimestamp
    }
  }

  if (oldestArrival) {
    return {
      reloadType: 'departures',
      reloadEnd: oldestArrival.negativeTimestamp
    }
  }

  return null
}

export function* loadLatestDeparturesAndArrivalsPaged(movements: any, clear: boolean) {
  const auth = yield select(authSelector);

  const pagination = getPagination(clear ? [] : movements.data.array);

  const departures = yield call(
    remote.loadLimited,
    '/departures',
    pagination.start,
    pagination.limit,
    undefined,
    !canSeeAllMovements(auth) ? auth.email : undefined
  );

  const arrivals = yield call(
    remote.loadLimited,
    '/arrivals',
    pagination.start,
    pagination.limit,
    undefined,
    !canSeeAllMovements(auth) ? auth.email : undefined
  );

  const loadedMovements: any = {
    departures,
    arrivals
  }

  const reloadParams = getReloadParams(loadedMovements)

  if (reloadParams) {
    loadedMovements[reloadParams.reloadType] = yield call(
      remote.loadLimited,
      `/${reloadParams.reloadType}`,
      pagination.start,
      undefined,
      reloadParams.reloadEnd,
      !canSeeAllMovements(auth) ? auth.email : undefined
    )
  }

  return loadedMovements
}

export function* addMovements(departuresSnapshot: any, arrivalsSnapshot: any, existingMovements: any, channel: any) {
  const movements: any[] = [];

  departuresSnapshot.forEach(transformToLocal(movements, 'departure'));
  arrivalsSnapshot.forEach(transformToLocal(movements, 'arrival'));

  const auth = yield select(authSelector);

  const filteredMovements = canSeeAllMovements(auth) || !auth.email
    ? movements
    : movements.filter((movement: any) => movement.createdBy === auth.email)

  const newData = existingMovements.insertAll(filteredMovements, compareDescending);

  yield call(monitorAssociations, newData, existingMovements, channel)

  channel.put(actions.setMovements(newData));
}

export function* monitorAssociations(newMovements: any, oldMovements: any, channel: any) {
  newMovements.array
    .filter((movement: any) => !oldMovements.containsKey(movement.key))
    .forEach((movement: any) => monitorAssociation(movement, channel))

  oldMovements.array
    .filter((movement: any) => !newMovements.containsKey(movement.key))
    .forEach((movement: any) => removeMovementAssociationListener(movement.type, movement.key))
}

export function monitorAssociation(movement: any, channel: any) {
  addMovementAssociationListener(movement.type, movement.key, (snapshot) => {
    channel.put(actions.setAssociatedMovement(movement.type, movement.key, snapshot.val()));
  })
}

const movementListeners: Record<string, Array<() => void>> = { departure: [], arrival: [] };

function unsubscribeAllMovementListeners() {
  Object.keys(movementListeners).forEach(type => {
    movementListeners[type].forEach(fn => fn());
    movementListeners[type] = [];
  });
  removeAllAssociationListeners();
}

export function* monitorRef(ref: any, channel: any, movementType: string, eventActions: any) {
  movementListeners[movementType].forEach(fn => fn());
  movementListeners[movementType] = [
    onChildAdded(ref, createDelegate(channel, eventActions.added, movementType)),
    onChildChanged(ref, createDelegate(channel, eventActions.changed, movementType)),
    onChildRemoved(ref, createDelegate(channel, eventActions.removed, movementType)),
  ];
}

export function createDelegate(channel: any, action: Function, movementType: string) {
  return (snapshot: any) => channel.put(action(snapshot, movementType))
}

export function* movementAdded(channel: any, action: any) {
  const {snapshot, movementType} = action.payload;
  const state = yield select(stateSelector);
  yield call(addMovementToState, snapshot, movementType, state, channel, true);
}

export function* movementChanged(channel: any, action: any) {
  const {snapshot, movementType} = action.payload;
  const currentState = yield call(removeMovementFromState, snapshot, channel);
  yield call(addMovementToState, snapshot, movementType, currentState, channel, false);
}

export function* movementDeleted(channel: any, action: any) {
  const {snapshot} = action.payload;
  yield call(removeMovementFromState, snapshot, channel);
}

export function* addMovementToState(snapshot: any, movementType: string, currentState: any, channel: any, applyFillInGuard = false) {
  const {data} = currentState;

  if (!data.getByKey(snapshot.key)) {
    const movement = transformSnapshotToLocal(snapshot, movementType);
    if (!movement) return;

    const auth = yield select(authSelector);
    if (!auth) return;
    if (!canSeeAllMovements(auth) && auth.email && movement.createdBy !== auth.email) {
      return;
    }

    const newData = data.insert(movement, compareDescending);

    if (applyFillInGuard && newData.array[newData.array.length - 1].key === movement.key) {
      return;
    }

    yield call(monitorAssociation, movement, channel)

    channel.put(actions.setMovements(newData));
  }
}

export function* removeMovementFromState(snapshot: any, channel: any) {
  const {data} = yield select(stateSelector);

  const movement = data.getByKey(snapshot.key)

  if (!movement) {
    return {
      data
    }
  }

  const newState = {
    data: data.remove(snapshot.key)
  };

  yield call(removeMovementAssociationListener, movement.type, movement.key)

  channel.put(actions.setMovements(newState.data));

  return newState;
}

export function* loadMovement(action: any) {
  const {key, type} = action.payload;

  const path = getPathByMovementType(type);

  try {
    const snapshot = yield call(remote.loadByKey, path, key);

    const val = snapshot.val();
    if (!val) {
      yield put(actions.movementByKeyUnavailable(key));
      return;
    }

    const movement = firebaseToLocal(val);
    movement.key = snapshot.key;
    movement.type = type;

    yield put(actions.addMovementByKey(movement));
  } catch (e) {
    // The read was rejected — typically the movement belongs to another pilot
    // (e.g. an associated return flight on a shared aircraft) and is denied by
    // the read rules. Mark it forbidden so the associated-movement view shows a
    // "recorded by another person" note rather than offering to create a
    // duplicate. Do not rethrow — that would restart the movements saga.
    yield put(actions.movementByKeyForbidden(key));
  }
}

export function* deleteMovement(action: any) {
  const {movementType, key, successAction} = action.payload;
  yield call(remote.removeMovement, getPathByMovementType(movementType), key);
  yield put(successAction());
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
  let movement = yield(select(movementSelector, key));
  if (!movement) {
    const path = getPathByMovementType(movementType);
    let snapshot;
    try {
      snapshot = yield(call(remote.loadByKey, path, key));
    } catch (e) {
      // Not readable (another pilot's movement) or a transient failure — send
      // the user home rather than letting the rejection restart the saga.
      history.push('/');
      return;
    }
    const val = snapshot.val();
    if (!val) {
      history.push('/');
      return;
    }
    movement = firebaseToLocal(val);
    movement.key = snapshot.key;
    movement.type = movementType;
  }
  yield put(actions.wizardInitialized(movement));
}

export function* saveMovement() {
  const values = yield select(wizardFormValuesSelector);
  const auth = yield select(authSelector);

  const movement = localToFirebase(values);

  const path = getPathByMovementType(movement.type);

  let key = movement.key;
  delete movement.key;

  delete movement.type;
  delete movement.associatedMovement;

  if (!key && auth.email) {
    movement.createdBy = auth.email
  }
  if (typeof movement.createdBy === 'string') {
    movement.createdBy_orderKey = toOrderKey(movement.createdBy, movement.negativeTimestamp as number)
  }

  try {
    key = yield call(remote.saveMovement, path, key, movement);
    yield put(actions.saveMovementSuccess(key, values))
  } catch(e) {
    if (console && typeof console.error === 'function') {
      console.error('Failed to save movement', e);
      // Log only non-identifying context; the movement object holds PII
      // (name, email, phone, remarks, member number) that must not persist
      // in the browser console on shared/kiosk devices.
      console.error('movement path', path, 'key', key);
    }
    yield put(actions.saveMovementFailed(e))
  }
}

export function* saveMovementPaymentMethod(action: any) {
  const {movementType, key, paymentMethod} = action.payload;
  const path = getPathByMovementType(movementType);
  try {
    yield call(remote.saveMovement, path, key, {
      paymentMethod
    });
  } catch(e) {
    if (console && typeof console.error === 'function') {
      console.error('Failed to save movement payment method', e);
      console.error('movement key', key);
    }
  }
}

// Through the API a create is not idempotent and takes long enough (CORS
// preflight, cold start) for a second click on "Speichern" to send it
// again, so further saves are ignored while one is running. The database
// path keeps takeEvery: there a save offline waits until the connection is
// back, and ignoring saves meanwhile would drop them.
export function watchSaveMovement() {
  return remote.movementWritesViaApi()
    ? takeLeading(actions.SAVE_MOVEMENT, saveMovement)
    : takeEvery(actions.SAVE_MOVEMENT, saveMovement);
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

const transformSnapshotToLocal = (snapshot: any, movementType: string) => {
  const val = snapshot.val();
  if (!val) return null;
  const movement = firebaseToLocal(val);
  movement.key = snapshot.key;
  movement.type = movementType;
  return movement;
}

const transformToLocal = (movements: any[], movementType: string) => (item: any) => {
  const movement = transformSnapshotToLocal(item, movementType);
  if (movement) movements.push(movement);
}

export function* teardownOnAuthLost(action: any) {
  if (!action.payload.authData) {
    unsubscribeAllMovementListeners();
  }
}

const movementDetectionEnabled = () =>
  typeof __CONF__ !== 'undefined' && __CONF__ !== null && __CONF__.movementDetectionEnabled === true;

export default function* sagas() {
  const channel = createChannel();

  // Evaluated when the saga starts, never at module load.
  const featureWatchers = movementDetectionEnabled()
    ? [takeEvery(actions.INIT_NEW_MOVEMENT_FROM_DETECTION, initNewMovementFromDetection)]
    : [];

  yield all([
    fork(monitor, channel),
    takeEvery(actions.LOAD_MOVEMENTS, loadMovements, channel),
    takeEvery(actions.SET_MOVEMENTS_FILTER, filterMovements),
    takeEvery(actions.MOVEMENT_ADDED, movementAdded, channel),
    takeEvery(actions.MOVEMENT_CHANGED, movementChanged, channel),
    takeEvery(actions.MOVEMENT_DELETED, movementDeleted, channel),
    takeEvery(actions.LOAD_MOVEMENT, loadMovement),
    takeEvery(actions.DELETE_MOVEMENT, deleteMovement),
    takeEvery(actions.INIT_NEW_MOVEMENT, initNewMovement),
    takeEvery(actions.INIT_NEW_MOVEMENT_FROM_MOVEMENT, initNewMovementFromMovement),
    watchSaveMovement(),
    takeEvery(actions.SAVE_MOVEMENT_PAYMENT_METHOD, saveMovementPaymentMethod),
    takeLatest(actions.EDIT_MOVEMENT, editMovement),
    takeEvery(FIREBASE_AUTHENTICATION_EVENT, teardownOnAuthLost),
    ...featureWatchers,
  ])
}
