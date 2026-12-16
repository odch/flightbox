// The admin page of the aerodrome status reads the last changes and makes a
// new one through the API (functions/aerodromeStatus); the database rules
// lock /status. Everybody reads the current status through the public API.
describe('settings', () => {
  describe('aerodrome status', () => {
    const DETAILS = `Cypress ${Date.now()}`;

    const signInAsAdmin = () => {
      cy.visit('#/');
      cy.loginAdmin();
    };

    const history = () =>
      cy.window().then(win =>
        win.firebase.apiRequest('GET', 'aerodrome/status/history').then(answer => answer.history));

    before(() => {
      signInAsAdmin();
      // A known current status the form starts from
      cy.window().then(win =>
        win.firebase.apiRequest('POST', 'aerodrome/status/history', { status: 'open', details: 'Cypress' }));
    });

    // Each test starts on a blank page (Cypress test isolation)
    beforeEach(signInAsAdmin);

    after(() => {
      cy.logout();
    });

    it('changes the status on the admin page', () => {
      cy.intercept('POST', '**/api/aerodrome/status/history').as('changeStatus');

      cy.visit('#/admin?tab=aerodrome-status');

      cy.get('[data-cy=aerodrome-status-details]').should('have.value', 'Cypress');
      cy.get('[data-cy=aerodrome-status-details]').clear().type(DETAILS);
      cy.get('[data-cy=aerodrome-status-save]').click();

      cy.wait('@changeStatus').then(({ request, response }) => {
        expect(request.body).to.deep.equal({ status: 'open', details: DETAILS });
        expect(response.statusCode).to.eq(201);
        // Who made the change comes from the token
        expect(response.body.entry).to.include({ status: 'open', details: DETAILS });
        expect(response.body.entry.uid).to.be.a('string').and.not.be.empty;
      });

      history().then(entries => {
        expect(entries[0]).to.include({ status: 'open', details: DETAILS });
        expect(entries.length).to.be.at.most(10);
      });

      // Loaded again through the API
      cy.reload();
      cy.get('[data-cy=aerodrome-status-details]').should('have.value', DETAILS);

      cy.request('https://europe-west1-cypress-testing.cloudfunctions.net/api/aerodrome/status')
        .its('body')
        .should('include', { status: 'open', message: DETAILS });
    });

    it('refuses direct database access to the status', () => {
      cy.window().then(win =>
        win.firebase.getRef('/status').once('value').then(
          () => {
            throw new Error('The database allowed reading /status');
          },
          e => expect(e.message).to.match(/permission/i)
        )
      );
    });

    it('lets only admins read and change the status', () => {
      cy.logout();
      cy.login();

      cy.window().then(win =>
        win.firebase.apiRequest('GET', 'aerodrome/status/history').then(
          () => {
            throw new Error('A pilot read the status history');
          },
          e => expect(e.status).to.eq(403)
        )
      );
      cy.window().then(win =>
        win.firebase.apiRequest('POST', 'aerodrome/status/history', { status: 'closed', details: '' }).then(
          () => {
            throw new Error('A pilot changed the status');
          },
          e => expect(e.status).to.eq(403)
        )
      );
    });
  });
});
