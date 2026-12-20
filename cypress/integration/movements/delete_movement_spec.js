describe('movements', () => {
  describe('delete_movement', () => {
    let departureKey;

    const now = new Date();
    const dateTime = now.toISOString();

    const departure = {
      immatriculation: 'HBKOF',
      dateTime,
      departureRoute: 'west',
      flightType: 'private',
      runway: '36',
      aircraftType: 'DR40',
      mtow: 1000,
      aircraftCategory: 'Flugzeug',
      duration: '01:00',
      email: 'test@example.com',
      firstname: 'Test',
      lastname: 'Pilot',
      location: 'LSZR'
    };

    before(() => {
      cy.visit('#/');
      cy.loginAdmin();
      // Seeded through the app API, as the app saves a movement
      cy.createMovement('departure', departure).then(ref => {
        departureKey = ref.key;
      });
    });

    after(() => {
      if (departureKey) {
        // Through the API: 404 when the test deleted it
        cy.window().then(win =>
          win.firebase.apiRequest('DELETE', `app/movements/departures/${departureKey}`)
            .catch(() => undefined)
        );
      }
      cy.logout();
    });

    it('deletes a departure via confirmation dialog', () => {
      cy.viewport(1400, 900);
      cy.visit('#/movements');

      cy.get(`[data-id="${departureKey}"]`).should('exist');
      cy.get(`[data-id="${departureKey}"]`).find('.immatriculation').click();
      cy.get(`[data-cy=action-delete]`).first().click();

      cy.get(`[data-cy=delete-confirm]`).should('be.visible').click();

      cy.get(`[data-id="${departureKey}"]`).should('not.exist');
    });
  });
});
