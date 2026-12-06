import * as actions from './actions';
import { ReadAccessAction } from './actions';
import { ReadAccessFailure } from './remote';
import reducer from '../../../util/reducer';

interface ReadAccessState {
  // Sorted, as the server answers them
  emails: string[];
  // false until the list arrived, so it is never shown (or changed) on the
  // basis of an empty initial state
  loaded: boolean;
  loading: boolean;
  loadFailed: boolean;
  // Number of changes sent and not yet answered
  pending: number;
  // Why the last change failed, or null
  changeFailure: ReadAccessFailure | null;
}

function loading(state: ReadAccessState) {
  return {
    ...state,
    loading: true,
    loadFailed: false,
  };
}

function loaded(state: ReadAccessState, action: ReadAccessAction & { type: typeof actions.READ_ACCESS_LOADED }) {
  return {
    ...state,
    emails: action.payload.emails,
    loaded: true,
    loading: false,
    loadFailed: false,
    changeFailure: null,
  };
}

function loadFailed(state: ReadAccessState) {
  return {
    ...state,
    loading: false,
    loadFailed: true,
  };
}

function changing(state: ReadAccessState) {
  return {
    ...state,
    pending: state.pending + 1,
    changeFailure: null,
  };
}

function changed(state: ReadAccessState, action: ReadAccessAction & { type: typeof actions.READ_ACCESS_CHANGED }) {
  return {
    ...state,
    emails: action.payload.emails,
    pending: Math.max(0, state.pending - 1),
  };
}

function changeFailed(state: ReadAccessState, action: ReadAccessAction & { type: typeof actions.READ_ACCESS_CHANGE_FAILED }) {
  return {
    ...state,
    pending: Math.max(0, state.pending - 1),
    changeFailure: action.payload.reason,
  };
}

const ACTION_HANDLERS = {
  [actions.LOAD_READ_ACCESS]: loading,
  [actions.READ_ACCESS_LOADED]: loaded,
  [actions.READ_ACCESS_LOAD_FAILED]: loadFailed,
  [actions.GRANT_READ_ACCESS]: changing,
  [actions.REVOKE_READ_ACCESS]: changing,
  [actions.READ_ACCESS_CHANGED]: changed,
  [actions.READ_ACCESS_CHANGE_FAILED]: changeFailed,
};

const INITIAL_STATE: ReadAccessState = {
  emails: [],
  loaded: false,
  loading: false,
  loadFailed: false,
  pending: 0,
  changeFailure: null,
};

export type { ReadAccessState };
export default reducer<ReadAccessState, ReadAccessAction>(INITIAL_STATE, ACTION_HANDLERS);
