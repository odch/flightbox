export const LOAD_MOVEMENTS = 'LOAD_MOVEMENTS' as const;
export const SET_MOVEMENTS_LOADING = 'SET_MOVEMENTS_LOADING' as const;
export const LOAD_MOVEMENTS_FAILURE = 'LOAD_MOVEMENTS_FAILURE' as const;
export const SET_MOVEMENTS = 'SET_MOVEMENTS' as const;
export const LOAD_MOVEMENT = 'LOAD_MOVEMENT' as const;
export const ADD_MOVEMENT_BY_KEY = 'ADD_MOVEMENT_BY_KEY' as const;
export const MOVEMENT_BY_KEY_UNAVAILABLE = 'MOVEMENT_BY_KEY_UNAVAILABLE' as const;
export const MOVEMENT_BY_KEY_FORBIDDEN = 'MOVEMENT_BY_KEY_FORBIDDEN' as const;
export const CLEAR_MOVEMENTS_BY_KEY = 'CLEAR_MOVEMENTS_BY_KEY' as const;
export const DELETE_MOVEMENT = 'DELETE_MOVEMENT' as const;
export const INIT_NEW_MOVEMENT = 'INIT_NEW_MOVEMENT' as const;
export const INIT_NEW_MOVEMENT_FROM_MOVEMENT = 'INIT_NEW_MOVEMENT_FROM_MOVEMENT' as const;
export const INIT_NEW_MOVEMENT_FROM_DETECTION = 'INIT_NEW_MOVEMENT_FROM_DETECTION' as const;
export const SAVE_MOVEMENT = 'SAVE_MOVEMENT' as const;
export const SAVE_MOVEMENT_SUCCESS = 'SAVE_MOVEMENT_SUCCESS' as const;
export const SAVE_MOVEMENT_FAILED = 'SAVE_MOVEMENT_FAILED' as const;
export const SAVE_MOVEMENT_PAYMENT_METHOD = 'SAVE_MOVEMENT_PAYMENT_METHOD' as const;
export const EDIT_MOVEMENT = 'EDIT_MOVEMENT' as const;
export const LEAVE_WIZARD = 'LEAVE_WIZARD' as const;
export const START_INITIALIZE_WIZARD = 'START_INITIALIZE_WIZARD' as const;
export const WIZARD_INITIALIZED = 'WIZARD_INITIALIZED' as const;
export const SET_MOVEMENTS_FILTER = 'SET_MOVEMENTS_FILTER' as const;
export const SET_ASSOCIATED_MOVEMENT = 'SET_ASSOCIATED_MOVEMENT' as const;
export const CLEAR_ASSOCIATED_MOVEMENTS = 'CLEAR_ASSOCIATED_MOVEMENTS' as const;
export const SET_ASSOCIATED_MOVEMENTS = 'SET_ASSOCIATED_MOVEMENTS' as const;
export const SET_MOVEMENT_LIST_WINDOW = 'SET_MOVEMENT_LIST_WINDOW' as const;
export const START_MOVEMENT_POLLING = 'START_MOVEMENT_POLLING' as const;
export const STOP_MOVEMENT_POLLING = 'STOP_MOVEMENT_POLLING' as const;
export const REFRESH_MOVEMENTS = 'REFRESH_MOVEMENTS' as const;

export interface AssociatedMovementsByType {
  departures: Record<string, unknown>;
  arrivals: Record<string, unknown>;
}

export interface MovementListWindow {
  next: number | null;
  truncated: boolean;
  version?: number;
}

export type MovementsAction =
  | { type: typeof LOAD_MOVEMENTS; payload: { clear: boolean } }
  | { type: typeof SET_MOVEMENTS_LOADING }
  | { type: typeof LOAD_MOVEMENTS_FAILURE }
  | { type: typeof SET_MOVEMENTS; payload: { movements: unknown } }
  | { type: typeof LOAD_MOVEMENT; payload: { key: string; type: string } }
  | { type: typeof ADD_MOVEMENT_BY_KEY; payload: { movement: unknown } }
  | { type: typeof MOVEMENT_BY_KEY_UNAVAILABLE; payload: { key: string } }
  | { type: typeof MOVEMENT_BY_KEY_FORBIDDEN; payload: { key: string } }
  | { type: typeof CLEAR_MOVEMENTS_BY_KEY }
  | { type: typeof DELETE_MOVEMENT; payload: { movementType: string; key: string; successAction: () => unknown } }
  | { type: typeof INIT_NEW_MOVEMENT; payload: { movementType: string } }
  | { type: typeof INIT_NEW_MOVEMENT_FROM_MOVEMENT; payload: { movementType: string; sourceMovementType: string; sourceMovementKey: string } }
  | { type: typeof INIT_NEW_MOVEMENT_FROM_DETECTION; payload: { movementType: string; date: string; rowId: string } }
  | { type: typeof SAVE_MOVEMENT }
  | { type: typeof SAVE_MOVEMENT_SUCCESS; payload: { key: string; values: unknown } }
  | { type: typeof SAVE_MOVEMENT_FAILED; payload: { error: unknown } }
  | { type: typeof SAVE_MOVEMENT_PAYMENT_METHOD; payload: { movementType: string; key: string; paymentMethod: string } }
  | { type: typeof EDIT_MOVEMENT; payload: { movementType: string; key: string } }
  | { type: typeof LEAVE_WIZARD }
  | { type: typeof START_INITIALIZE_WIZARD }
  | { type: typeof WIZARD_INITIALIZED; payload: { values: Record<string, unknown> } }
  | { type: typeof SET_MOVEMENTS_FILTER; payload: { filter: unknown } }
  | { type: typeof SET_ASSOCIATED_MOVEMENT; payload: { movementType: string; movementKey: string; associatedMovement: unknown } }
  | { type: typeof CLEAR_ASSOCIATED_MOVEMENTS }
  | { type: typeof SET_ASSOCIATED_MOVEMENTS; payload: { associatedMovements: AssociatedMovementsByType; replace: boolean } }
  | { type: typeof SET_MOVEMENT_LIST_WINDOW; payload: MovementListWindow }
  | { type: typeof START_MOVEMENT_POLLING }
  | { type: typeof STOP_MOVEMENT_POLLING }
  | { type: typeof REFRESH_MOVEMENTS };

export function loadMovements(clear: boolean) {
  return {
    type: LOAD_MOVEMENTS,
    payload: {
      clear
    }
  };
}

export function setMovementsLoading() {
  return {
    type: SET_MOVEMENTS_LOADING,
  };
}

export function loadMovementsFailure() {
  return {
    type: LOAD_MOVEMENTS_FAILURE,
  };
}

export function setMovements(movements: unknown) {
  return {
    type: SET_MOVEMENTS,
    payload: {
      movements
    },
  };
}

export function loadMovement(key: string, type: string) {
  return {
    type: LOAD_MOVEMENT,
    payload: {
      key,
      type
    }
  };
}

export function addMovementByKey(movement: unknown) {
  return {
    type: ADD_MOVEMENT_BY_KEY,
    payload: {
      movement
    }
  };
}

// Marks a by-key movement as unavailable (not found / deleted). Resolves the
// associated-movement view to its "not found" state instead of leaving it
// spinning.
export function movementByKeyUnavailable(key: string) {
  return {
    type: MOVEMENT_BY_KEY_UNAVAILABLE,
    payload: {
      key
    }
  };
}

// Marks a by-key movement as readable-only-by-others: it exists and is
// associated, but the read rules deny it (e.g. an associated return flight
// recorded by another pilot on a shared aircraft). The associated-movement
// view shows a "recorded by another person" note rather than offering to
// create a duplicate.
export function movementByKeyForbidden(key: string) {
  return {
    type: MOVEMENT_BY_KEY_FORBIDDEN,
    payload: {
      key
    }
  };
}

export function clearMovementsByKey() {
  return {
    type: CLEAR_MOVEMENTS_BY_KEY
  };
}

export function deleteMovement(movementType: string, key: string, successAction: () => unknown) {
  return {
    type: DELETE_MOVEMENT,
    payload: {
      movementType,
      key,
      successAction,
    },
  };
}

export function initNewMovement(movementType: string) {
  return {
    type: INIT_NEW_MOVEMENT,
    payload: {
      movementType
    }
  };
}

export function initNewMovementFromMovement(movementType: string, sourceMovementType: string, sourceMovementKey: string) {
  return {
    type: INIT_NEW_MOVEMENT_FROM_MOVEMENT,
    payload: {
      movementType,
      sourceMovementType,
      sourceMovementKey
    },
  };
}

// Opens the wizard prefilled from a row of the operator check (movement
// detection); see getDefaultValuesFromDetection.
export function initNewMovementFromDetection(movementType: string, date: string, rowId: string) {
  return {
    type: INIT_NEW_MOVEMENT_FROM_DETECTION,
    payload: {
      movementType,
      date,
      rowId
    },
  };
}

export function saveMovement() {
  return {
    type: SAVE_MOVEMENT,
  };
}

export function saveMovementSuccess(key: string, values: unknown) {
  return {
    type: SAVE_MOVEMENT_SUCCESS,
    payload: {
      key,
      values,
    },
  };
}

export function saveMovementFailed(error: unknown) {
  return {
    type: SAVE_MOVEMENT_FAILED,
    payload: {
      error,
    },
  };
}

export function saveMovementPaymentMethod(movementType: string, key: string, paymentMethod: string) {
  return {
    type: SAVE_MOVEMENT_PAYMENT_METHOD,
    payload: {
      movementType,
      key,
      paymentMethod,
    },
  };
}

export function editMovement(movementType: string, key: string) {
  return {
    type: EDIT_MOVEMENT,
    payload: {
      movementType,
      key,
    },
  };
}

// The wizard page is gone (unmounted): a load for it that is still running
// must not initialize the next wizard or send the user home.
export function leaveWizard() {
  return {
    type: LEAVE_WIZARD,
  };
}

export function startInitializeWizard() {
  return {
    type: START_INITIALIZE_WIZARD,
  };
}

export function wizardInitialized(values: Record<string, unknown>) {
  return {
    type: WIZARD_INITIALIZED,
    payload: {
      values
    }
  };
}

export function setMovementsFilter(filter: unknown) {
  return {
    type: SET_MOVEMENTS_FILTER,
    payload: {
      filter
    }
  };
}

export function setAssociatedMovement(movementType: string, movementKey: string, associatedMovement: unknown) {
  return {
    type: SET_ASSOCIATED_MOVEMENT,
    payload: {
      movementType,
      movementKey,
      associatedMovement
    }
  };
}

export function clearAssociatedMovements() {
  return {
    type: CLEAR_ASSOCIATED_MOVEMENTS
  };
}

// The associations of the rows of a list answer, by type and key. A new
// window replaces both maps; an older page appended merges into them.
export function setAssociatedMovements(associatedMovements: AssociatedMovementsByType, replace: boolean) {
  return {
    type: SET_ASSOCIATED_MOVEMENTS,
    payload: {
      associatedMovements,
      replace
    }
  };
}

// The window of the list API: the cursor of the next older page, whether a
// filtered span was cut, and the change marker the rows were read at (only
// when given: an older page appended keeps the stored one).
export function setMovementListWindow(window: MovementListWindow) {
  return {
    type: SET_MOVEMENT_LIST_WINDOW,
    payload: window
  };
}

// The list is on screen: poll the change marker (sagas only).
export function startMovementPolling() {
  return {
    type: START_MOVEMENT_POLLING
  };
}

// The list is gone: stop polling.
export function stopMovementPolling() {
  return {
    type: STOP_MOVEMENT_POLLING
  };
}

// An own write changed movements: read the loaded window again at once
// (ignored while no polling runs).
export function refreshMovements() {
  return {
    type: REFRESH_MOVEMENTS
  };
}
