import moment from 'moment';
import {firebaseToLocal} from '../../../../src/util/movements';

function expectLastOfMonth(date) {
  expect(date).to.equal(moment(date).endOf('month').format('YYYY-MM-DD'));
}

function expectMinutes(time, expectedMinutes) {
  const groups = time.match(/^([0-2][0-9]):([0-5][0-9])$/);
  const actualMinutes = parseInt(groups[2]);
  expect(expectedMinutes).to.include(actualMinutes);
}

describe('movements', () => {
  describe('arrival', () => {
    describe('create_arrival', () => {
      let createdArrivalKey;

      before(() => {
        cy.visit('#/arrival/new');
        cy.login();
      });

      after(() => {
        if (createdArrivalKey) {
          cy.removeMovement('arrival', createdArrivalKey);
        }

        cy.logout();
      });

      it('creates a new arrival', () => {
        cy.get(`[data-cy=immatriculation]`).type('HBKOF');
        cy.get(`[data-cy=aircraftType]`).type('DR40');
        cy.get(`[data-cy=mtow]`).type('1000');
        cy.get(`[data-cy=aircraftCategory]`).click();
        cy.get(`[data-cy=aircraftCategory-option-Flugzeug]`).click();
        cy.get(`[data-cy=next-button]`).click();

        cy.get(`[data-cy=lastname]`).type('Muster');
        cy.get(`[data-cy=firstname]`).type('Max');
        cy.get(`[data-cy=email]`).clear().type('max@example.com');
        cy.get(`[data-cy=phone]`).type('0791234567');
        cy.get(`[data-cy=next-button]`).click();

        cy.get(`[data-cy=passengerCount-increment]`).click();
        cy.get(`[data-cy=next-button]`).click();

        cy.get(`[data-cy=date]`).click();
        cy.get(`.rdp-day:not(.rdp-disabled) .rdp-day_button`).last().click();
        cy.get(`[data-cy=time-minutes-increment]`).click();
        cy.get(`[data-cy=location]`).type('LSZR');
        cy.get(`[data-cy=landingCount-increment]`).click();
        cy.get(`[data-cy=next-button]`).click();
        cy.get(`[data-cy=location-confirmation-dialog-confirm]`).click();

        cy.get(`[data-cy=flightType-private]`).click();
        cy.get(`[data-cy=runway-36]`).click();
        cy.get(`[data-cy=arrivalRoute-west]`).click();
        cy.get(`[data-cy=remarks]`).type('Testankunft');
        // The app saves every movement through the API, never into the
        // database directly
        cy.intercept('POST', '**/api/app/movements/arrivals').as('create');
        cy.get(`[data-cy=next-button]`).click();

        let apiKey;
        cy.wait('@create').then(({response}) => {
          expect(response.statusCode).to.equal(201);
          expect(response.body.key).to.be.a('string');
          expect(response.headers['cache-control']).to.include('no-store');
          apiKey = response.body.key;
        });

        // The finish page asks the payment API first (a cold start and, for
        // an arrival without a fee, up to 3 s of waiting for a fee the
        // server computes)
        cy.get(`[data-cy=finish-button]`, {timeout: 20000}).click();
        cy.hash().should('eq', '#/');

        // Exactly one arrival is stored (the global before() removed all
        // others): the one the API created. Listed and read through the API.
        cy.listStoredMovements('arrival').then(arrivals => {
          const keys = arrivals.map(movement => movement.key);
          expect(keys.length).to.equal(1);

          createdArrivalKey = keys[0];
          expect(createdArrivalKey).to.equal(apiKey);
        });

        cy.then(() => cy.readMovement('arrival', createdArrivalKey)).then(stored => {
          expect(stored, 'the stored arrival').to.be.an('object');
          const movement = firebaseToLocal(stored);

          expectLastOfMonth(movement.date);
          expectMinutes(movement.time, [1, 16, 31, 46]);

          expect(movement.aircraftType).to.equal('DR40');
          expect(movement.arrivalRoute).to.equal('west');
          expect(movement.firstname).to.equal('Max');
          expect(movement.flightType).to.equal('private');
          expect(movement.immatriculation).to.equal('HBKOF');
          expect(movement.landingCount).to.equal(1);
          expect(movement.lastname).to.equal('Muster');
          expect(movement.location).to.equal('LSZR');
          expect(movement.mtow).to.equal(1000);
          expect(movement.passengerCount).to.equal(1);
          expect(movement.phone).to.equal('0791234567');
          expect(movement.email).to.equal('max@example.com');
          expect(movement.remarks).to.equal('Testankunft');
          expect(movement.runway).to.equal('36');
        });
      });
    });
  });
});
