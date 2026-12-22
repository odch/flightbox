import { adminUid, pilotLoginName } from '../../support/runConfig';

describe('start_page', () => {
  describe('admin', () => {
    beforeEach(() => {
      cy.visit('#');
    });

    afterEach(() => {
      cy.logout();
    });

    // The session flags come from the API (functions/account), not from
    // the login record in the database. Asked with the token of the user
    // that just signed in: the page's first session request can
    // belong to a session restored from an earlier test. The timeout
    // allows for a cold start of the api function.
    const sessionFlags = () =>
      cy.window().then({timeout: 20000}, win => win.firebase.apiRequest('GET', 'users/me/session'));

    it('has admin entry point if admin', () => {
      cy.loginAdmin();
      sessionFlags().its('session.admin').should('eq', true);
      cy.get(`[data-cy=admin]`).click();
      cy.hash().should('eq', '#/admin');
    });

    it('has no admin entry point if not admin', () => {
      cy.login();
      sessionFlags().its('session.admin').should('eq', false);
      cy.get('[data-cy=login-info]').contains(pilotLoginName()); // wait for home screen to be loaded
      cy.get('[data-cy=admin]').should('not.exist');
    });

    it('cannot read its login record in the database', () => {
      cy.loginAdmin();
      // A read of the database's REST API as the admin (its ID token; in
      // session mode without a credential of the database at all)
      cy.expectDatabaseRefusal('GET', `/logins/${adminUid()}`);
    });
  });
});
