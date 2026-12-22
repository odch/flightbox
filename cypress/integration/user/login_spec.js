import { describeInMode, pilotLoginName } from '../../support/runConfig';

describe('user', () => {
  describe('login', () => {
    beforeEach(() => {
      cy.visit('#');
    });

    it('shows the login page of the run', () => {
      cy.expectLoginPage();
    });

    describeInMode('firebase', 'session mode refuses static logins and has no such form (centralLoginOnly)',
      'with username and password', () => {
        // In the block that signs in: a hook of a block skipped in this
        // mode does not run, and after a skipped last test there is no
        // page (no window.firebase) to sign out of
        after(() => {
          cy.logout();
        });

        it('requires valid username and password', () => {
          cy.get('[data-cy=submit]').should('be.disabled');
          cy.get('form').submit();
          cy.get('form').should('contain', 'Anmeldung fehlgeschlagen');
        });

        it('logs in successfully', () => {
          cy.get('[data-cy=username]').type('foo');
          cy.get('[data-cy=password]').type('bar');
          cy.get('[data-cy=submit]').should('be.enabled').click();
          cy.get('[data-cy=login-info]').contains(pilotLoginName());
        });
      });

    // firebaseAuth: false requires centralLoginOnly and passkeysEnabled
    // false: the page offers the central login alone. Its button leaves
    // for the login (not reachable in this run), so the specs sign in
    // through createTestEmailToken instead (support/commands.js).
    describeInMode('session', 'Firebase mode offers this instance\'s own login forms',
      'with the central login alone', () => {
        after(() => {
          cy.logout();
        });

        it('offers neither username and password, nor the e-mail code, nor passkeys', () => {
          cy.get('[data-cy=central-sign-in]').should('be.visible');
          cy.get('[data-cy=login-form]').should('not.exist');
          cy.get('[data-cy=username]').should('not.exist');
          cy.get('[data-cy=email]').should('not.exist');
          cy.get('[data-cy=passkey-login]').should('not.exist');
        });

        it('signs in with a session', () => {
          cy.login();
          cy.get('[data-cy=login-info]').contains(pilotLoginName());
        });
      });
  });
});
