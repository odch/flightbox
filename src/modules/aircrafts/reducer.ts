import ImmutableItemsArray from '../../util/ImmutableItemsArray';
import * as actions from './actions';
import { AircraftsAction } from './actions';
import reducer from '../../util/reducer';

interface AircraftsState {
  data: InstanceType<typeof ImmutableItemsArray>;
  loading: boolean;
  selected: string | null;
}

function aircraftsLoaded(state: AircraftsState, action: AircraftsAction & { type: typeof actions.AIRCRAFTS_LOADED }) {
  return Object.assign({}, state, {
    data: new ImmutableItemsArray(action.payload.aircrafts),
    loading: false,
  });
}

function setLoading(state: AircraftsState) {
  return Object.assign({}, state, {
    loading: true,
  });
}

// The aircraft loaded before stay; the next dropdown loads them again
function loadFailed(state: AircraftsState) {
  return Object.assign({}, state, {
    loading: false,
  });
}

const ACTION_HANDLERS = {
  [actions.AIRCRAFTS_LOADED]: aircraftsLoaded,
  [actions.SET_AIRCRAFTS_LOADING]: setLoading,
  [actions.LOAD_AIRCRAFTS_FAILED]: loadFailed,
};

const INITIAL_STATE: AircraftsState = {
  data: new ImmutableItemsArray([]),
  loading: false,
  selected: null,
};

export type { AircraftsState };
export default reducer<AircraftsState, AircraftsAction>(INITIAL_STATE, ACTION_HANDLERS);
