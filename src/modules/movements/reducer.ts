import ImmutableItemsArray from '../../util/ImmutableItemsArray';
import * as actions from './actions';
import { WIZARD_FINISH } from '../ui/wizard/actions';
import { DELETE_MOVEMENT_SUCCEEDED } from '../ui/movements/actions';
import { FIREBASE_AUTHENTICATION_EVENT } from '../auth/actions';

interface MovementsFilter {
  date: {
    start: string | null;
    end: string | null;
  };
  immatriculation: string;
  onlyWithoutAssociatedMovement: boolean;
}

interface MovementsState {
  data: any;
  associatedMovements: {
    departures: Record<string, unknown>;
    arrivals: Record<string, unknown>;
  };
  loading: boolean;
  loadingFailed: boolean;
  byKey: Record<string, unknown>;
  lastSaved: Record<string, any> | null;
  filter: MovementsFilter;
  previousFilter: MovementsFilter | null;
  // Keys whose delete the API confirmed, until the page reloads or the user
  // signs out.
  deletedKeys: Record<string, true>;
  // The window of the list API: the cursor of the next older page (null:
  // none older, or a filtered span), whether a filtered span was cut, and
  // the change marker the rows were read at (null before the first load).
  next: number | null;
  truncated: boolean;
  version: number | null;
}

const withoutDeleted = (data: any, deletedKeys: Record<string, true>) => {
  let result = data;
  for (const key in deletedKeys) {
    result = result.remove(key);
  }
  return result;
};

// Every list write passes here. A list answer read before the delete (a
// refetch or a page that was under way) can still hold a movement the API
// has deleted; it must not come back. Push keys are unique, so a deleted key hardly ever returns (another
// tab rewriting the same key is the rare, accepted exception).
// The rows written are current, so an earlier failure to load no longer
// applies (a refresh after a failed load must not leave its message).
export function setMovements(state: MovementsState, action: any) {
  return Object.assign({}, state, {
    data: withoutDeleted(action.payload.movements, state.deletedKeys),
    loading: false,
    loadingFailed: false
  });
}

export function setLoading(state: MovementsState) {
  return Object.assign({}, state, {
    loading: true,
    loadingFailed: false
  });
}

export function setLoadingFailure(state: MovementsState) {
  return Object.assign({}, state, {
    loadingFailed: true,
    loading: false
  });
}

export const setFilter = (state: MovementsState, action: any) => ({
  ...state,
  previousFilter: state.filter,
  filter: action.payload.filter
});

// A read by key that was under way during a confirmed delete must not bring
// the movement back below its paired movement.
export const addMovementByKey = (state: MovementsState, action: any) => {
  const {key} = action.payload.movement;
  if (state.deletedKeys[key]) {
    return state;
  }
  return {
    ...state,
    byKey: {
      ...state.byKey,
      [key]: action.payload.movement
    }
  };
};

export const movementByKeyUnavailable = (state: MovementsState, action: any) => ({
  ...state,
  byKey: {
    ...state.byKey,
    [action.payload.key]: null
  }
});

// Sentinel stored in `byKey` for a movement that exists but is not readable by
// the current user (the API denies it). Distinct from `null` (not found) so the
// associated-movement view can show "recorded by another person" rather than a
// "create" prompt. Compared by reference.
export const FORBIDDEN_MOVEMENT = { forbidden: true } as const;

export const movementByKeyForbidden = (state: MovementsState, action: any) => ({
  ...state,
  byKey: {
    ...state.byKey,
    [action.payload.key]: FORBIDDEN_MOVEMENT
  }
});

export const clearMovementsByKey = (state: MovementsState) => ({
  ...state,
  byKey: {}
});

export const clearAssociatedMovements = (state: MovementsState) => ({
  ...state,
  associatedMovements: INITIAL_STATE.associatedMovements
});

export const setAssociatedMovement = (state: MovementsState, action: any) => ({
  ...state,
  associatedMovements: {
    ...state.associatedMovements,
    [action.payload.movementType === 'departure' ? 'departures' : 'arrivals']: {
      ...state.associatedMovements[action.payload.movementType === 'departure' ? 'departures' : 'arrivals'],
      [action.payload.movementKey]: action.payload.associatedMovement
    }
  }
});

// The movement most recently written, kept so a follow-up wizard — "record
// departure" straight after an arrival, or the reverse — can prefill from it.
// Guest/kiosk cannot read their own movements back — they are ownerless and
// their token carries no email claim, so the movement API's read access
// (functions/movements/domain/readAccess.js) refuses it — which makes this
// the only source for them.
//
// Deliberately a single slot rather than a by-key map: a kiosk browser stays
// open indefinitely and records movements back to back, so a map would grow
// without bound and keep every pilot's PII resident on a shared device.
//
// `values` are the local-form wizard values (date/time, no dateTime), so they
// must not be passed through firebaseToLocal. `key` is overridden explicitly:
// it only comes back from the save for a newly created movement.
export const saveMovementSuccess = (state: MovementsState, action: any) => ({
  ...state,
  lastSaved: { ...action.payload.values, key: action.payload.key }
});

// Dropped when the pilot finishes, so their details do not linger on a shared
// device any longer than the flow needs them. The "record departure" path does
// not go through finish(), so this never clears a movement about to be used.
//
// Not cleared on START_INITIALIZE_WIZARD: initMovement dispatches that *before*
// reading the cache, so clearing there would kill the prefill. If a pilot
// abandons the finish screen without pressing finish, the values survive until
// the next save or until logout (which reloads the page and drops the store).
export const clearLastSaved = (state: MovementsState) => ({
  ...state,
  lastSaved: null
});

// The API confirmed the delete (or answered not-found): drop the row at once
// and remember the key, so later list writes cannot show it again. In
// `byKey`, null means not found (as in movementByKeyUnavailable).
export const deleteConfirmed = (state: MovementsState, action: any) => ({
  ...state,
  data: state.data.remove(action.payload.key),
  byKey: { ...state.byKey, [action.payload.key]: null },
  deletedKeys: { ...state.deletedKeys, [action.payload.key]: true as const }
});

// A 404 not-found only says that this user may not see the movement, so a
// sign-out forgets the deleted keys; a sign-in or token refresh keeps them.
export const authenticationChanged = (state: MovementsState, action: any) =>
  action.payload.authData ? state : { ...state, deletedKeys: {} };

// A new window replaces both maps; an older page appended merges into
// them, its entries winning.
export const setAssociatedMovements = (state: MovementsState, action: any) => {
  const {associatedMovements, replace} = action.payload;
  return {
    ...state,
    associatedMovements: replace
      ? {departures: associatedMovements.departures, arrivals: associatedMovements.arrivals}
      : {
        departures: {...state.associatedMovements.departures, ...associatedMovements.departures},
        arrivals: {...state.associatedMovements.arrivals, ...associatedMovements.arrivals}
      }
  };
};

export const setMovementListWindow = (state: MovementsState, action: any) => {
  const {next, truncated, version} = action.payload;
  return {
    ...state,
    next,
    truncated,
    ...(version !== undefined ? {version} : {})
  };
};

const ACTION_HANDLERS: Record<string, (state: MovementsState, action: any) => MovementsState> = {
  [actions.SET_MOVEMENTS]: setMovements,
  [actions.SET_MOVEMENTS_LOADING]: setLoading,
  [actions.LOAD_MOVEMENTS_FAILURE]: setLoadingFailure,
  [actions.SET_MOVEMENTS_FILTER]: setFilter,
  [actions.ADD_MOVEMENT_BY_KEY]: addMovementByKey,
  [actions.MOVEMENT_BY_KEY_UNAVAILABLE]: movementByKeyUnavailable,
  [actions.MOVEMENT_BY_KEY_FORBIDDEN]: movementByKeyForbidden,
  [actions.CLEAR_MOVEMENTS_BY_KEY]: clearMovementsByKey,
  [actions.SET_ASSOCIATED_MOVEMENT]: setAssociatedMovement,
  [actions.CLEAR_ASSOCIATED_MOVEMENTS]: clearAssociatedMovements,
  [actions.SET_ASSOCIATED_MOVEMENTS]: setAssociatedMovements,
  [actions.SET_MOVEMENT_LIST_WINDOW]: setMovementListWindow,
  [actions.SAVE_MOVEMENT_SUCCESS]: saveMovementSuccess,
  [WIZARD_FINISH]: clearLastSaved,
  [DELETE_MOVEMENT_SUCCEEDED]: deleteConfirmed,
  [FIREBASE_AUTHENTICATION_EVENT]: authenticationChanged,
};

const INITIAL_STATE: MovementsState = {
  data: new ImmutableItemsArray([]),
  associatedMovements: {
    departures: {},
    arrivals: {}
  },
  loading: false,
  loadingFailed: false,
  byKey: {},
  lastSaved: null,
  filter: {
    date: {
      start: null,
      end: null
    },
    immatriculation: '',
    onlyWithoutAssociatedMovement: false
  },
  previousFilter: null,
  deletedKeys: {},
  next: null,
  truncated: false,
  version: null
};

const reducer = (initialState: MovementsState, actionHandlers: Record<string, (state: MovementsState, action: any) => MovementsState>) => {
  return (state: MovementsState = initialState, action: any): MovementsState => {
    const handler = actionHandlers[action.type];
    if (handler) {
      return handler(state, action);
    }
    return state;
  };
};

export type { MovementsState };
export default reducer(INITIAL_STATE, ACTION_HANDLERS);
