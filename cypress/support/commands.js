import { functionsUrl, isSessionMode } from './runConfig';

// The sign-ins of the specs, by the mode of the run (support/runConfig.js):
//
// - Firebase mode: the static logins foo and admin (the `auth` function,
//   mode static) and the test pilot (createTestEmailToken), each a custom
//   token for win.firebase.authenticate.
// - Session mode (firebaseAuth: false): the `auth` function refuses static
//   logins, so the pilot and the admin sign in through createTestEmailToken
//   (exported only on the emulator run's functions, answering only with
//   TESTING_ENABLED=true), which answers a personal session
//   ({sessionToken, ...}). An answer without one fails the sign-in.
//
// The app's bridge (window.firebase, src/util/firebase.ts) signs in with
// either; `shared` marks a guest or kiosk session.
const tokenOf = body => {
  const sessionMode = isSessionMode();
  const token = body && (sessionMode ? body.sessionToken : body.token);
  if (typeof token !== 'string' || token === '') {
    throw new Error(`The sign-in answered no ${sessionMode ? 'session' : 'token'}`);
  }
  return token;
};

const authenticate = (response, shared = false) =>
  cy.window().then(win => win.firebase.authenticate(tokenOf(response.body), shared));

const staticLogin = (username, password) =>
  cy.request('POST', functionsUrl('auth'), { mode: 'static', username, password })
    .then(response => authenticate(response));

// The test addresses (support/runConfig.js): the pilot without a body, as
// in Firebase mode, the admin by name (session mode only)
const testEmailLogin = user =>
  cy.request({
    method: 'POST',
    url: functionsUrl('createTestEmailToken'),
    ...(user === undefined ? {} : { body: { user } }),
  }).then(response => authenticate(response));

Cypress.Commands.add('login', () => (isSessionMode() ? testEmailLogin() : staticLogin('foo', 'bar')));

Cypress.Commands.add('loginAdmin', () => (isSessionMode() ? testEmailLogin('admin') : staticLogin('admin', '12345')));

// The test e-mail's sign-in answers a custom token ({token}) in Firebase
// mode and a personal session ({sessionToken, ...}) in session mode.
Cypress.Commands.add('loginEmail', () => testEmailLogin());

// The guest session of an access token (/settings/guestAccessToken, read
// as admin through the settings API), as the app signs in with a guest
// link: a shared session, kept in sessionStorage in session mode.
Cypress.Commands.add('loginGuest', guestToken =>
  cy.request('POST', functionsUrl('auth'), { mode: 'guest_token', token: guestToken })
    .then(response => authenticate(response, true)));

// Waits for the sign-out: Firebase keeps the session in IndexedDB, which
// the test isolation does not clear, so a sign-out still running when the
// next test visits the app would restore the old session there. In
// session mode the bridge ends the session at the server
// (POST /auth/session/sign-out) and forgets it.
Cypress.Commands.add('logout', () => {
  cy.window().then(win => win.firebase.unauth());
});

// The login page of the run: the username and password form of
// cypress-testing, or the central login alone in session mode
// (centralLoginOnly, which firebaseAuth: false requires)
Cypress.Commands.add('expectLoginPage', () => {
  cy.get(isSessionMode() ? '[data-cy=central-login]' : '[data-cy=login-form]').should('be.visible');
});

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// A request to the app API can take several seconds when the api function
// starts cold (token check, /admins read), more than the 4 s a command
// waits for a promise by default.
const API_TIMEOUT = 20000;

const MOVEMENT_TYPES = ['departure', 'arrival'];

// The API path of the movements of a type ('departure' or 'arrival'), or of
// one movement
const movementPath = (type, key) => {
  if (!MOVEMENT_TYPES.includes(type)) {
    throw new Error(`Unknown movement type ${type}`);
  }
  return key === undefined ? `app/movements/${type}s` : `app/movements/${type}s/${encodeURIComponent(key)}`;
};

// Every stored movement the signed-in user may list, of both types, from the
// list API in span mode without an end (from=0: all times, the newest
// included). Rejects when the answer is cut off: callers count rows.
const listAllMovements = win =>
  win.firebase.apiRequest('GET', 'app/movements/list?from=0').then(answer => {
    if (answer.truncated) {
      throw new Error('The movement list was cut off: too many movements stored');
    }
    return answer.movements || [];
  });

// The status of a DELETE of a movement: 204, or the status of its refusal
const deleteStatus = (win, type, key) =>
  win.firebase.apiRequest('DELETE', movementPath(type, key)).then(() => 204, e => e.status);

// Creates a movement through the app API (POST app/movements/<type>s) as the
// signed-in user, as the app saves it; the server derives negativeTimestamp,
// createdBy and the order key. Yields {key}.
Cypress.Commands.add('createMovement', (type, movement) =>
  cy.window().then({ timeout: API_TIMEOUT }, win =>
    win.firebase.apiRequest('POST', movementPath(type), movement).then(answer => {
      expect(answer.key, `key of the new ${type}`).to.match(/^[-0-9A-Za-z_]{1,128}$/);
      return { key: answer.key };
    })));

// Changes a movement through the app API (PATCH, merged like an RTDB
// update(): null removes a field). Yields {key}.
Cypress.Commands.add('updateMovement', (type, key, changes) =>
  cy.window().then({ timeout: API_TIMEOUT }, win =>
    win.firebase.apiRequest('PATCH', movementPath(type, key), changes)));

// The movement as GET app/movements/<type>s/<key> answers it to the
// signed-in user (on this project in full: access is shared), or null for
// 404.
const readMovement = (win, type, key) =>
  win.firebase.apiRequest('GET', movementPath(type, key)).then(
    answer => answer.movement,
    e => {
      if (e.status === 404) {
        return null;
      }
      throw e;
    });

Cypress.Commands.add('readMovement', (type, key) =>
  cy.window().then({ timeout: API_TIMEOUT }, win => readMovement(win, type, key)));

// Polls the movement (GET by its key) every 500 ms until `settled(movement)`
// holds, at most `attempts` times, and yields it. For the triggers, which
// run in the shared project and can take several seconds to start.
Cypress.Commands.add('waitForMovement', (type, key, settled, what, attempts = 60) => {
  const attempt = (win, retries) =>
    readMovement(win, type, key).then(movement => {
      if (movement && settled(movement)) {
        return movement;
      }
      if (retries <= 1) {
        throw new Error(`The ${type} ${key} never ${what}: ${JSON.stringify(movement)}`);
      }
      return sleep(500).then(() => attempt(win, retries - 1));
    });
  // Each attempt is a request as well: 1 s per attempt, plus a cold start
  return cy.window().then({ timeout: attempts * 1000 + API_TIMEOUT }, win => attempt(win, attempts));
});

// Deletes a movement through the app API as the signed-in user (an admin,
// or any login but guest and kiosk: access is shared here) and fails
// unless it was deleted (204).
Cypress.Commands.add('deleteMovement', (type, key) =>
  cy.window().then({ timeout: API_TIMEOUT }, win => deleteStatus(win, type, key))
    .should('equal', 204));

// Cleanup: deletes a movement as deleteMovement does, and accepts that it is
// gone already (404, e.g. the test deleted it). Any other refusal fails.
Cypress.Commands.add('removeMovement', (type, key) =>
  cy.window().then({ timeout: API_TIMEOUT }, win => deleteStatus(win, type, key))
    .should('be.oneOf', [204, 404]));

// The stored movements of a type (rows of the list API, see
// listAllMovements), for the specs that count them.
Cypress.Commands.add('listStoredMovements', type =>
  cy.window().then({ timeout: API_TIMEOUT }, win =>
    listAllMovements(win).then(movements => movements.filter(movement => movement.type === type))));

// Deletes every movement the list API gives the signed-in admin, until none
// is left (each round at most 1000 rows). Movements the API refuses to
// delete (e.g. an anonymized one) fail the reset with their keys: they
// would break the specs that count movements, and need removing by hand
// (CYPRESS_TESTING_SETUP.md).
const MAX_RESET_ROUNDS = 10;
const removeAllMovements = (win, round = 1) =>
  win.firebase.apiRequest('GET', 'app/movements/list?from=0').then(answer => {
    const movements = answer.movements || [];
    if (movements.length === 0) {
      return undefined;
    }
    if (round > MAX_RESET_ROUNDS) {
      throw new Error(`Movements left after ${MAX_RESET_ROUNDS} rounds of the reset`);
    }
    return Promise.all(movements.map(({ type, key }) =>
      deleteStatus(win, type, key).then(status => ({ type, key, status }))))
      .then(results => {
        const refused = results.filter(({ status }) => status !== 204 && status !== 404);
        if (refused.length > 0) {
          throw new Error(`The reset could not delete ${refused
            .map(({ type, key, status }) => `${type} ${key} (${status})`).join(', ')}`);
        }
        return answer.truncated ? removeAllMovements(win, round + 1) : undefined;
      });
  });

// Resets the shared cypress-testing database to a clean movement state so an
// interrupted run cannot wedge later runs, through the app API as the
// signed-in admin. A leftover lock date blocks writing and deleting
// movements (the API refuses both with 409), which is why it is cleared
// first, through the settings API. Deleting the movements triggers onDelete,
// which clears the matching /movementAssociations records. Up to a minute:
// a cold start and one DELETE per leftover movement.
Cypress.Commands.add('resetMovementsTestData', () => {
  cy.window().then({ timeout: 60000 }, win =>
    win.firebase.saveSetting('lock-date', null)
      .then(() => removeAllMovements(win))
  );
});

// The URL of a node in the REST API of the Realtime Database. Each segment
// is encoded, so a key is sent as it is (e.g. a % in it). The query of the
// database URL stays: the database emulator of the session run names its
// namespace there (?ns=<project>-default-rtdb).
const databaseUrl = path => {
  const base = Cypress.expose('databaseUrl');
  if (typeof base !== 'string' || base === '') {
    throw new Error('databaseUrl is not set (cypress.config.js)');
  }
  const queryAt = base.indexOf('?');
  const location = queryAt === -1 ? base : base.slice(0, queryAt);
  const query = queryAt === -1 ? '' : base.slice(queryAt);
  const segments = path.split('/').filter(segment => segment !== '').map(encodeURIComponent);
  return `${location.replace(/\/+$/, '')}/${segments.join('/')}.json${query}`;
};

// What a client that went around the app API could send the database as
// the signed-in user: the ID token (?auth=) in Firebase mode. In session
// mode the user has no credential of the database at all (the session is
// the instance's own, not Firebase's), so the request goes without one;
// the session token is never sent to the database.
const databaseCredential = win => (isSessionMode()
  ? Promise.resolve({})
  : win.firebase.getIdToken().then(token => ({ qs: { auth: token } })));

// A request to the Realtime Database itself (its REST API) as the signed-in
// user, as a client that went around the app API would send it: GET reads,
// PUT/PATCH/POST/DELETE write as set/update/push/remove. Meant only for
// checking that the rules refuse it, not for seeding or reading test data.
// Yields the response (any status). Not logged by cy.request, as its URL
// carries the token in Firebase mode; should the request fail at the
// network level, support/e2e.js takes the token out of the error.
Cypress.Commands.add('databaseRequest', (method, path, body) =>
  cy.window()
    .then({ timeout: API_TIMEOUT }, win => databaseCredential(win))
    .then(credential => cy.request({
      method,
      url: databaseUrl(path),
      ...credential,
      ...(body === undefined ? {} : { body }),
      failOnStatusCode: false,
      log: false,
    }))
    .then(response => {
      Cypress.log({ name: 'database', message: `${method} ${path}: ${response.status}` });
      return response;
    }));

// Asserts that the database refuses the request to the signed-in user: the
// rules' answer is 401 with the error "Permission denied" (a broken token
// would get 401 with another error).
const expectRefused = (response, method, path) => {
  expect(response.status, `${method} ${path}`).to.equal(401);
  expect(response.body && response.body.error, `${method} ${path}`).to.match(/permission denied/i);
};

Cypress.Commands.add('expectDatabaseRefusal', (method, path, body) =>
  cy.databaseRequest(method, path, body).then(response => expectRefused(response, method, path)));

// The span the association of a test movement is looked up in: the specs
// that use waitForAssociation write their movements on the current day.
const ASSOCIATION_SPAN_MS = 2 * 24 * 60 * 60 * 1000;

// The association of one movement as the list API delivers it to the
// signed-in user, or null while it is not set (or the row is not listed).
// /movementAssociations is locked for clients, so it is read through the
// list in span mode (now +/- 2 days): a page of the newest rows could miss
// the test rows behind future-dated leftovers of earlier runs on the shared
// database.
const readAssociation = (win, movementType, movementKey) => {
  const now = Date.now();
  const path = `app/movements/list?from=${now - ASSOCIATION_SPAN_MS}&to=${now + ASSOCIATION_SPAN_MS}`;
  return win.firebase.apiRequest('GET', path).then(answer => {
    const row = (answer.movements || [])
      .find(movement => movement.type === movementType && movement.key === movementKey);
    return row && row.associatedMovement ? row.associatedMovement : null;
  });
};

// Waits until the association of a movement is set: to `expectedType`
// ("none" included), to any partner when it is left out, or to anything the
// movement's trigger has written ("none" included) with 'any'.
Cypress.Commands.add('waitForAssociation', (movementType, movementKey, expectedType) => {
  const attempt = (win, retries) =>
    readAssociation(win, movementType, movementKey).then(val => {
      if (val && val.type !== undefined) {
        const settled = expectedType === 'any'
          || (expectedType ? val.type === expectedType : val.type !== 'none');
        if (settled) return val;
      }
      if (retries <= 0) {
        throw new Error(`No association settled for the ${movementType} ${movementKey}`);
      }
      return sleep(500).then(() => attempt(win, retries - 1));
    });
  // Poll 30 times, 500 ms apart: the triggers run in the shared
  // cypress-testing project, and the first one of a run can take several
  // seconds to start. Each attempt is a list request as well (the first one
  // may meet a cold start), so the whole wait gets 60 s.
  return cy.window().then({ timeout: 60000 }, win => attempt(win, 30));
});
