// The auth mode of the build: webpack.config.js defines __FIREBASE_AUTH__
// from the project's firebaseAuth (buildFirebaseAuth in
// tasks/generateServerConfig.js; absent means true). false is session
// mode: the instance's own sessions (functions/sessions) instead of
// Firebase Authentication, see projects/Configuration.md. Specs that do
// not set the constant run in Firebase mode.
//
// Read when called. The facade ./firebase.ts tests the constant itself,
// inline, so that webpack drops the implementation of the other mode.
export function isSessionAuth(): boolean {
  return typeof __FIREBASE_AUTH__ !== 'undefined' && __FIREBASE_AUTH__ === false;
}

// The token a sign-in's answer carries for util/firebase.ts authenticate
// in the build's mode: the Firebase custom token ({token}), or in session
// mode the session ({sessionToken, expiresAt, absoluteExpiresAt, kind}).
// undefined for an answer without it (also one of the other mode): no
// sign-in. The one place that knows the field; never logged.
export function signInTokenOf(answer: unknown): string | undefined {
  if (answer === null || typeof answer !== 'object') {
    return undefined;
  }
  const value = (answer as Record<string, unknown>)[isSessionAuth() ? 'sessionToken' : 'token'];
  return typeof value === 'string' && value !== '' ? value : undefined;
}
