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

