// What a Cypress run needs to know of the project it tests, derived from
// the project config as the app's build derives it (webpack.config.js,
// tasks/generateServerConfig.js): the mode of the sign-in, the origin of
// the Cloud Functions and the Realtime Database (test environment).
// cypress.config.js exposes it to the specs (cypress/support/runConfig.js).
//
//   cypress-testing, cypress-testing-api   Firebase mode, the deployed
//                                          cypress-testing project
//   cypress-sessions                       session mode, the emulators
//
// Only these projects: the suite signs in as admin and deletes the
// movements of the project it runs against, so a run must never reach a
// real aerodrome (e.g. `npm run cy:open --project=lszt`). Firebase mode
// only against the cypress-testing Firebase project, session mode only
// on an emulator-only demo-* project with the database on this machine.
// Anything missing or else fails the run before any spec.
const projects = require('../projects');
const { buildFirebaseAuth, buildFunctionsOrigin } = require('./generateServerConfig');

const ENV = 'test';

const RUN_PROJECTS = Object.freeze({
  'cypress-testing': 'firebase',
  'cypress-testing-api': 'firebase',
  'cypress-sessions': 'session',
});

const FIREBASE_PROJECT_ID = 'cypress-testing';
const DEMO_PROJECT_RE = /^demo-[a-z0-9-]+$/;
const LOCAL_DATABASE_RE = /^http:\/\/(?:127\.0\.0\.1|localhost):[0-9]{1,5}\//;

function assertRunTarget(project, authMode, { firebaseProjectId }, databaseUrl) {
  const expected = RUN_PROJECTS[project];
  if (authMode !== expected) {
    throw new Error(`projects/${project}.json is in ${authMode} mode, its Cypress run expects ${expected} mode`);
  }
  if (authMode === 'firebase' && firebaseProjectId !== FIREBASE_PROJECT_ID) {
    throw new Error(`projects/${project}.json: a Firebase-mode Cypress run tests only the `
      + `${FIREBASE_PROJECT_ID} Firebase project, not ${JSON.stringify(firebaseProjectId)}`);
  }
  if (authMode === 'session' && !DEMO_PROJECT_RE.test(String(firebaseProjectId))) {
    throw new Error(`projects/${project}.json: a session-mode Cypress run tests only an `
      + `emulator-only demo-* project, not ${JSON.stringify(firebaseProjectId)}`);
  }
  if (authMode === 'session' && !LOCAL_DATABASE_RE.test(databaseUrl)) {
    throw new Error(`projects/${project}.json: a session-mode Cypress run needs the database `
      + `emulator on 127.0.0.1 or localhost, not ${JSON.stringify(databaseUrl)}`);
  }
}

function cypressRunConfigOf(project) {
  if (!Object.prototype.hasOwnProperty.call(RUN_PROJECTS, project)) {
    throw new Error(`Cypress runs only against ${Object.keys(RUN_PROJECTS).join(', ')}, `
      + `not the project ${JSON.stringify(project)} (npm_config_project, --project=)`);
  }
  const { environments, ...conf } = projects.load(project);
  const environment = (environments || {})[ENV];
  if (!environment) {
    throw new Error(`projects/${project}.json has no environments.${ENV}`);
  }
  const merged = { ...conf, ...environment };
  const databaseUrl = merged.firebaseDatabaseUrl;
  if (typeof databaseUrl !== 'string' || databaseUrl === '') {
    throw new Error(`projects/${project}.json has no environments.${ENV}.firebaseDatabaseUrl`);
  }
  const authMode = buildFirebaseAuth(project, ENV, merged) ? 'firebase' : 'session';
  assertRunTarget(project, authMode, merged, databaseUrl);
  return {
    authMode,
    functionsOrigin: buildFunctionsOrigin(project, ENV, merged),
    databaseUrl,
  };
}

module.exports = { cypressRunConfigOf };
