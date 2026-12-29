import type { PrivacyPolicyDetails, PublishedPrivacyPolicy, RetentionPeriods } from './types';

export const LOAD_PRIVACY_POLICY = 'LOAD_PRIVACY_POLICY' as const;
export const PRIVACY_POLICY_LOADED = 'PRIVACY_POLICY_LOADED' as const;
export const PRIVACY_POLICY_LOAD_FAILED = 'PRIVACY_POLICY_LOAD_FAILED' as const;
export const LOAD_PRIVACY_POLICY_DETAILS = 'LOAD_PRIVACY_POLICY_DETAILS' as const;
export const PRIVACY_POLICY_DETAILS_LOADED = 'PRIVACY_POLICY_DETAILS_LOADED' as const;
export const PRIVACY_POLICY_DETAILS_LOAD_FAILED = 'PRIVACY_POLICY_DETAILS_LOAD_FAILED' as const;
export const PUBLISH_PRIVACY_POLICY = 'PUBLISH_PRIVACY_POLICY' as const;
export const PUBLISH_PRIVACY_POLICY_SUCCESS = 'PUBLISH_PRIVACY_POLICY_SUCCESS' as const;
export const PUBLISH_PRIVACY_POLICY_FAILURE = 'PUBLISH_PRIVACY_POLICY_FAILURE' as const;

export type VisiblePrivacyPolicy = PublishedPrivacyPolicy & { retention: RetentionPeriods };

export interface PolicyDetailsAnswer {
  policy: PublishedPrivacyPolicy | null;
  // The address of the page
  url: string;
}

export type PrivacyPolicyAction =
  | { type: typeof LOAD_PRIVACY_POLICY }
  | { type: typeof PRIVACY_POLICY_LOADED; payload: { policy: VisiblePrivacyPolicy | null } }
  | { type: typeof PRIVACY_POLICY_LOAD_FAILED }
  | { type: typeof LOAD_PRIVACY_POLICY_DETAILS }
  | { type: typeof PRIVACY_POLICY_DETAILS_LOADED; payload: PolicyDetailsAnswer }
  | { type: typeof PRIVACY_POLICY_DETAILS_LOAD_FAILED }
  | { type: typeof PUBLISH_PRIVACY_POLICY; payload: { details: PrivacyPolicyDetails } }
  | { type: typeof PUBLISH_PRIVACY_POLICY_SUCCESS; payload: PolicyDetailsAnswer }
  | { type: typeof PUBLISH_PRIVACY_POLICY_FAILURE };

// The page, for everybody
export function loadPrivacyPolicy() {
  return { type: LOAD_PRIVACY_POLICY };
}

export function privacyPolicyLoaded(policy: VisiblePrivacyPolicy | null) {
  return { type: PRIVACY_POLICY_LOADED, payload: { policy } };
}

export function privacyPolicyLoadFailed() {
  return { type: PRIVACY_POLICY_LOAD_FAILED };
}

// The entries last published, for admins
export function loadPrivacyPolicyDetails() {
  return { type: LOAD_PRIVACY_POLICY_DETAILS };
}

export function privacyPolicyDetailsLoaded({ policy, url }: PolicyDetailsAnswer) {
  return { type: PRIVACY_POLICY_DETAILS_LOADED, payload: { policy, url } };
}

export function privacyPolicyDetailsLoadFailed() {
  return { type: PRIVACY_POLICY_DETAILS_LOAD_FAILED };
}

export function publishPrivacyPolicy(details: PrivacyPolicyDetails) {
  return { type: PUBLISH_PRIVACY_POLICY, payload: { details } };
}

export function publishPrivacyPolicySuccess({ policy, url }: PolicyDetailsAnswer) {
  return { type: PUBLISH_PRIVACY_POLICY_SUCCESS, payload: { policy, url } };
}

export function publishPrivacyPolicyFailure() {
  return { type: PUBLISH_PRIVACY_POLICY_FAILURE };
}
