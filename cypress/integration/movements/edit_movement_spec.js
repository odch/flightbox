describe('movements', () => {
  describe('edit_movement', () => {
    let departureKey;
    let arrivalKey;

    const now = new Date();
    const dateTime = now.toISOString();

    const departure = {
      immatriculation: 'HBKOF',
      dateTime,
      negativeTimestamp: -now.getTime(),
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
      location: 'LSZR',
      remarks: 'Original remark'
    };

    // As minimalArrival of associated_movements_spec.js; another
    // immatriculation, so it never pairs with the departure
    const arrival = {
      immatriculation: 'HBKOP',
      dateTime,
      negativeTimestamp: -now.getTime(),
      arrivalRoute: 'west',
      flightType: 'private',
      runway: '36',
      aircraftType: 'DR40',
      mtow: 1000,
      aircraftCategory: 'Flugzeug',
      landingCount: 1,
      email: 'test@example.com',
      firstname: 'Test',
      lastname: 'Pilot',
      location: 'LSZR'
    };

    // Each test starts on a blank page (Cypress test isolation)
    const signInAsAdmin = () => {
      cy.visit('#/');
      cy.loginAdmin();
    };

    const deleteThroughApi = (win, path) =>
      win.firebase.apiRequest('DELETE', path).catch(() => undefined);

    before(() => {
      signInAsAdmin();
      // Seeded directly in the database (an admin may still write
      // /departures and /arrivals there)
      cy.window().then(win =>
        win.firebase.getRef('/departures').push(departure).then(ref => {
          departureKey = ref.key;
        })
      );
      cy.window().then(win =>
        win.firebase.getRef('/arrivals').push(arrival).then(ref => {
          arrivalKey = ref.key;
        })
      );
    });

    beforeEach(signInAsAdmin);

    after(() => {
      cy.window().then(win => Promise.all([
        departureKey && deleteThroughApi(win, `app/movements/departures/${departureKey}`),
        arrivalKey && deleteThroughApi(win, `app/movements/arrivals/${arrivalKey}`),
      ]));
      cy.logout();
    });

    it('edits remarks on an existing departure', () => {
      cy.viewport(1400, 900);
      cy.visit('#/movements');

      cy.then(() => {
        cy.get(`[data-id="${departureKey}"]`).should('exist');
        cy.get(`[data-id="${departureKey}"]`).find('.immatriculation').click();
        cy.get(`[data-cy=action-edit]`).first().click();
      });

      cy.hash().should('include', `/departure/${departureKey}`);

      // Page 1: AircraftPage
      cy.get(`[data-cy=next-button]`).click();
      // Page 2: PilotPage
      cy.get(`[data-cy=next-button]`).click();
      // Page 3: PassengerPage
      cy.get(`[data-cy=next-button]`).click();
      // Page 4: DepartureArrivalPage
      cy.get(`[data-cy=next-button]`).click();
      // After clicking next the wizard runs an async Firebase check on the location.
      // Wait for either the location-confirmation dialog or page 5's remarks field,
      // whichever appears first, then confirm the dialog if it showed up.
      cy.get('[data-cy=location-confirmation-dialog-confirm], [data-cy=remarks]', {timeout: 8000})
        .then($els => {
          if ($els.filter('[data-cy=location-confirmation-dialog-confirm]').length > 0) {
            cy.get('[data-cy=location-confirmation-dialog-confirm]').click();
          }
        });

      // Page 5: FlightPage — update remarks
      cy.get(`[data-cy=remarks]`).clear().type('Updated remark');
      // The edit goes through the API, never into the database directly
      cy.intercept('PATCH', '**/api/app/movements/departures/*').as('update');
      cy.get(`[data-cy=next-button]`).click();

      cy.wait('@update').its('response.statusCode').should('equal', 200);

      // Wait for the finish page to confirm the save completed
      cy.get(`[data-cy=finish-button]`).should('be.visible');

      cy.window().then(win =>
        win.firebase.apiRequest('GET', `app/movements/departures/${departureKey}`).then(({movement}) => {
          expect(movement.remarks).to.equal('Updated remark');
        })
      );
    });

    it('opens a movement by its URL through the API', () => {
      cy.intercept('GET', '**/api/app/movements/departures/*').as('load');

      // The start page of signInAsAdmin never loaded the list, so the
      // movement is not in the state and is read by its key
      cy.visit(`#/departure/${departureKey}`);

      cy.wait('@load').then(({request, response}) => {
        expect(request.url).to.match(new RegExp(`/departures/${departureKey}$`));
        expect(response.statusCode).to.equal(200);
      });

      cy.get('[data-cy=immatriculation]').should('have.value', 'HBKOF');
    });

    // The API answers 404 for none (and for another's): the app goes back
    // to the start page instead of showing an empty form
    it('goes back to the start page for a movement that does not exist', () => {
      cy.intercept('GET', '**/api/app/movements/departures/*').as('load');

      cy.visit('#/departure/-NnoSuchMovement00000');

      cy.wait('@load').its('response.statusCode').should('equal', 404);
      cy.hash().should('equal', '#/');
    });

    it('prefills a departure from an arrival through the API', () => {
      cy.intercept('GET', '**/api/app/movements/arrivals/*').as('source');

      // No movement was saved on this page (no lastSaved): the arrival is
      // read by its key
      cy.visit(`#/departure/new/${arrivalKey}`);

      cy.wait('@source').then(({request, response}) => {
        expect(request.url).to.match(new RegExp(`/arrivals/${arrivalKey}$`));
        expect(response.statusCode).to.equal(200);
      });

      cy.get('[data-cy=immatriculation]').should('have.value', 'HBKOP');
    });
  });
});
