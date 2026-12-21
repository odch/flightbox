// Firebase mode (firebaseAuth absent or true): the user signs in to
// Firebase Authentication with the custom tokens of the functions. The one
// module that loads firebase/app and firebase/auth; only the facade
// (./firebase.ts) loads it, and only in a build of Firebase mode, so a
// build of session mode carries none of it (test/sessionBundle.spec.js).
import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  onAuthStateChanged,
  signInWithCustomToken,
  signOut,
  setPersistence,
  browserSessionPersistence,
} from 'firebase/auth';
import type { AuthUser } from './authClient';

function initialize() {
  if (getApps().length > 0) {
    return;
  }

  // Only Firebase Authentication is used: every read and write goes
  // through the app API, so the app needs no database URL.
  const config = {
    apiKey: __FIREBASE_API_KEY__,
  };

  initializeApp(config);
}

export function watchAuthState(callback: (user: AuthUser | null) => void) {
  initialize();
  onAuthStateChanged(getAuth(), callback);
}

export function authenticate(token: string, shared = false) {
  initialize();
  const auth = getAuth();
  if (!shared) {
    // Individual users: keep Firebase's default (local) persistence, unchanged.
    return signInWithCustomToken(auth, token);
  }
  // Shared devices (kiosk / guest): use session persistence so the login does
  // not outlive the browser session. Fall back to the default if the browser
  // does not support it, rather than blocking sign-in.
  return setPersistence(auth, browserSessionPersistence)
    .catch(() => undefined)
    .then(() => signInWithCustomToken(auth, token));
}

export function requestSignInCode(email: string, airportName: string, themeColor: string, language: string) {
  initialize();

  const functionUrl = `https://europe-west1-${__FIREBASE_PROJECT_ID__}.cloudfunctions.net/generateSignInCode`;

  return fetch(functionUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, airportName, themeColor, language }),
  })
    .then(response => {
      if (!response.ok) {
        return response.json().catch(() => ({})).then((errorData: any) => {
          const error: any = new Error(errorData.error || 'Failed to send sign-in code');
          error.status = response.status;
          error.retryAfterSeconds = errorData.retryAfterSeconds;
          throw error;
        });
      }
    });
}

export function verifyOtpCode(email: string, code: string) {
  initialize();

  const functionUrl = `https://europe-west1-${__FIREBASE_PROJECT_ID__}.cloudfunctions.net/verifySignInCode`;

  return fetch(functionUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, code }),
  })
    .then(response => {
      if (!response.ok) {
        return response.json().then(errorData => {
          throw new Error(errorData.error || 'Invalid or expired code');
        });
      }
      return response.json();
    })
    .then(data => data.token);
}

export function unauth() {
  initialize();
  // Return the promise so callers can await completion before navigating away;
  // otherwise the redirect can race sign-out and leave the session in place.
  return signOut(getAuth());
}

export function getIdToken(): Promise<string> {
  initialize();
  return getAuth().currentUser!.getIdToken();
}

export function isSignedIn() {
  initialize();
  return !!getAuth().currentUser;
}

// The uid of the signed-in user, null when nobody is
export function currentUid(): string | null {
  initialize();
  const user = getAuth().currentUser;
  return user ? user.uid : null;
}
