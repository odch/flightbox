import * as actions from './actions';
import { DeleteMovementFailure, UiMovementsAction } from './actions';
import { DELETE_MOVEMENT, MovementsAction } from '../../movements/actions';
import reducer from '../../../util/reducer';

interface UiMovementsState {
  deleteConfirmation: unknown | null;
  // Why the last delete in the open dialog failed, if it did
  deleteFailure: DeleteMovementFailure | null;
  // The key of the movement whose delete is running (the latest one
  // confirmed), so its dialog shows a spinner and takes no second click
  deleting: string | null;
  selected: string | null;
  filterExpanded: boolean;
}

// The delete of the movements module marks its movement as being deleted.
type DeleteMovementAction = Extract<MovementsAction, { type: typeof DELETE_MOVEMENT }>;

// The key of the movement the open delete dialog shows, if any
function dialogKey(state: UiMovementsState): string | null {
  const item = state.deleteConfirmation as { key?: unknown } | null;
  return item && typeof item.key === 'string' ? item.key : null;
}

// A delete of `key` ended: it no longer runs, unless another one was
// confirmed since (that one keeps its mark).
function endDelete(state: UiMovementsState, key: string) {
  return state.deleting === key ? null : state.deleting;
}

function showDeleteConfirmationDialog(state: UiMovementsState, action: UiMovementsAction & { type: typeof actions.SHOW_DELETE_CONFIRMATION_DIALOG }) {
  return Object.assign({}, state, {
    deleteConfirmation: action.payload.item,
    deleteFailure: null,
  });
}

function hideDeleteConfirmationDialog(state: UiMovementsState) {
  return Object.assign({}, state, {
    deleteConfirmation: null,
    deleteFailure: null,
  });
}

function deleteMovement(state: UiMovementsState, action: DeleteMovementAction) {
  return {
    ...state,
    deleteFailure: null,
    deleting: action.payload.key,
  };
}

// Shown only in the dialog of the movement whose delete failed: the user
// may have closed it and opened another one while the request ran.
function deleteMovementFailed(state: UiMovementsState, action: UiMovementsAction & { type: typeof actions.DELETE_MOVEMENT_FAILED }) {
  const {key, failure} = action.payload;
  return {
    ...state,
    deleteFailure: dialogKey(state) === key ? failure : state.deleteFailure,
    deleting: endDelete(state, key),
  };
}

function deleteMovementSucceeded(state: UiMovementsState, action: UiMovementsAction & { type: typeof actions.DELETE_MOVEMENT_SUCCEEDED }) {
  return {
    ...state,
    deleting: endDelete(state, action.payload.key),
  };
}

function selectMovement(state: UiMovementsState, action: UiMovementsAction & { type: typeof actions.SELECT_MOVEMENT }) {
  return Object.assign({}, state, {
    selected: action.payload.key || null,
  });
}

function setMovementsFilterExpanded(state: UiMovementsState, action: UiMovementsAction & { type: typeof actions.SET_MOVEMENTS_FILTER_EXPANDED }) {
  return {
    ...state,
    filterExpanded: action.payload.expanded
  };
}

const ACTION_HANDLERS = {
  [actions.SHOW_DELETE_CONFIRMATION_DIALOG]: showDeleteConfirmationDialog,
  [actions.HIDE_DELETE_CONFIRMATION_DIALOG]: hideDeleteConfirmationDialog,
  [DELETE_MOVEMENT]: deleteMovement,
  [actions.DELETE_MOVEMENT_FAILED]: deleteMovementFailed,
  [actions.DELETE_MOVEMENT_SUCCEEDED]: deleteMovementSucceeded,
  [actions.SELECT_MOVEMENT]: selectMovement,
  [actions.SET_MOVEMENTS_FILTER_EXPANDED]: setMovementsFilterExpanded,
};

const INITIAL_STATE: UiMovementsState = {
  deleteConfirmation: null,
  deleteFailure: null,
  deleting: null,
  selected: null,
  filterExpanded: false
};

export type { UiMovementsState };
export default reducer<UiMovementsState, UiMovementsAction | DeleteMovementAction>(INITIAL_STATE, ACTION_HANDLERS);
