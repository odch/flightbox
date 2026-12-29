// The privacy policy Flightbox builds, as the API answers it
// (functions/settings/http/privacyPolicyRoutes.js)

export interface PrivacyPolicyDetails {
  operator: string;
  address: string;
  email: string;
  customs: boolean;
  additions: string | null;
  // The version of the standard text (components/PrivacyPolicy)
  textVersion: number;
}

export interface PublishedPrivacyPolicy extends PrivacyPolicyDetails {
  publishedAt: string;
}

// In days, null where not set: nothing is deleted then
export interface RetentionPeriods {
  movements: number | null;
  messages: number | null;
  ppr: number | null;
}
