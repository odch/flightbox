// Deleting a movement goes through the app API (DELETE
// /api/app/movements/<type>/<key>) in every build. cypress-testing has
// shared access (loginForm usernamePassword, see CYPRESS_TESTING_SETUP.md):
// every signed-in user may delete any unlocked movement there, so the
// refusal of a foreign user (404) is covered by the unit tests on lsze
// (functions/movements/http/movementRoutes.spec.js) and the rules parity
// test; here: the API path, 404 for what is gone or of another type, the
// refusal of a guest (403 shared-session) and the lock (409, shown in the
// dialog).
const AUTH_URL = 'https://europe-west1-cypress-testing.cloudfunctions.net/auth';
const API_URL = 'https://europe-west1-cypress-testing.cloudfunctions.net/api';
const DELETE_DEPARTURE = '**/api/app/movements/departures/*';
const apiStatus = (win, method, path) =>
  win.firebase.apiRequest(method, path).then(() => 200, e => e.status);
const apiRefusal = (win, method, path) =>
  win.firebase.apiRequest(method, path).then(
    () => ({ status: 200, reason: null }),
    e => ({ status: e.status, reason: e.reason }));
// Each test starts on a blank page (Cypress test isolation)
const signInAsAdmin = () => {
  cy.visit('#/');
  cy.loginAdmin();
};

describe('movements', () => {
  describe('delete_movement through the API', () => {
    let departureKey;
    let guestToken = null;

    const now = new Date();
    const dateTime = now.toISOString();

    const departure = {
      immatriculation: 'HBKOF',
      dateTime,
      negativeTimestamp: -now.getTime(),
      departureRoute: 'west',
      flightType: 'private',
      runway: '36',
      aircraftType: 'DR40',
      mtow: 1000,
      aircraftCategory: 'Flugzeug',
      duration: '01:00',
      email: 'test@example.com',
      firstname: 'Test',
      lastname: 'Pilot',
      location: 'LSZR'
    };

    const departurePath = () => `app/movements/departures/${departureKey}`;

    const openDeleteDialog = () => {
      cy.viewport(1400, 900);
      cy.visit('#/movements');

      cy.get(`[data-id="${departureKey}"]`).should('exist');
      cy.get(`[data-id="${departureKey}"]`).find('.immatriculation').click();
      cy.get('[data-cy=action-delete]').first().click();
      cy.get('[data-cy=delete-confirm]').should('be.visible');
    };

    before(() => {
      signInAsAdmin();
      // Seeded directly in the database (an admin may still write
      // /departures and /arrivals there)
      cy.window().then(win =>
        win.firebase.getRef('/departures').push(departure).then(ref => {
          departureKey = ref.key;
        })
      );
      // Read only, never written or rotated: the token is the shared
      // project's, and a rotation revokes the guest sessions there.
      cy.window().then(win =>
        win.firebase.loadSetting('guest-access-token').then(token => {
          guestToken = token || null;
        })
      );
    });

    // Also clears the lock: the lock test sets it on the shared project,
    // and when one of its assertions fails before it clears it, the next
    // test would fail for that reason (no delete action, 409) instead of
    // its own.
    beforeEach(() => {
      signInAsAdmin();
      cy.window().then(win => win.firebase.saveSetting('lock-date', null));
    });

    after(() => {
      signInAsAdmin();
      cy.window().then(win => win.firebase.saveSetting('lock-date', null));
      if (departureKey) {
        // 204 when a test failed before the delete, 404 when it is gone
        cy.window()
          .then(win => apiStatus(win, 'DELETE', departurePath()))
          .should('be.oneOf', [200, 404]);
      }
      cy.logout();
    });

    it('refuses a key of the other type with 404', () => {
      cy.window()
        .then(win => apiStatus(win, 'DELETE', `app/movements/arrivals/${departureKey}`))
        .should('equal', 404);

      cy.window()
        .then(win => apiStatus(win, 'GET', departurePath()))
        .should('equal', 200);
    });

    it('refuses a guest with 403 shared-session', function () {
      if (!guestToken) {
        this.skip();
      }

      cy.logout();
      cy.request('POST', AUTH_URL, { mode: 'guest_token', token: guestToken }).then(response => {
        cy.window().then(win => win.firebase.authenticate(response.body.token, true));
      });

      cy.window()
        .then(win => apiRefusal(win, 'DELETE', departurePath()))
        .should('deep.equal', { status: 403, reason: 'shared-session' });

      cy.logout();
      cy.loginAdmin();

      cy.window()
        .then(win => apiStatus(win, 'GET', departurePath()))
        .should('equal', 200);
    });

    it('answers 401 without a token and keeps the movement', () => {
      ['GET', 'DELETE'].forEach(method => {
        cy.request({ method, url: `${API_URL}/${departurePath()}`, failOnStatusCode: false }).then(response => {
          expect(response.status).to.equal(401);
          expect(response.body.error.code).to.equal('unauthenticated');
        });
      });

      cy.window()
        .then(win => apiStatus(win, 'GET', departurePath()))
        .should('equal', 200);
    });

    it('shows the lock and keeps the movement when it is locked', () => {
      cy.intercept('DELETE', DELETE_DEPARTURE).as('delete');

      openDeleteDialog();

      cy.window().then(win => win.firebase.saveSetting('lock-date', Date.now()));

      cy.get('[data-cy=delete-confirm]').click();

      cy.wait('@delete').its('response.statusCode').should('equal', 409);

      // The lock's own message, not the general failure (both use the
      // same element); cypress-testing runs in German
      cy.get('[data-cy=delete-error]')
        .should('be.visible')
        .and('contain', 'gesperrt')
        // last: have.attr yields the attribute's value as the subject
        .and('have.attr', 'data-failure', 'locked');
      // The dialog stays open on a refusal, with both buttons
      cy.get('[data-cy=delete-confirm]').should('be.visible');
      cy.get(`[data-id="${departureKey}"]`).should('exist');

      // Cleared at once as well (the next beforeEach clears it in any case)
      cy.window().then(win => win.firebase.saveSetting('lock-date', null));

      cy.get('[data-cy=delete-cancel]').click();
      cy.get('[data-cy=delete-confirm]').should('not.exist');
      cy.get(`[data-id="${departureKey}"]`).should('exist');
    });

    it('deletes through the API from the list', () => {
      // Slowed down, so the running delete can be seen: the confirm button
      // takes no second click meanwhile (one DELETE only)
      cy.intercept('DELETE', DELETE_DEPARTURE, req => {
        req.on('response', res => {
          res.setDelay(1500);
        });
      }).as('delete');

      openDeleteDialog();

      cy.get('[data-cy=delete-confirm]').click();
      cy.get('[data-cy=delete-confirm]').should('be.disabled');

      cy.wait('@delete').then(({ request, response }) => {
        expect(request.url).to.match(new RegExp(`/departures/${departureKey}$`));
        expect(request.headers.authorization).to.match(/^Bearer /);
        expect(response.statusCode).to.equal(204);
      });

      cy.get(`[data-id="${departureKey}"]`).should('not.exist');
      cy.get('[data-cy=delete-error]').should('not.exist');
      // The dialog closes on success
      cy.get('[data-cy=delete-confirm]').should('not.exist');
      cy.get('@delete.all').should('have.length', 1);

      cy.window()
        .then(win => apiStatus(win, 'GET', departurePath()))
        .should('equal', 404);

      // Deleting again finds nothing
      cy.window()
        .then(win => apiStatus(win, 'DELETE', departurePath()))
        .should('equal', 404);
    });
  });
});
