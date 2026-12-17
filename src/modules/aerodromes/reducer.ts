import ImmutableItemsArray from '../../util/ImmutableItemsArray';
import * as actions from './actions';
import { AerodromesAction } from './actions';
import reducer from '../../util/reducer';

interface AerodromesState {
  data: InstanceType<typeof ImmutableItemsArray>;
  loading: boolean;
  selected: string | null;
}

function aerodromesLoaded(state: AerodromesState, action: AerodromesAction & { type: typeof actions.AERODROMES_LOADED }) {
  return Object.assign({}, state, {
    data: new ImmutableItemsArray(action.payload.aerodromes),
    loading: false,
  });
}

function setLoading(state: AerodromesState) {
  return Object.assign({}, state, {
    loading: true,
  });
}

// The aerodromes loaded before stay; the next list or dropdown loads them again
function loadFailed(state: AerodromesState) {
  return Object.assign({}, state, {
    loading: false,
  });
}

const ACTION_HANDLERS = {
  [actions.AERODROMES_LOADED]: aerodromesLoaded,
  [actions.SET_AERODROMES_LOADING]: setLoading,
  [actions.LOAD_AERODROMES_FAILED]: loadFailed,
};

const INITIAL_STATE: AerodromesState = {
  data: new ImmutableItemsArray([]),
  loading: false,
  selected: null,
};

export type { AerodromesState };
export default reducer<AerodromesState, AerodromesAction>(INITIAL_STATE, ACTION_HANDLERS);
