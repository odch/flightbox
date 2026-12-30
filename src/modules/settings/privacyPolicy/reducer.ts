import * as actions from './actions';
import { PrivacyPolicyAction, VisiblePrivacyPolicy } from './actions';
import type { PublishedPrivacyPolicy } from './types';
import reducer from '../../../util/reducer';

interface PrivacyPolicyState {
  // What the page shows; null without a published one
  visible: { policy: VisiblePrivacyPolicy | null; loaded: boolean; loadFailed: boolean };
  // What admins edit
  details: { policy: PublishedPrivacyPolicy | null; url: string | null; loaded: boolean; loadFailed: boolean };
  publishing: boolean;
  published: boolean;
  publishFailed: boolean;
}

type ActionOf<T extends PrivacyPolicyAction['type']> = Extract<PrivacyPolicyAction, { type: T }>;

const INITIAL_STATE: PrivacyPolicyState = {
  visible: { policy: null, loaded: false, loadFailed: false },
  details: { policy: null, url: null, loaded: false, loadFailed: false },
  publishing: false,
  published: false,
  publishFailed: false,
};

const ACTION_HANDLERS = {
  [actions.LOAD_PRIVACY_POLICY]: (state: PrivacyPolicyState) => ({
    ...state,
    visible: INITIAL_STATE.visible,
  }),
  [actions.PRIVACY_POLICY_LOADED]: (
    state: PrivacyPolicyState,
    { payload: { policy } }: ActionOf<typeof actions.PRIVACY_POLICY_LOADED>
  ) => ({
    ...state,
    visible: { policy, loaded: true, loadFailed: false },
  }),
  [actions.PRIVACY_POLICY_LOAD_FAILED]: (state: PrivacyPolicyState) => ({
    ...state,
    visible: { ...state.visible, loadFailed: true },
  }),
  // A visit starts without the result of an earlier one
  [actions.LOAD_PRIVACY_POLICY_DETAILS]: (state: PrivacyPolicyState) => ({
    ...state,
    details: INITIAL_STATE.details,
    published: false,
    publishFailed: false,
  }),
  [actions.PRIVACY_POLICY_DETAILS_LOADED]: (
    state: PrivacyPolicyState,
    { payload: { policy, url } }: ActionOf<typeof actions.PRIVACY_POLICY_DETAILS_LOADED>
  ) => ({
    ...state,
    details: { policy, url, loaded: true, loadFailed: false },
  }),
  [actions.PRIVACY_POLICY_DETAILS_LOAD_FAILED]: (state: PrivacyPolicyState) => ({
    ...state,
    details: { ...state.details, loadFailed: true },
  }),
  [actions.PUBLISH_PRIVACY_POLICY]: (state: PrivacyPolicyState) => ({
    ...state,
    publishing: true,
    published: false,
    publishFailed: false,
  }),
  [actions.PUBLISH_PRIVACY_POLICY_SUCCESS]: (
    state: PrivacyPolicyState,
    { payload: { policy, url } }: ActionOf<typeof actions.PUBLISH_PRIVACY_POLICY_SUCCESS>
  ) => ({
    ...state,
    details: { policy, url, loaded: true, loadFailed: false },
    publishing: false,
    published: true,
  }),
  [actions.PUBLISH_PRIVACY_POLICY_FAILURE]: (state: PrivacyPolicyState) => ({
    ...state,
    publishing: false,
    publishFailed: true,
  }),
};

export type { PrivacyPolicyState };
export default reducer<PrivacyPolicyState, PrivacyPolicyAction>(INITIAL_STATE, ACTION_HANDLERS);
