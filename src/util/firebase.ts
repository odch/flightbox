// The sign-in of the web app, in the auth mode of the build (FA5):
//
// - Firebase mode (firebaseAuth absent or true): Firebase Authentication,
//   as always (./firebaseAuthClient.ts).
// - Session mode (firebaseAuth: false): the instance's own sessions
//   (functions/sessions), which the app keeps itself
//   (./sessionAuthClient.ts); Identity Toolkit and the Secure Token API
//   are off where such an instance runs.
//
// The mode is the build constant __FIREBASE_AUTH__ (webpack.config.js),
// tested inline below: webpack evaluates the condition at build time and
// drops the require of the other mode, so a build of session mode holds
// no firebase/app or firebase/auth code at all (test/sessionBundle.spec.js
// checks the real output). Specs without the constant get Firebase mode.
// Each branch is typed as its module, so that tsc checks that both
// implement AuthClient (the type-only import is erased from the bundle).
// The callers stay the same in both modes; the name of this module is
// kept for them (and for the Cypress bridge below).
import type { AuthClient, AuthStateCallback } from './authClient';
import { changeSettingList, loadSettingList, loadSettingValue, saveSettingValue } from '../modules/settings/settingsApi';
import { appApiRequest } from './appApi';

const client: AuthClient = typeof __FIREBASE_AUTH__ !== 'undefined' && __FIREBASE_AUTH__ === false
  ? require('./sessionAuthClient') as typeof import('./sessionAuthClient')
  : require('./firebaseAuthClient') as typeof import('./firebaseAuthClient');

// Tells `callback` the signed-in user (or null), now or once known, and at
// every change
export function watchAuthState(callback: AuthStateCallback) {
  return client.watchAuthState(callback);
}

// Signs in with the token of a sign-in's answer: the custom token in
// Firebase mode, the sessionToken in session mode. `shared`: a guest or
// kiosk session, which does not outlive the browser session.
export function authenticate(token: string, shared = false) {
  return client.authenticate(token, shared);
}

// The e-mail code; not available in session mode (centralLoginOnly)
export function requestSignInCode(email: string, airportName: string, themeColor: string, language: string) {
  return client.requestSignInCode(email, airportName, themeColor, language);
}

export function verifyOtpCode(email: string, code: string) {
  return client.verifyOtpCode(email, code);
}

// Return the promise so callers can await completion before navigating away;
// otherwise the redirect can race sign-out and leave the session in place.
export function unauth() {
  return client.unauth();
}

// The bearer token of the app's requests: the Firebase ID token, or the
// session token in session mode
export function getIdToken() {
  return client.getIdToken();
}

export function isSignedIn() {
  return client.isSignedIn();
}

// The uid of the signed-in user, null when nobody is
export function currentUid(): string | null {
  return client.currentUid();
}

if ((window as any).Cypress) {
  (window as any).firebase = {
    authenticate,
    unauth,
    // The settings are locked in the database: Cypress reads and changes
    // them through the API, as the signed-in user (e.g. 'lock-date').
    loadSetting: async (name) => loadSettingValue(name, await getIdToken()),
    saveSetting: async (name, value) => saveSettingValue(name, value, await getIdToken()),
    // The lists among the settings (e.g. 'club-aircraft', 'registrations')
    loadSettingList: async (path, field) => loadSettingList(path, field, await getIdToken()),
    changeSettingList: async (method, path, field) => changeSettingList(method, path, field, await getIdToken()),
    // Any other request to the app API, e.g. ('GET', 'messages')
    apiRequest: async (method, path, body) => appApiRequest(method, path, await getIdToken(), body),
    // The bearer token of the signed-in user (the ID token, or the session
    // token in session mode), for the specs' requests to the database's
    // REST API that the rules must refuse
    getIdToken: () => getIdToken(),
  };
}
