// The arrival wizard computes the landing fees from the club and the
// home-base aircraft lists, which it loads through the settings API when it
// opens (src/modules/settings/aircrafts/sagas.ts). It shows its pages only
// once both lists have arrived: a registration chosen or typed before used
// to throw (getAircraftOrigin on a missing list). When a list fails to load,
// it offers to load the lists again.
describe('movements', () => {
  describe('arrival', () => {
    describe('aircraft lists', () => {
      const CLUB_AIRCRAFT = '**/api/settings/club-aircraft';
      const HOME_BASE_AIRCRAFT = '**/api/settings/home-base-aircraft';
      const LOCK_DATE = '**/api/settings/lock-date';

      // An answer can take several seconds when the api function starts
      // cold (see profile_spec.js)
      const API_TIMEOUT = 20000;

      const fillAircraftPage = () => {
        cy.get(`[data-cy=immatriculation]`).type('HBKOF');
        cy.get(`[data-cy=aircraftType]`).type('DR40');
        cy.get(`[data-cy=mtow]`).type('1000');
        cy.get(`[data-cy=aircraftCategory]`).click();
        cy.get(`[data-cy=aircraftCategory-option-Flugzeug]`).click();
      };

      afterEach(() => {
        cy.logout();
      });

      it('waits for the aircraft lists before showing the aircraft page', () => {
        // Both lists are held back until the test lets them through
        let releaseLists;
        const listsHeld = new Promise(resolve => {
          releaseLists = resolve;
        });
        const holdUntilReleased = req => listsHeld.then(() => req.continue());
        cy.intercept('GET', CLUB_AIRCRAFT, holdUntilReleased).as('clubAircraft');
        cy.intercept('GET', HOME_BASE_AIRCRAFT, holdUntilReleased).as('homeBaseAircraft');
        cy.intercept('GET', LOCK_DATE).as('lockDate');

        cy.visit('#/arrival/new');
        cy.login();

        // Everything else of the wizard is ready (the breadcrumbs show once
        // it is initialized): before the fix it showed the aircraft page here
        cy.wait('@lockDate', { timeout: API_TIMEOUT });
        cy.get('[data-cy=wizard-breadcrumbs]', { timeout: API_TIMEOUT }).should('be.visible');
        cy.contains('Bitte warten ...').should('be.visible');
        cy.get(`[data-cy=immatriculation]`).should('not.exist');

        cy.then(() => releaseLists());
        cy.wait(['@clubAircraft', '@homeBaseAircraft'], { timeout: API_TIMEOUT });

        // Choosing the registration computes the landing fees from the lists
        fillAircraftPage();
        cy.get(`[data-cy=next-button]`).click();
        cy.get(`[data-cy=lastname]`).should('exist');
      });

      it('offers to load the aircraft lists again when one fails', () => {
        let failClubAircraft = true;
        cy.intercept('GET', CLUB_AIRCRAFT, req => {
          if (failClubAircraft) {
            req.reply({ statusCode: 500, body: { error: { message: 'Test failure' } } });
          } else {
            req.continue();
          }
        }).as('clubAircraft');

        cy.visit('#/arrival/new');
        cy.login();

        cy.wait('@clubAircraft', { timeout: API_TIMEOUT });
        cy.get('[data-cy=aircraft-lists-failed]', { timeout: API_TIMEOUT }).should('be.visible');
        cy.get(`[data-cy=immatriculation]`).should('not.exist');

        cy.then(() => {
          failClubAircraft = false;
        });
        cy.get('[data-cy=aircraft-lists-retry]').click();
        cy.wait('@clubAircraft', { timeout: API_TIMEOUT });

        cy.get(`[data-cy=immatriculation]`, { timeout: API_TIMEOUT }).should('be.visible');
        cy.get('[data-cy=aircraft-lists-failed]').should('not.exist');
        fillAircraftPage();
        cy.get(`[data-cy=next-button]`).click();
        cy.get(`[data-cy=lastname]`).should('exist');
      });
    });
  });
});
