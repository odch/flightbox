import * as actions from './actions';
import { SettingsAircraftsAction } from './actions';
import reducer from '../../../util/reducer';

interface SettingsAircraftsState {
  // The lists that failed to load and were never loaded (type -> true).
  // Kept under a key of its own, so that the list keys hold nothing but
  // lists; only present once a load failed.
  loadFailed?: Record<string, boolean>;
  // The lists by type (registration -> true)
  [type: string]: Record<string, boolean> | undefined;
}

const INITIAL_STATE: SettingsAircraftsState = {};

type ActionOf<T> = SettingsAircraftsAction & { type: T };

// A new attempt forgets the failures, so the arrival wizard waits for it
function loadAircraftSettings(state: SettingsAircraftsState) {
  if (!state.loadFailed) {
    return state;
  }
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { loadFailed, ...lists } = state;
  return lists;
}

function loadAircraftSettingsSuccess(state: SettingsAircraftsState, action: ActionOf<typeof actions.LOAD_AIRCRAFT_SETTINGS_SUCCESS>) {
  const {type, aircrafts} = action.payload;
  const next: SettingsAircraftsState = Object.assign({}, state, {[type]: aircrafts});
  if (state.loadFailed && state.loadFailed[type]) {
    next.loadFailed = Object.assign({}, state.loadFailed);
    delete next.loadFailed[type];
  }
  return next;
}

// A failed refresh keeps the list loaded before: only a missing list counts
// as failed
function loadAircraftSettingsFailure(state: SettingsAircraftsState, action: ActionOf<typeof actions.LOAD_AIRCRAFT_SETTINGS_FAILURE>) {
  const {type} = action.payload;
  if (state[type]) {
    return state;
  }
  return Object.assign({}, state, {
    loadFailed: Object.assign({}, state.loadFailed, {[type]: true}),
  });
}

const ACTION_HANDLERS = {
  [actions.LOAD_AIRCRAFT_SETTINGS]: loadAircraftSettings,
  [actions.LOAD_AIRCRAFT_SETTINGS_SUCCESS]: loadAircraftSettingsSuccess,
  [actions.LOAD_AIRCRAFT_SETTINGS_FAILURE]: loadAircraftSettingsFailure,
};

export type { SettingsAircraftsState };
export default reducer<SettingsAircraftsState, SettingsAircraftsAction>(INITIAL_STATE, ACTION_HANDLERS);
