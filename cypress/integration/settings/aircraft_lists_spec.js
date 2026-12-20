// The club and home-base aircraft of the admin area, the aircraft register
// and the aerodromes go through the API; the database rules lock their
// nodes.
describe('settings', () => {
  describe('aircraft lists', () => {
    const REGISTRATION = 'HBCYP';

    const removeTestAircraft = () =>
      cy.window().then(win => Promise.all([
        win.firebase.changeSettingList('DELETE', `club-aircraft/${REGISTRATION}`, 'registrations'),
        win.firebase.changeSettingList('DELETE', `home-base-aircraft/${REGISTRATION}`, 'registrations'),
      ]));

    const clubAircraft = () =>
      cy.window().then(win => win.firebase.loadSettingList('club-aircraft', 'registrations'));

    const signInAsAdmin = () => {
      cy.visit('#/');
      cy.loginAdmin();
    };

    before(() => {
      signInAsAdmin();
      removeTestAircraft();
    });

    // Each test starts on a blank page (Cypress test isolation)
    beforeEach(signInAsAdmin);

    after(() => {
      signInAsAdmin();
      removeTestAircraft();
      cy.logout();
    });

    it('adds and removes a club aircraft', () => {
      cy.intercept('PUT', `**/api/settings/club-aircraft/${REGISTRATION}`).as('addAircraft');
      cy.intercept('DELETE', `**/api/settings/club-aircraft/${REGISTRATION}`).as('removeAircraft');

      cy.visit('#/admin?tab=aircraft');

      cy.get('[data-cy=aircraft-list-club-input]').type('hb-cyp');
      cy.get('[data-cy=aircraft-list-club-input]').should('have.value', REGISTRATION);
      cy.get('[data-cy=aircraft-list-club-add]').click();
      cy.wait('@addAircraft');

      cy.get(`[data-cy=aircraft-list-club-item-${REGISTRATION}]`).should('exist');
      cy.get('[data-cy=aircraft-list-club-input]').should('have.value', '');
      clubAircraft().should('include', REGISTRATION);

      // Loaded again through the API
      cy.reload();
      cy.get(`[data-cy=aircraft-list-club-item-${REGISTRATION}]`).should('exist');
      cy.get(`[data-cy=aircraft-list-homeBase-item-${REGISTRATION}]`).should('not.exist');

      cy.get(`[data-cy=aircraft-list-club-item-${REGISTRATION}-remove]`).click();
      cy.get('[data-cy=delete-dialog-confirm]').click();
      cy.wait('@removeAircraft');

      cy.get(`[data-cy=aircraft-list-club-item-${REGISTRATION}]`).should('not.exist');
      clubAircraft().should('not.include', REGISTRATION);
    });

    it('refuses direct database access to the lists and registers', () => {
      // Reads of the database's REST API with the admin's ID token
      ['/settings/aircrafts/club', '/aircrafts', '/aerodromes/LSZT'].forEach(path => {
        cy.expectDatabaseRefusal('GET', path);
      });
    });

    it('lets pilots read the lists, but only admins change them', () => {
      cy.logout();
      cy.login();

      clubAircraft().should('be.an', 'array');
      cy.window().then(win =>
        win.firebase.changeSettingList('PUT', `club-aircraft/${REGISTRATION}`, 'registrations').then(
          () => {
            throw new Error('A pilot changed the club aircraft');
          },
          e => expect(e.status).to.eq(403)
        )
      );
    });
  });
});
