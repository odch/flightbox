// The privacy settings of the admin area go through the settings API; the
// database rules lock their nodes (privacySettings is on for this project).
describe('settings', () => {
  describe('privacy', () => {
    const POLICY_URL = 'https://www.example.ch/datenschutz';

    const clearSettings = () =>
      cy.window().then(win => Promise.all([
        win.firebase.saveSetting('privacy-policy-url', null),
        win.firebase.saveSetting('movement-retention-days', null),
        win.firebase.saveSetting('message-retention-days', null),
      ]));

    const signInAsAdmin = () => {
      cy.visit('#/');
      cy.loginAdmin();
    };

    before(() => {
      signInAsAdmin();
      clearSettings();
    });

    // Each test starts on a blank page (Cypress test isolation)
    beforeEach(signInAsAdmin);

    after(() => {
      signInAsAdmin();
      clearSettings();
      cy.logout();
    });

    it('saves the privacy settings and shows the policy link', () => {
      cy.intercept('PUT', '**/api/settings/privacy-policy-url').as('saveUrl');
      cy.intercept('PUT', '**/api/settings/movement-retention-days').as('saveMovementDays');
      cy.intercept('PUT', '**/api/settings/message-retention-days').as('saveMessageDays');

      cy.visit('#/admin?tab=privacy');

      cy.get('[data-cy=movementRetentionDays]').clear().type('365');
      cy.get('[data-cy=messageRetentionDays]').clear().type('90');
      cy.get('form button[type=submit]').first().click();
      cy.wait(['@saveMovementDays', '@saveMessageDays']);

      // An own policy instead of the one Flightbox builds
      cy.get('[data-cy=privacyPolicySource-own]').click();
      cy.get('[data-cy=privacyPolicyUrl]').clear().type(POLICY_URL);
      cy.get('[data-cy=own-privacy-policy-save]').should('be.disabled');
      cy.get('[data-cy=ownPolicyConfirmed]').check();
      cy.get('[data-cy=own-privacy-policy-save]').click();
      cy.wait('@saveUrl');

      cy.window().then(win => win.firebase.loadSetting('privacy-policy-url')).should('eq', POLICY_URL);
      cy.window().then(win => win.firebase.loadSetting('movement-retention-days')).should('eq', 365);
      cy.window().then(win => win.firebase.loadSetting('message-retention-days')).should('eq', 90);

      // Loaded again through the API, not kept from the form
      cy.reload();
      cy.get('[data-cy=privacyPolicyUrl]').should('have.value', POLICY_URL);
      cy.get('[data-cy=movementRetentionDays]').should('have.value', '365');
      cy.get('[data-cy=messageRetentionDays]').should('have.value', '90');

      // The link is public: the start page loads it without a token
      cy.visit('#/');
      cy.get(`a[href="${POLICY_URL}"]`).should('exist');
    });

    it('refuses direct database access to the settings', () => {
      // A read of the database's REST API with the admin's ID token
      cy.expectDatabaseRefusal('GET', '/settings/movementRetentionDays');
    });

    it('lets only admins read the retention', () => {
      cy.logout();
      cy.login();

      cy.window().then(win =>
        win.firebase.loadSetting('movement-retention-days').then(
          () => {
            throw new Error('A pilot read the movement retention');
          },
          e => expect(e.status).to.eq(403)
        )
      );
      // The policy link stays public
      cy.window().then(win => win.firebase.loadSetting('privacy-policy-url')).should('eq', POLICY_URL);
    });
  });
});
