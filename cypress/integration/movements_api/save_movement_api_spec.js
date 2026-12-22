// Saving movements through the app API: what the UI does with the API's
// answers. Runs in all Cypress runs.

import { isSessionMode, PILOT_EMAIL } from '../../support/runConfig';

const CREATE_DEPARTURE = '**/api/app/movements/departures';
const UPDATE_DEPARTURE = '**/api/app/movements/departures/*';

// The keys of the stored departures, through the list API (all times; the
// static login foo lists every movement here, the test pilot of the
// session run its own, which after the reset are all)
const storedDepartureKeys = () =>
  cy.listStoredMovements('departure').then(departures => departures.map(departure => departure.key));

// Whether the static login's list holds the departure in the span of
// exactly `ms` (from=to=ms). Its list asks the database for the movements
// by negativeTimestamp between -to and -from, so the row is there only if
// the stored negativeTimestamp is -ms.
const listedAt = (key, ms) =>
  cy.window().then({timeout: 20000}, win =>
    win.firebase.apiRequest('GET', `app/movements/list?from=${ms}&to=${ms}`)
      .then(answer => (answer.movements || []).some(movement => movement.type === 'departure' && movement.key === key)));

// After "next" on the departure/arrival page the wizard checks the location
// asynchronously; confirm the dialog if it shows up.
const confirmLocationIfAsked = () => {
  cy.get('[data-cy=location-confirmation-dialog-confirm], [data-cy=remarks]', {timeout: 8000})
    .then($els => {
      if ($els.filter('[data-cy=location-confirmation-dialog-confirm]').length > 0) {
        cy.get('[data-cy=location-confirmation-dialog-confirm]').click();
      }
    });
};

// An edit asks for the commit requirements only where the aerodrome has
// any; confirm the dialog if it shows up.
const confirmCommitIfAsked = () => {
  cy.get('[data-cy=commit-requirement-dialog-confirm], [data-cy=finish-button], [data-cy=commit-failure-message]')
    .then($els => {
      if ($els.filter('[data-cy=commit-requirement-dialog-confirm]').length > 0) {
        cy.get('[data-cy=commit-requirement-dialog-confirm]').click();
      }
    });
};

// Fills the new-departure wizard up to the commit dialog (not confirmed).
const fillNewDeparture = remarks => {
  cy.visit('#/departure/new');

  cy.get('[data-cy=immatriculation]').type('HBKOF');
  cy.get('[data-cy=aircraftType]').type('DR40');
  cy.get('[data-cy=mtow]').type('1000');
  cy.get('[data-cy=aircraftCategory]').click();
  cy.get('[data-cy=aircraftCategory-option-Flugzeug]').click();
  cy.get('[data-cy=next-button]').click();

  cy.get('[data-cy=lastname]').type('Muster');
  cy.get('[data-cy=firstname]').type('Max');
  cy.get('[data-cy=email]').clear().type('max@example.com');
  cy.get('[data-cy=phone]').type('0791234567');
  cy.get('[data-cy=next-button]').click();

  cy.get('[data-cy=next-button]').click();

  cy.get('[data-cy=location]').type('LSZR');
  cy.get('[data-cy=duration-hours-increment]').click();
  cy.get('[data-cy=next-button]').click();
  confirmLocationIfAsked();

  cy.get('[data-cy=flightType-private]').click();
  cy.get('[data-cy=runway-36]').click();
  cy.get('[data-cy=departureRoute-west]').click();
  cy.get('[data-cy=remarks]').type(remarks);
  cy.get('[data-cy=next-button]').click();
};

describe('movements_api', () => {
  describe('save_movement_api', () => {
    beforeEach(() => {
      cy.visit('#/');
      cy.loginAdmin();
      cy.resetMovementsTestData();
      cy.logout();
      cy.login();
    });

    afterEach(() => {
      cy.logout();
    });

    it('creates and edits a departure through the API, not the database', () => {
      cy.intercept('POST', CREATE_DEPARTURE).as('create');
      cy.intercept('PATCH', UPDATE_DEPARTURE).as('update');

      fillNewDeparture('Created via API');
      cy.get('[data-cy=commit-requirement-dialog-confirm]').click();

      cy.wait('@create').then(({request, response}) => {
        expect(request.headers.authorization).to.match(/^Bearer \S+$/);
        expect(response.statusCode).to.equal(201);
        expect(response.body.key).to.be.a('string');
        cy.wrap(response.body.key).as('key');
      });
      cy.get('[data-cy=finish-button]').should('be.visible');

      cy.get('@key').then(key => {
        storedDepartureKeys().should('deep.equal', [key]);
        cy.readMovement('departure', key).then(stored => {
          expect(stored, 'the stored departure').to.be.an('object');
          expect(stored.remarks).to.equal('Created via API');
          // Set by the server, derived from dateTime: the database finds the
          // departure by negativeTimestamp at exactly its dateTime
          listedAt(key, Date.parse(stored.dateTime)).should('equal', true);
          // The static Cypress login has no e-mail, so the movement is
          // ownerless; in session mode cy.login() is the test pilot's
          // address, which owns it. The API never delivers the order key
          // (internal to the database's queries); that it exists exactly
          // when createdBy does is covered by
          // functions/movements/domain/prepareWrite.spec.js.
          if (isSessionMode()) {
            expect(stored.createdBy).to.equal(PILOT_EMAIL);
          } else {
            expect(stored).not.to.have.property('createdBy');
          }
        });
      });

      // Edit it from the movement list as admin, like edit_movement_spec
      cy.logout();
      cy.loginAdmin();
      cy.viewport(1400, 900);
      cy.visit('#/movements');
      cy.get('@key').then(key => {
        cy.get(`[data-id="${key}"]`).find('.immatriculation').click();
        cy.get('[data-cy=action-edit]').first().click();
        cy.hash().should('include', `/departure/${key}`);
      });
      cy.get('[data-cy=next-button]').click();
      cy.get('[data-cy=next-button]').click();
      cy.get('[data-cy=next-button]').click();
      cy.get('[data-cy=next-button]').click();
      confirmLocationIfAsked();
      cy.get('[data-cy=remarks]').clear().type('Edited via API');
      cy.get('[data-cy=next-button]').click();
      cy.get('[data-cy=commit-requirement-dialog-confirm], [data-cy=finish-button]')
        .then($els => {
          if ($els.filter('[data-cy=commit-requirement-dialog-confirm]').length > 0) {
            cy.get('[data-cy=commit-requirement-dialog-confirm]').click();
          }
        });

      cy.wait('@update').its('response.statusCode').should('equal', 200);
      cy.get('[data-cy=finish-button]').should('be.visible');

      cy.get('@key').then(key => cy.readMovement('departure', key)).then(stored => {
        expect(stored, 'the stored departure').to.be.an('object');
        expect(stored.remarks).to.equal('Edited via API');
      });
    });

    it('shows the validation error of the API and stores nothing', () => {
      // The forms only offer valid values, so the request is altered on its
      // way to the real API, which rejects the unknown runway.
      cy.intercept('POST', CREATE_DEPARTURE, req => {
        req.body = {...req.body, runway: '99'};
      }).as('create');

      fillNewDeparture('Rejected by the API');
      cy.get('[data-cy=commit-requirement-dialog-confirm]').click();

      cy.wait('@create').then(({response}) => {
        expect(response.statusCode).to.equal(400);
        expect(response.body.error.code).to.equal('invalid-argument');
        expect(response.body.error.details.validationErrors)
          .to.deep.include({field: 'runway', reason: 'not-allowed'});
      });
      cy.contains('Validation failed: runway').should('be.visible');
      cy.get('[data-cy=finish-button]').should('not.exist');

      storedDepartureKeys().should('deep.equal', []);
    });

    it('saves a new departure only once on a double click', () => {
      // Slow the answer down so the second click lands while the first
      // save is still running.
      cy.intercept('POST', CREATE_DEPARTURE, req => {
        req.on('response', res => {
          res.setDelay(1500);
        });
      }).as('create');

      fillNewDeparture('Double click');
      cy.get('[data-cy=commit-requirement-dialog-confirm]').dblclick();

      // The saving notice covers the page while the answer is delayed
      cy.get('[data-cy=wizard-saving]').should('be.visible');
      cy.wait('@create');
      cy.get('[data-cy=finish-button]').should('be.visible');
      cy.get('[data-cy=wizard-saving]').should('not.exist');
      // Leave time for a second request to show up, then count
      cy.wait(2000);
      cy.get('@create.all').should('have.length', 1);

      storedDepartureKeys().should('have.length', 1);
    });

    it('keeps the entries when the connection drops while saving, and saves them on the next try', () => {
      // Every request fails as a network error and never reaches the
      // function until the failure is shown; later ones go through. Not
      // only the first one: the browser resends a request on its own when
      // the connection it reused drops before an answer, and that resend
      // must fail as well.
      let dropping = true;
      cy.intercept('POST', CREATE_DEPARTURE, req => {
        if (dropping) {
          req.destroy();
        }
      }).as('create');

      fillNewDeparture('Network error');
      cy.get('[data-cy=commit-requirement-dialog-confirm]').click();

      cy.get('[data-cy=commit-failure-message]')
        .should('contain', 'Es ist nicht bekannt, ob die Bewegung gespeichert wurde');
      cy.get('[data-cy=finish-button]').should('not.exist');
      cy.then(() => {
        dropping = false;
      });

      cy.get('[data-cy=commit-failure-close]').click();
      cy.get('[data-cy=commit-failure-message]').should('not.exist');
      cy.get('[data-cy=remarks]').should('have.value', 'Network error');

      cy.get('[data-cy=next-button]').click();
      cy.get('[data-cy=commit-requirement-dialog-confirm]').click();

      cy.get('[data-cy=finish-button]').should('be.visible');
      cy.get('@create.all').then(requests => {
        const saved = requests.filter(({response}) => response && response.statusCode === 201);
        expect(requests.length).to.be.at.least(2);
        expect(saved).to.have.length(1);
        expect(saved[0].response.body.key).to.be.a('string');
      });
    });

    it('tells that an edit may be saved again when the server fails, and saves it then', () => {
      cy.intercept('POST', CREATE_DEPARTURE).as('create');

      fillNewDeparture('Before the edit');
      cy.get('[data-cy=commit-requirement-dialog-confirm]').click();

      cy.wait('@create').then(({response}) => {
        expect(response.statusCode).to.equal(201);
        expect(response.body.key).to.be.a('string');
        cy.wrap(response.body.key).as('key');
      });
      cy.get('[data-cy=finish-button]').should('be.visible').click();

      let patches = 0;
      cy.intercept('PATCH', UPDATE_DEPARTURE, req => {
        patches += 1;
        if (patches === 1) {
          req.reply({statusCode: 500, body: {error: {code: 'internal', message: 'Internal error'}}});
        }
      }).as('update');

      cy.get('@key').then(key => {
        cy.visit(`#/departure/${key}`);
      });
      cy.get('[data-cy=next-button]').click();
      cy.get('[data-cy=next-button]').click();
      cy.get('[data-cy=next-button]').click();
      cy.get('[data-cy=next-button]').click();
      confirmLocationIfAsked();
      cy.get('[data-cy=remarks]').clear().type('Edited after a failure');
      cy.get('[data-cy=next-button]').click();
      confirmCommitIfAsked();

      cy.wait('@update').its('response.statusCode').should('equal', 500);
      cy.get('[data-cy=commit-failure-message]')
        .should('contain', 'Die Änderung konnte nicht bestätigt werden');
      cy.contains('Internal error').should('be.visible');
      cy.get('[data-cy=finish-button]').should('not.exist');

      cy.get('[data-cy=commit-failure-close]').click();
      cy.get('[data-cy=remarks]').should('have.value', 'Edited after a failure');
      cy.get('[data-cy=next-button]').click();
      confirmCommitIfAsked();

      cy.wait('@update').its('response.statusCode').should('equal', 200);
      cy.get('[data-cy=finish-button]').should('be.visible');
      cy.get('@update.all').should('have.length', 2);
    });
  });
});
