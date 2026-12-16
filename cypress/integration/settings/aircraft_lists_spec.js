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

    const refused = (read, path) =>
      read.then(
        () => {
          throw new Error(`The database allowed reading ${path}`);
        },
        e => expect(e.message).to.match(/permission/i)
      );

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
      cy.window().then(win => refused(win.firebase.getRef('/settings/aircrafts/club').once('value'), '/settings/aircrafts/club'));
      cy.window().then(win => refused(win.firebase.getRef('/aircrafts').once('value'), '/aircrafts'));
      cy.window().then(win => refused(win.firebase.getRef('/aerodromes/LSZT').once('value'), '/aerodromes/LSZT'));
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
