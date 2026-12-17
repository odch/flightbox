import * as actions from './actions';
import { ProfileAction } from './actions';
import { FIREBASE_AUTHENTICATION_EVENT } from '../auth/actions';
import reducer from '../../util/reducer';

interface ProfileState {
  profile: Record<string, unknown> | undefined;
  saving: boolean;
  // The account of the session the page shows (from the auth events), null
  // for none: the profile is that account's or undefined
  uid: string | null;
  // The successful saves of the page's account: ProfileForm re-initializes
  // with the stored profile on each, also when it equals the loaded one
  savedCount: number;
}

const INITIAL_STATE: ProfileState = {
  profile: undefined,
  saving: false,
  uid: null,
  savedCount: 0
};

type AuthenticationEvent = { type: typeof FIREBASE_AUTHENTICATION_EVENT; payload: { authData: unknown } };

const uidOf = (authData: unknown): string | null => {
  const uid = authData !== null && typeof authData === 'object' ? (authData as { uid?: unknown }).uid : null;
  return typeof uid === 'string' ? uid : null;
};

// Another account (or none) is shown: its profile is loaded anew
// (profile/sagas onAuthentication). Until then the page shows no profile
// and no saving state of the previous account: nothing it shows can be
// written with the new account's token (the request queue checks the
// account before a request, so a click in the new session would pass it).
const authenticationEvent = (state: ProfileState, action: AuthenticationEvent) => {
  const uid = uidOf(action.payload.authData);
  return uid === state.uid ? state : { ...INITIAL_STATE, uid };
};

// An answer for another account than the one shown (a request of the
// previous session that answered after the switch) is not shown
const profileLoaded = (state: ProfileState, action: ProfileAction & { type: typeof actions.PROFILE_LOADED }) =>
  action.payload.uid === state.uid ? { ...state, profile: action.payload.profile } : state;

const setSaving = (saving: boolean) => (state: ProfileState) => ({
  ...state,
  saving
});

// Counted only while the page shows a save as running: the auth event of
// another account resets saving, so a late success of the previous
// account's save does not re-initialize what the new account typed
const saveSucceeded = (state: ProfileState) =>
  state.saving ? { ...state, saving: false, savedCount: state.savedCount + 1 } : state;

const ACTION_HANDLERS = {
  [FIREBASE_AUTHENTICATION_EVENT]: authenticationEvent,
  [actions.PROFILE_LOADED]: profileLoaded,
  [actions.SAVE_PROFILE]: setSaving(true),
  [actions.SAVE_PROFILE_SUCCESS]: saveSucceeded,
  [actions.SAVE_PROFILE_FAILURE]: setSaving(false),
};

export type { ProfileState };
export default reducer<ProfileState, ProfileAction | AuthenticationEvent>(INITIAL_STATE, ACTION_HANDLERS);
