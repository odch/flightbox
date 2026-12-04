import * as actions from './actions';
import { HelpTextAction } from './actions';
import reducer from '../../../util/reducer';

interface HelpTextState {
  // null without a text
  text: string | null;
  loaded: boolean;
  loading: boolean;
  // The last load failed: text still holds that of an earlier load, if any
  loadFailed: boolean;
  saving: boolean;
  saved: boolean;
  saveFailed: boolean;
}

function loading(state: HelpTextState) {
  return {
    ...state,
    loading: true,
    loadFailed: false,
  };
}

function loaded(state: HelpTextState, action: HelpTextAction & { type: typeof actions.HELP_TEXT_LOADED }) {
  return {
    ...state,
    text: action.payload.text,
    loaded: true,
    loading: false,
    loadFailed: false,
    // A fresh load starts without the results of an earlier save
    saved: false,
    saveFailed: false,
  };
}

function loadFailed(state: HelpTextState) {
  return {
    ...state,
    loading: false,
    loadFailed: true,
  };
}

function saving(state: HelpTextState) {
  return {
    ...state,
    saving: true,
    saved: false,
    saveFailed: false,
  };
}

function saved(state: HelpTextState, action: HelpTextAction & { type: typeof actions.SAVE_HELP_TEXT_SUCCESS }) {
  return {
    ...state,
    text: action.payload.text,
    loaded: true,
    saving: false,
    saved: true,
  };
}

function saveFailed(state: HelpTextState) {
  return {
    ...state,
    saving: false,
    saveFailed: true,
  };
}

const ACTION_HANDLERS = {
  [actions.LOAD_HELP_TEXT]: loading,
  [actions.HELP_TEXT_LOADED]: loaded,
  [actions.HELP_TEXT_LOAD_FAILED]: loadFailed,
  [actions.SAVE_HELP_TEXT]: saving,
  [actions.SAVE_HELP_TEXT_SUCCESS]: saved,
  [actions.SAVE_HELP_TEXT_FAILURE]: saveFailed,
};

const INITIAL_STATE: HelpTextState = {
  text: null,
  loaded: false,
  loading: false,
  loadFailed: false,
  saving: false,
  saved: false,
  saveFailed: false,
};

export type { HelpTextState };
export default reducer<HelpTextState, HelpTextAction>(INITIAL_STATE, ACTION_HANDLERS);
