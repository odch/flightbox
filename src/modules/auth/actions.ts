export const AUTHENTICATION_INITIALIZED = 'AUTHENTICATION_INITIALIZED' as const;
export const REQUEST_USERNAME_PASSWORD_AUTHENTICATION = 'REQUEST_USERNAME_PASSWORD_AUTHENTICATION' as const;
export const USERNAME_PASSWORD_AUTHENTICATION_FAILURE = 'USERNAME_PASSWORD_AUTHENTICATION_FAILURE' as const;
export const REQUEST_GUEST_TOKEN_AUTHENTICATION = 'REQUEST_GUEST_TOKEN_AUTHENTICATION' as const;
export const GUEST_TOKEN_AUTHENTICATION_FAILURE = 'GUEST_TOKEN_AUTHENTICATION_FAILURE' as const;
export const REQUEST_KIOSK_TOKEN_AUTHENTICATION = 'REQUEST_KIOSK_TOKEN_AUTHENTICATION' as const;
export const KIOSK_TOKEN_AUTHENTICATION_FAILURE = 'KIOSK_TOKEN_AUTHENTICATION_FAILURE' as const;
export const SEND_AUTHENTICATION_EMAIL = 'SEND_AUTHENTICATION_EMAIL' as const;
export const SEND_AUTHENTICATION_EMAIL_SUCCESS = 'SEND_AUTHENTICATION_EMAIL_SUCCESS' as const;
export const SEND_AUTHENTICATION_EMAIL_FAILURE = 'SEND_AUTHENTICATION_EMAIL_FAILURE' as const;
export const VERIFY_OTP_CODE = 'VERIFY_OTP_CODE' as const;
export const OTP_VERIFICATION_FAILURE = 'OTP_VERIFICATION_FAILURE' as const;
export const REQUEST_FIREBASE_AUTHENTICATION = 'REQUEST_FIREBASE_AUTHENTICATION' as const;
export const FIREBASE_AUTHENTICATION = 'FIREBASE_AUTHENTICATION' as const;
export const LOGOUT = 'LOGOUT' as const;
export const FIREBASE_AUTHENTICATION_EVENT = 'FIREBASE_AUTHENTICATION_EVENT' as const;
export const SET_SUBMITTING = 'SET_SUBMITTING' as const;

export const REGISTER_PASSKEY = 'REGISTER_PASSKEY' as const;
export const REGISTER_PASSKEY_SUCCESS = 'REGISTER_PASSKEY_SUCCESS' as const;
export const REGISTER_PASSKEY_FAILURE = 'REGISTER_PASSKEY_FAILURE' as const;
export const LOGIN_WITH_PASSKEY = 'LOGIN_WITH_PASSKEY' as const;
export const LOGIN_WITH_PASSKEY_FAILURE = 'LOGIN_WITH_PASSKEY_FAILURE' as const;
export const LOAD_PASSKEYS = 'LOAD_PASSKEYS' as const;
export const LOAD_PASSKEYS_SUCCESS = 'LOAD_PASSKEYS_SUCCESS' as const;
export const REMOVE_PASSKEY = 'REMOVE_PASSKEY' as const;
export const REMOVE_PASSKEY_SUCCESS = 'REMOVE_PASSKEY_SUCCESS' as const;
export const REMOVE_PASSKEY_FAILURE = 'REMOVE_PASSKEY_FAILURE' as const;
export const ASK_CENTRAL_SIGN_IN_CONFIRMATION = 'ASK_CENTRAL_SIGN_IN_CONFIRMATION' as const;
export const CONFIRM_CENTRAL_SIGN_IN = 'CONFIRM_CENTRAL_SIGN_IN' as const;
export const DECLINE_CENTRAL_SIGN_IN = 'DECLINE_CENTRAL_SIGN_IN' as const;
export const REQUEST_CENTRAL_SIGN_IN = 'REQUEST_CENTRAL_SIGN_IN' as const;
export const CENTRAL_SIGN_IN_FAILURE = 'CENTRAL_SIGN_IN_FAILURE' as const;
export const CONFIRM_EMAIL_WITH_CODE = 'CONFIRM_EMAIL_WITH_CODE' as const;

export interface Passkey {
  credentialId: string;
  deviceName: string;
  createdAt: number | null;
  lastUsedAt?: number | null;
}

export type AuthAction =
  | { type: typeof AUTHENTICATION_INITIALIZED }
  | { type: typeof REQUEST_USERNAME_PASSWORD_AUTHENTICATION; payload: { username: string; password: string } }
  | { type: typeof USERNAME_PASSWORD_AUTHENTICATION_FAILURE }
  | { type: typeof REQUEST_GUEST_TOKEN_AUTHENTICATION; payload: { token: string } }
  | { type: typeof GUEST_TOKEN_AUTHENTICATION_FAILURE }
  | { type: typeof REQUEST_KIOSK_TOKEN_AUTHENTICATION; payload: { token: string } }
  | { type: typeof KIOSK_TOKEN_AUTHENTICATION_FAILURE }
  | { type: typeof SEND_AUTHENTICATION_EMAIL; payload: { email: string; local: boolean } }
  | { type: typeof SEND_AUTHENTICATION_EMAIL_SUCCESS }
  | { type: typeof SEND_AUTHENTICATION_EMAIL_FAILURE; payload: { rateLimited: boolean; retryAfterSeconds?: number } }
  | { type: typeof VERIFY_OTP_CODE; payload: { email: string; code: string } }
  | { type: typeof OTP_VERIFICATION_FAILURE }
  | { type: typeof REQUEST_FIREBASE_AUTHENTICATION; payload: { token: string; failureAction?: AuthAction; shared?: boolean } }
  | { type: typeof FIREBASE_AUTHENTICATION; payload: { authData: unknown } }
  | { type: typeof LOGOUT }
  | { type: typeof FIREBASE_AUTHENTICATION_EVENT; payload: { authData: unknown } }
  | { type: typeof SET_SUBMITTING }
  | { type: typeof REGISTER_PASSKEY }
  | { type: typeof REGISTER_PASSKEY_SUCCESS }
  | { type: typeof REGISTER_PASSKEY_FAILURE; payload: { message?: string } }
  | { type: typeof LOGIN_WITH_PASSKEY; payload: { email?: string } }
  | { type: typeof LOGIN_WITH_PASSKEY_FAILURE; payload?: { emailNotVerified: true } }
  | { type: typeof LOAD_PASSKEYS }
  | { type: typeof LOAD_PASSKEYS_SUCCESS; payload: { passkeys: Passkey[] } }
  | { type: typeof REMOVE_PASSKEY; payload: { credentialId: string } }
  | { type: typeof REMOVE_PASSKEY_SUCCESS; payload: { credentialId: string } }
  | { type: typeof REMOVE_PASSKEY_FAILURE; payload: { credentialId: string; message?: string } }
  | { type: typeof ASK_CENTRAL_SIGN_IN_CONFIRMATION; payload: { email: string } }
  | { type: typeof CONFIRM_CENTRAL_SIGN_IN }
  | { type: typeof DECLINE_CENTRAL_SIGN_IN }
  | { type: typeof REQUEST_CENTRAL_SIGN_IN }
  | { type: typeof CENTRAL_SIGN_IN_FAILURE }
  | { type: typeof CONFIRM_EMAIL_WITH_CODE };

export function markAuthenticationInitialized() {
  return {
    type: AUTHENTICATION_INITIALIZED,
  };
}

export function authenticate(username: string, password: string) {
  return {
    type: REQUEST_USERNAME_PASSWORD_AUTHENTICATION,
    payload: {
      username,
      password,
    },
  };
}

export function authenticateAsGuest(token: string) {
  return {
    type: REQUEST_GUEST_TOKEN_AUTHENTICATION,
    payload: {
      token
    },
  };
}

export function guestTokenAuthenticationFailure() {
  return {
    type: GUEST_TOKEN_AUTHENTICATION_FAILURE,
  };
}

export function authenticateAsKiosk(token: string) {
  return {
    type: REQUEST_KIOSK_TOKEN_AUTHENTICATION,
    payload: {
      token
    },
  };
}

export function kioskTokenAuthenticationFailure() {
  return {
    type: KIOSK_TOKEN_AUTHENTICATION_FAILURE,
  };
}

export function sendAuthenticationEmail(email: string, local: boolean) {
  return {
    type: SEND_AUTHENTICATION_EMAIL,
    payload: {
      email,
      local
    },
  };
}

export function verifyOtpCode(email: string, code: string) {
  return {
    type: VERIFY_OTP_CODE,
    payload: {
      email,
      code,
    },
  };
}

export function otpVerificationFailure() {
  return {
    type: OTP_VERIFICATION_FAILURE,
  };
}

export function sendAuthenticationEmailSuccess() {
  return {
    type: SEND_AUTHENTICATION_EMAIL_SUCCESS,
  };
}

export function sendAuthenticationEmailFailure(rateLimited = false, retryAfterSeconds?: number) {
  return {
    type: SEND_AUTHENTICATION_EMAIL_FAILURE,
    payload: { rateLimited, retryAfterSeconds },
  };
}

export function logout() {
  return {
    type: LOGOUT,
  };
}

export function usernamePasswordAuthenticationFailure() {
  return {
    type: USERNAME_PASSWORD_AUTHENTICATION_FAILURE,
  };
}

export function requestFirebaseAuthentication(token: string, failureAction?: AuthAction, shared = false) {
  return {
    type: REQUEST_FIREBASE_AUTHENTICATION,
    payload: {
      token,
      failureAction,
      shared
    },
  };
}

export function firebaseAuthenticationEvent(authData: unknown) {
  return {
    type: FIREBASE_AUTHENTICATION_EVENT,
    payload: {
      authData,
    },
  };
}

export function setSubmitting() {
  return {
    type: SET_SUBMITTING,
  };
}

export function firebaseAuthentication(authData: unknown) {
  return {
    type: FIREBASE_AUTHENTICATION,
    payload: {
      authData,
    },
  };
}

export function registerPasskey() {
  return {
    type: REGISTER_PASSKEY,
  };
}

export function registerPasskeySuccess() {
  return { type: REGISTER_PASSKEY_SUCCESS };
}

export function registerPasskeyFailure(message?: string) {
  return {
    type: REGISTER_PASSKEY_FAILURE,
    payload: { message },
  };
}

export function loginWithPasskey(email?: string) {
  return {
    type: LOGIN_WITH_PASSKEY,
    payload: { email },
  };
}

// emailNotVerified: the account's address was never verified; the pilot
// signs in with an e-mail code instead, which verifies it.
export function loginWithPasskeyFailure(emailNotVerified = false) {
  return emailNotVerified
    ? { type: LOGIN_WITH_PASSKEY_FAILURE, payload: { emailNotVerified: true as const } }
    : { type: LOGIN_WITH_PASSKEY_FAILURE };
}

export function loadPasskeys() {
  return { type: LOAD_PASSKEYS };
}

export function loadPasskeysSuccess(passkeys: Passkey[]) {
  return {
    type: LOAD_PASSKEYS_SUCCESS,
    payload: { passkeys },
  };
}

export function removePasskey(credentialId: string) {
  return {
    type: REMOVE_PASSKEY,
    payload: { credentialId },
  };
}

export function removePasskeySuccess(credentialId: string) {
  return {
    type: REMOVE_PASSKEY_SUCCESS,
    payload: { credentialId },
  };
}

export function removePasskeyFailure(credentialId: string, message?: string) {
  return {
    type: REMOVE_PASSKEY_FAILURE,
    payload: { credentialId, message },
  };
}

/**
 * The pilot app's sign-in token is for an account this browser did not
 * last sign in with: ask the visitor to continue as its address.
 */
export function askCentralSignInConfirmation(email: string) {
  return {
    type: ASK_CENTRAL_SIGN_IN_CONFIRMATION,
    payload: {
      email,
    },
  };
}

export function confirmCentralSignIn() {
  return {
    type: CONFIRM_CENTRAL_SIGN_IN,
  };
}

export function declineCentralSignIn() {
  return {
    type: DECLINE_CENTRAL_SIGN_IN,
  };
}

/**
 * The login page's button where the central login is the only one
 * (util/centralSignIn, centralLoginOnly): to the login.
 */
export function requestCentralSignIn() {
  return {
    type: REQUEST_CENTRAL_SIGN_IN,
  };
}

/**
 * The sign-in through the central login failed (not: the pilot is not
 * signed in there): the login page shows it.
 */
export function centralSignInFailure() {
  return {
    type: CENTRAL_SIGN_IN_FAILURE,
  };
}

// The session's address is not verified where logins are personal: sign
// out and confirm it with a code sent to it (util/emailConfirmation).
export function confirmEmailWithCode() {
  return { type: CONFIRM_EMAIL_WITH_CODE };
}
