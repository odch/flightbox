// The mode of this Cypress run and where its functions are, as
// cypress.config.js exposes them for the run's project
// (tasks/cypressRunConfig.js):
//
//   authMode          'firebase': Firebase Authentication, the deployed
//                     cypress-testing project (cy:test, cy:test:api);
//                     'session': the instance's own sessions
//                     (firebaseAuth: false) on the emulators
//                     (cy:test:sessions)
//   functionsOrigin   the origin of the Cloud Functions, as the app's
//                     build has it (__FUNCTIONS_ORIGIN__)
//
// A value that is missing or unknown fails the command or spec that needs
// it: a run never guesses its mode or its functions.
import { emailKey } from '../../functions/settings/domain/emailKey';

export const AUTH_MODES = Object.freeze(['firebase', 'session']);

// The test addresses of createTestEmailToken (functions/auth). In session
// mode cy.login() and cy.loginEmail() sign in as the pilot and
// cy.loginAdmin() as the admin, who is admin by the seed of the emulator
// (tasks/cypressSessions/seed.js). In Firebase mode cy.loginEmail() is the
// pilot and the static logins foo and admin are the others.
export const PILOT_EMAIL = 'cypress-pilot@example.com';
export const ADMIN_EMAIL = 'cypress-admin@example.com';

export function authMode() {
  const mode = Cypress.expose('authMode');
  if (!AUTH_MODES.includes(mode)) {
    throw new Error(`authMode of the run is not set or unknown (cypress.config.js): ${JSON.stringify(mode)}`);
  }
  return mode;
}

export const isSessionMode = () => authMode() === 'session';

export function functionsOrigin() {
  const origin = Cypress.expose('functionsOrigin');
  if (typeof origin !== 'string' || !/^https?:\/\/[^/]/.test(origin) || origin.endsWith('/')) {
    throw new Error(`functionsOrigin of the run is not set or malformed (cypress.config.js): ${JSON.stringify(origin)}`);
  }
  return origin;
}

// The URL of a function or a path of one, e.g. functionsUrl('auth') or
// functionsUrl('api/app/movements/departures'), as the app builds it
// (src/util/functionsUrl.ts)
export function functionsUrl(path) {
  const relative = String(path).replace(/^\/+/, '');
  if (relative === '') {
    throw new Error('functionsUrl needs the path of a function');
  }
  return `${functionsOrigin()}/${relative}`;
}

// What the start page shows for the user of cy.login(): the static login
// foo, or the pilot's address in session mode
export const pilotLoginName = () => (isSessionMode() ? PILOT_EMAIL : 'foo');

// The uid of the user of cy.loginAdmin(): the static login admin, or the
// emailKey of the admin address in session mode
// (functions/api/sessionIdentity.js)
export const adminUid = () => (isSessionMode() ? emailKey(ADMIN_EMAIL) : 'admin');

// The specs of one mode only. The other mode shows them as pending with
// the reason in their title, never silently: a reason is required.
const titleInOtherMode = (mode, reason, title) => `${title} [${mode} mode only: ${reason}]`;

const checkGuard = (mode, reason) => {
  if (!AUTH_MODES.includes(mode)) {
    throw new Error(`Unknown auth mode ${JSON.stringify(mode)}`);
  }
  if (typeof reason !== 'string' || reason.trim() === '') {
    throw new Error('A spec of one mode needs the reason why it cannot run in the other');
  }
};

export function itInMode(mode, reason, title, fn) {
  checkGuard(mode, reason);
  return authMode() === mode ? it(title, fn) : it.skip(titleInOtherMode(mode, reason, title), fn);
}

export function describeInMode(mode, reason, title, fn) {
  checkGuard(mode, reason);
  return authMode() === mode ? describe(title, fn) : describe.skip(titleInOtherMode(mode, reason, title), fn);
}

// The guest access token a guest spec signs in with, or a skip of the
// test when there is none. The Firebase run takes it from the deployed
// cypress-testing project, which may have none; the session run seeds it
// (tasks/cypressSessions/seed.js), so there a missing token is a broken
// seed or settings read and fails the test instead of skipping it.
export function guestTokenOrSkip(test, guestToken) {
  if (guestToken) {
    return guestToken;
  }
  if (isSessionMode()) {
    throw new Error('The seeded guest access token is missing (tasks/cypressSessions/seed.js)');
  }
  test.skip();
  return undefined;
}
