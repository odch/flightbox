// Test helper: the auth mode of a build (FA5). webpack.config.js defines
// __FIREBASE_AUTH__ (a boolean, from the project's firebaseAuth through
// buildFirebaseAuth in tasks/generateServerConfig.js) next to
// __CONF__.firebaseAuth; src/util/firebase.ts picks its implementation by
// it when the module loads, so specs set the mode before they require the
// modules (jest.isolateModules or jest.resetModules).
//
//   'firebase'  Firebase Authentication, as before (absent means this)
//   'session'   the instance's own sessions (firebaseAuth: false)

function setAuthMode(mode) {
  if (mode !== 'firebase' && mode !== 'session') {
    throw new Error(`Unknown auth mode ${mode}`);
  }
  const firebaseAuth = mode === 'firebase';
  global.__FIREBASE_AUTH__ = firebaseAuth;
  global.__CONF__ = { ...(global.__CONF__ || {}), firebaseAuth };
}

function clearAuthMode() {
  delete global.__FIREBASE_AUTH__;
  if (global.__CONF__) {
    const { firebaseAuth, ...rest } = global.__CONF__;
    global.__CONF__ = rest;
  }
}

module.exports = { setAuthMode, clearAuthMode };
