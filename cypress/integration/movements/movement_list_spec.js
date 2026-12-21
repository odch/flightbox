// The movement list through the app API (GET /api/app/movements/list) with
// polling of its change marker (GET /api/app/movements/version) instead of
// live database listeners. Runs in both Cypress runs: movements are created
// through the API (POST app/movements/departures), as the app saves them on
// every project.
//
// cypress-testing has shared access (loginForm usernamePassword) and masks
// contact data (maskContactInformation): an e-mail login lists its own
// movements only, the static logins without e-mail (foo) list all with the
// contact data of others masked. See CYPRESS_TESTING_SETUP.md. The session
// run (cypress-sessions, loginForm email) has e-mail logins only: there
// the pilot lists its own rows, the admin all.

import { guestTokenOrSkip, itInMode, PILOT_EMAIL } from '../../support/runConfig';

const LIST_REQUEST = '**/api/app/movements/list*';

// The app polls every 15 s: two ticks after the marker moved.
const POLL_TIMEOUT_MS = 40000;
// The change marker is bumped by a trigger; its first run after a deploy is
// a cold start.
const VERSION_WAIT_MS = 90000;
const VERSION_STEP_MS = 2000;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const apiRefusal = (win, method, path) =>
  win.firebase.apiRequest(method, path).then(
    () => ({ status: 200, reason: null }),
    e => ({ status: e.status, reason: e.reason }));

const readVersion = () =>
  cy.window().then(win => win.firebase.apiRequest('GET', 'app/movements/version').then(answer => answer.version));

// Waits until the change marker is above `version` (checked every 2 s, at
// most 90 s), and yields the new version.
const waitForVersionAbove = version =>
  cy.window().then({ timeout: VERSION_WAIT_MS + 10000 }, win => {
    const deadline = Date.now() + VERSION_WAIT_MS;
    let last = version;
    const attempt = () => win.firebase.apiRequest('GET', 'app/movements/version').then(answer => {
      last = answer.version;
      if (last > version) {
        return last;
      }
      if (Date.now() >= deadline) {
        throw new Error(`The movement version stayed at ${last}, expected above ${version}`);
      }
      return sleep(VERSION_STEP_MS).then(attempt);
    });
    return attempt();
  });

const movementBody = (type, offsetMinutes = 0) => {
  const time = new Date(Date.now() + offsetMinutes * 60000);
  const common = {
    immatriculation: 'HBKOF',
    dateTime: time.toISOString(),
    negativeTimestamp: -time.getTime(),
    flightType: 'private',
    runway: '36',
    aircraftType: 'DR40',
    mtow: 1000,
    aircraftCategory: 'Flugzeug',
    email: 'test@example.com',
    phone: '0790000000',
    firstname: 'Test',
    lastname: 'Pilot',
    location: 'LSZR',
    privacyPolicyAcceptedAt: new Date().toISOString(),
  };
  return type === 'departure'
    ? { ...common, departureRoute: 'west', duration: '01:00' }
    : { ...common, arrivalRoute: 'west', landingCount: 1 };
};

describe('movements', () => {
  describe('movement list through the API', () => {
    let created = [];
    let guestToken = null;

    // Creates a movement through the API as the signed-in user and yields
    // its key (createdBy comes from the user's token).
    const createMovement = (type, offsetMinutes) =>
      cy.window()
        .then(win => win.firebase.apiRequest('POST', `app/movements/${type}s`, movementBody(type, offsetMinutes)))
        .then(answer => {
          expect(answer.key).to.match(/^[-0-9A-Za-z_]{1,128}$/);
          created.push({ type, key: answer.key });
          return answer.key;
        });

    const listAs = path => cy.window().then(win => win.firebase.apiRequest('GET', path));

    const visitMovements = () => {
      cy.intercept('GET', LIST_REQUEST).as('list');
      cy.viewport(1400, 900);
      cy.visit('#/movements');
      cy.wait('@list');
      // Set on the page now; still there later proves that no reload
      // brought the row.
      cy.window().then(win => {
        win.movementListNotReloaded = true;
      });
    };

    const expectNotReloaded = () =>
      cy.window().its('movementListNotReloaded').should('equal', true);

    before(() => {
      cy.visit('#/');
      cy.loginAdmin();
      // No leftovers in the newest page of earlier runs.
      cy.resetMovementsTestData();
      // Read only, never written or rotated: the token is the shared
      // project's, and a rotation revokes the guest sessions there.
      cy.window().then(win =>
        win.firebase.loadSetting('guest-access-token').then(token => {
          guestToken = token || null;
        })
      );
      cy.logout();
    });

    beforeEach(() => {
      created = [];
      cy.visit('#/');
      cy.loginAdmin();
    });

    afterEach(() => {
      cy.logout();
      cy.loginAdmin();
      cy.window().then(win => Promise.all(created.map(({ type, key }) =>
        win.firebase.apiRequest('DELETE', `app/movements/${type}s/${key}`).catch(() => undefined))));
      cy.logout();
    });

    it('shows a movement recorded elsewhere after the next poll', () => {
      visitMovements();

      readVersion().then(v0 => {
        createMovement('departure', 0).then(key => {
          waitForVersionAbove(v0);
          cy.get(`[data-id="${key}"]`, { timeout: POLL_TIMEOUT_MS }).should('exist');
        });
      });
      expectNotReloaded();
    });

    it('removes a movement deleted elsewhere after the next poll', () => {
      createMovement('departure', 0).then(key => {
        visitMovements();
        cy.get(`[data-id="${key}"]`).should('exist');

        readVersion().then(v1 => {
          cy.window().then(win => win.firebase.apiRequest('DELETE', `app/movements/departures/${key}`));
          waitForVersionAbove(v1);
          cy.get(`[data-id="${key}"]`, { timeout: POLL_TIMEOUT_MS }).should('not.exist');
        });
      });
      expectNotReloaded();
    });

    it('shows the associated movement', () => {
      // Homebase: the departure (T+60) is linked to the later arrival
      // (T+120); the departure's trigger runs first.
      createMovement('departure', 60).then(departureKey => {
        cy.waitForAssociation('departure', departureKey, 'any');
        createMovement('arrival', 120).then(arrivalKey => {
          cy.waitForAssociation('departure', departureKey).then(association => {
            expect(association).to.deep.equal({ type: 'arrival', key: arrivalKey });
          });
          cy.waitForAssociation('arrival', arrivalKey).then(association => {
            expect(association).to.deep.equal({ type: 'departure', key: departureKey });
          });

          visitMovements();
          cy.get(`[data-id="${departureKey}"]`).should('exist').and('not.contain', 'Ankunft erfassen');
          cy.get(`[data-id="${departureKey}"]`).find('.immatriculation').click();
          // The label shows in every state (loading, none, forbidden): only
          // the found text and the partner's own details prove that the
          // association came with the list and the partner was loaded.
          cy.get(`[data-id="${departureKey}"]`).within(() => {
            cy.contains('Zugeordnete Ankunft').should('be.visible');
            cy.contains('Die folgende Ankunft wurde diesem Abflug automatisch zugeordnet:').should('be.visible');
            // Labels of an arrival's details: the partner's, not the
            // departure's own.
            cy.contains('Landezeit (Lokalzeit)').should('be.visible');
            cy.contains('Anzahl Landungen').should('be.visible');
          });

          // And from the arrival's side.
          cy.get(`[data-id="${arrivalKey}"]`).should('exist').and('not.contain', 'Abflug erfassen');
          cy.get(`[data-id="${arrivalKey}"]`).find('.immatriculation').click();
          cy.get(`[data-id="${arrivalKey}"]`).within(() => {
            cy.contains('Zugeordneter Abflug').should('be.visible');
            cy.contains('Der folgende Abflug wurde dieser Ankunft automatisch zugeordnet:').should('be.visible');
            cy.contains('Startzeit (Lokalzeit)').should('be.visible');
          });
        });
      });
    });

    it('refuses a direct read or write of the associations and the change marker', () => {
      // Requests to the database's REST API with the admin's ID token
      ['/movementAssociations', '/movementAssociations/departures', '/movementChanges',
        '/movementChanges/version'].forEach(path => {
        cy.expectDatabaseRefusal('GET', path);
      });
      // A client that could write the marker would make every open list
      // read its window again; one that could write an association would
      // link movements of others. PATCH merges like the SDK's update().
      [
        ['/movementChanges', { version: 1 }],
        ['/movementAssociations/departures', { 'cypress-locked-check': { type: 'none' } }],
      ].forEach(([path, value]) => {
        cy.expectDatabaseRefusal('PATCH', path, value);
      });
    });

    it('lists only own rows for e-mail logins', () => {
      // A row of another login (the admin, signed in by beforeEach): the
      // e-mail login must not get it.
      createMovement('departure', -30).then(foreignKey => {
        cy.logout();
        cy.loginEmail();

        createMovement('departure', 0).then(key => {
          listAs('app/movements/list?limit=100').then(answer => {
            const row = answer.movements.find(movement => movement.key === key);
            expect(row, 'own row').to.exist;
            expect(row.type).to.equal('departure');
            expect(row.createdBy).to.equal(PILOT_EMAIL);
            expect(row.email).to.equal('test@example.com');
            expect(row.phone).to.equal('0790000000');
            expect(row.privacyPolicyAcceptedAt).to.be.a('string');
            expect(answer.movements.map(movement => movement.key), 'keys of the e-mail login')
              .not.to.include(foreignKey);
            answer.movements.forEach(movement => {
              expect(movement.createdBy).to.equal(PILOT_EMAIL);
            });
          });

          // The other row is stored and listed: its absence above is the
          // scope of the e-mail login.
          cy.logout();
          cy.loginAdmin();
          listAs('app/movements/list?limit=100').then(answer => {
            expect(answer.movements.map(movement => movement.key), 'keys of the admin').to.include(foreignKey);
          });
        });
      });
    });

    itInMode('firebase', 'session mode has no login without an e-mail address (static logins are refused)',
      'lists all rows to a static login and masks the contact data of others', () => {
        createMovement('departure', -30).then(foreignKey => {
          cy.logout();
          cy.loginEmail();

          createMovement('departure', 0).then(key => {
            cy.logout();
            cy.login();

            listAs('app/movements/list?limit=100').then(answer => {
              const keys = answer.movements.map(movement => movement.key);
              expect(keys, 'keys of the static login').to.include(foreignKey);
              const row = answer.movements.find(movement => movement.key === key);
              expect(row, 'row of another login').to.exist;
              expect(row.email).to.equal('t**t@e*****e.com');
              expect(row.phone).to.equal('********00');
              // Both were stored: their absence is the server's list view.
              expect(row).not.to.have.property('createdBy');
              expect(row).not.to.have.property('privacyPolicyAcceptedAt');
            });
          });
        });
      });

    it('refuses the guest', function () {
      guestTokenOrSkip(this, guestToken);

      cy.logout();
      cy.loginGuest(guestToken);

      ['app/movements/list?limit=20', 'app/movements/version', 'app/movements/frequent-aerodromes'].forEach(path => {
        cy.window()
          .then(win => apiRefusal(win, 'GET', path))
          .should('deep.equal', { status: 403, reason: 'shared-session' });
      });
    });
  });
});
