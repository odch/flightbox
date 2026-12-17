import * as actions from './actions';
import {SAVE_MOVEMENT_SUCCESS, START_INITIALIZE_WIZARD} from '../movements/actions';
import {defaultDate, editTargetOf} from './selectors';
import {MovementDetectionsState, OPERATOR_CHECK_PATH} from './types';

export const initialState = (): MovementDetectionsState => ({
  date: defaultDate(),
  filter: 'open',
  day: {loading: false, data: null},
  pendingActions: {},
  actionError: null,
  pilots: {},
  linkCandidates: {date: null, loading: false, data: []},
  pendingRecord: null,
  returnTo: null,
});

const rowOf = (state: MovementDetectionsState, rowId: string) => {
  const match = state.day.data && state.day.data.match;
  return match && match.rows ? match.rows[rowId] : undefined;
};

const withoutKey = (map: Record<string, true>, key: string): Record<string, true> => {
  const next = {...map};
  delete next[key];
  return next;
};

// A switch instead of an action handler map: no module-level code reads an
// imported action constant (the movements constants are imported here, and
// the movements sagas import this module's actions).
export default function reducer(
  state: MovementDetectionsState = initialState(),
  action: any
): MovementDetectionsState {
  switch (action.type) {
    case actions.WATCH_DAY_START:
      // Keeps only the error of a failed link after "Erfassen": it is set
      // while the wizard is open and must still show when the check mounts
      // again. Any other error belongs to the previous visit.
      return {
        ...state,
        day: {...state.day, loading: true},
        actionError: state.actionError && state.actionError.origin === 'linkAfterSave'
          ? state.actionError
          : null,
        returnTo: null,
      };
    case actions.SET_DATE:
      return {
        ...state,
        date: action.payload.date,
        day: {loading: true, data: null},
        actionError: null,
        linkCandidates: {date: null, loading: false, data: []},
      };
    case actions.SET_FILTER:
      return {...state, filter: action.payload.filter};
    case actions.DAY_LOADED:
      return {...state, day: {loading: false, data: action.payload.data || null}};
    case actions.PERFORM_ACTION: {
      const key = actions.actionKey(action.payload.detectionIds);
      return {
        ...state,
        pendingActions: {...state.pendingActions, [key]: true},
        actionError: null,
      };
    }
    case actions.ACTION_SUCCEEDED:
      return {...state, pendingActions: withoutKey(state.pendingActions, action.payload.key)};
    case actions.ACTION_FAILED:
      return {
        ...state,
        pendingActions: withoutKey(state.pendingActions, action.payload.key),
        actionError: action.payload.origin
          ? {key: action.payload.key, code: action.payload.code, origin: action.payload.origin}
          : {key: action.payload.key, code: action.payload.code},
      };
    case actions.CLEAR_ACTION_ERROR:
      return state.actionError === null ? state : {...state, actionError: null};
    case actions.LOAD_PILOTS:
      return {
        ...state,
        pilots: {...state.pilots, [action.payload.registration]: {loading: true}},
      };
    case actions.PILOTS_LOADED: {
      const {registration, data} = action.payload;
      return {
        ...state,
        pilots: {
          ...state.pilots,
          [registration]: data ? {loading: false, data} : {loading: false, error: true},
        },
      };
    }
    case actions.LOAD_LINK_CANDIDATES:
      return {
        ...state,
        linkCandidates: {date: action.payload.date, loading: true, data: []},
      };
    case actions.LINK_CANDIDATES_LOADED:
      if (action.payload.date !== state.linkCandidates.date) {
        return state;
      }
      return {
        ...state,
        linkCandidates: {date: action.payload.date, loading: false, data: action.payload.data},
      };
    case actions.RECORD_FROM_ROW: {
      const row = rowOf(state, action.payload.rowId);
      if (!row || !row.prefill) {
        return state;
      }
      return {
        ...state,
        actionError: null,
        returnTo: {
          path: OPERATOR_CHECK_PATH,
          movementType: row.prefill.movementType,
          rowId: action.payload.rowId,
        },
      };
    }
    case actions.EDIT_FROM_ROW: {
      const target = editTargetOf(rowOf(state, action.payload.rowId));
      if (!target) {
        return state;
      }
      return {
        ...state,
        actionError: null,
        returnTo: {path: OPERATOR_CHECK_PATH, movementType: target.type, key: target.key},
      };
    }
    case actions.SET_PENDING_RECORD:
      return {...state, pendingRecord: action.payload.pending};
    case actions.CLEAR_RETURN_TO:
      return {...state, returnTo: null};
    case SAVE_MOVEMENT_SUCCESS: {
      const {returnTo, pendingRecord} = state;
      const values = action.payload && action.payload.values;
      if (
        returnTo && returnTo.rowId && !returnTo.key &&
        pendingRecord && pendingRecord.rowId === returnTo.rowId &&
        values && values.type === pendingRecord.movementType
      ) {
        return {...state, returnTo: {...returnTo, key: action.payload.key}};
      }
      return state;
    }
    case START_INITIALIZE_WIZARD:
      return state.pendingRecord === null ? state : {...state, pendingRecord: null};
    default:
      return state;
  }
}

export type {MovementDetectionsState};
