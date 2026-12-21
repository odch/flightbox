// What the facade ./firebase.ts hands its callers in either auth mode:
// Firebase Authentication (./firebaseAuthClient.ts) or the instance's own
// sessions (./sessionAuthClient.ts, firebaseAuth: false). Types only.

// The signed-in user as the auth sagas read it: Firebase's User in
// Firebase mode; in session mode the identity GET /users/me/session
// answers (guest and kiosk by their fixed uids, without an address).
// Never the token.
export interface AuthUser {
  uid: string;
  email: string | null;
  emailVerified: boolean;
}

export type AuthStateCallback = (user: AuthUser | null) => void;

export interface AuthClient {
  watchAuthState(callback: AuthStateCallback): void;
  authenticate(token: string, shared?: boolean): Promise<unknown>;
  requestSignInCode(email: string, airportName: string, themeColor: string, language: string): Promise<void>;
  verifyOtpCode(email: string, code: string): Promise<string>;
  unauth(): Promise<void>;
  getIdToken(): Promise<string>;
  isSignedIn(): boolean;
  currentUid(): string | null;
}
