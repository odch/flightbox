const login = (username, password) => {
  cy.request('POST', 'https://europe-west1-cypress-testing.cloudfunctions.net/auth', {
    mode: 'static',
    username,
    password
  }).then((response) => {
    cy.window().then(win => {
      return win.firebase.authenticate(response.body.token);
    })
  });
};

Cypress.Commands.add('login', () => login('foo', 'bar'));

Cypress.Commands.add('loginAdmin', () => login('admin', '12345'));

Cypress.Commands.add('loginEmail', () => {
  cy.request('POST', 'https://europe-west1-cypress-testing.cloudfunctions.net/createTestEmailToken')
    .then((response) => {
      cy.window().then(win => {
        return win.firebase.authenticate(response.body.token);
      });
    });
});

// Waits for the sign-out: Firebase keeps the session in IndexedDB, which
// the test isolation does not clear, so a sign-out still running when the
// next test visits the app would restore the old session there.
Cypress.Commands.add('logout', () => {
  cy.window().then(win => win.firebase.unauth());
});

// Removes every child under `path` individually. The security rules grant write
// access at `/departures/$id` (not at the `/departures` parent), so the whole
// collection cannot be cleared in a single remove() — each movement must go on
// its own. Must run while authenticated as admin and after lockDate is cleared.
const removeAllChildren = (win, path) =>
  win.firebase.getRef(path).once('value').then(snapshot => {
    const val = snapshot.val();
    if (!val) {
      return undefined;
    }
    return Promise.all(
      Object.keys(val).map(key => win.firebase.getRef(`${path}/${key}`).remove())
    );
  });

// Resets the shared cypress-testing database to a clean movement state so an
// interrupted run cannot wedge later runs. A leftover lock date blocks both
// writing AND deleting movements (see firebase-rules-template.json), which is
// why it is cleared first, through the settings API (the node is locked for
// the app) — otherwise the movement deletes below would be denied. Deleting the movements triggers onDelete, which clears the matching
// /movementAssociations records (that path is .write:false for clients).
Cypress.Commands.add('resetMovementsTestData', () => {
  cy.window().then(win =>
    win.firebase.saveSetting('lock-date', null)
      .then(() => removeAllChildren(win, '/departures'))
      .then(() => removeAllChildren(win, '/arrivals'))
  );
});

// The span the association of a test movement is looked up in: the specs
// that use waitForAssociation write their movements on the current day.
const ASSOCIATION_SPAN_MS = 2 * 24 * 60 * 60 * 1000;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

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
