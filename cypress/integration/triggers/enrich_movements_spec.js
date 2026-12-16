// The enrich triggers (functions/enrichMovements.js) add the name, country
// and time zone of the aerodrome in `location` to a movement, from
// /aerodromes/<ICAO>. cypress-testing holds a single aerodrome there, LSZB
// (see cypress/CYPRESS_TESTING_SETUP.md); LSZR, used by the other movement
// specs, stays unknown. The specs write the movements to the database as
// admin, like delete_movement_spec; the triggers run on any write.
describe('triggers', () => {
  describe('enrich_movements', () => {
    const IMMATRICULATION = 'HBENR';
    const LSZB = {
      locationName: 'BERN-BELP',
      locationCountry: 'CH',
      locationTimezone: 'Europe/Zurich'
    };

    const created = [];

    const movement = (type, location) => {
      const now = new Date();
      const common = {
        immatriculation: IMMATRICULATION,
        dateTime: now.toISOString(),
        negativeTimestamp: -now.getTime(),
        flightType: 'private',
        runway: '36',
        aircraftType: 'DR40',
        mtow: 1000,
        aircraftCategory: 'Flugzeug',
        email: 'test@example.com',
        firstname: 'Test',
        lastname: 'Pilot',
        location
      };
      return type === 'departures'
        ? {...common, departureRoute: 'west', duration: '01:00'}
        : {...common, arrivalRoute: 'west', landingCount: 1};
    };

    const push = (type, location) =>
      cy.window().then(win =>
        win.firebase.getRef(`/${type}`).push(movement(type, location)).then(ref => {
          created.push(`/${type}/${ref.key}`);
          return ref.key;
        })
      );

    // Polls the stored movement until `settled` holds. Up to 30 s: the
    // triggers of a fresh deployment can take several seconds to start.
    const waitForMovement = (path, settled, what) => {
      const attempt = retries =>
        cy.window().then(win =>
          win.firebase.getRef(path).once('value').then(snapshot => {
            const value = snapshot.val();
            if (value && settled(value)) {
              return value;
            }
            if (retries <= 0) {
              throw new Error(`${path} never ${what}: ${JSON.stringify(value)}`);
            }
            return cy.wait(500).then(() => attempt(retries - 1));
          })
        );
      return attempt(60);
    };

    const waitForEnrichment = path =>
      waitForMovement(path, value => value.locationName !== undefined, 'got a location name');

    beforeEach(() => {
      cy.visit('#/');
      cy.loginAdmin();
    });

    after(() => {
      cy.visit('#/');
      cy.loginAdmin();
      cy.window().then(win =>
        Promise.all(created.map(path => win.firebase.getRef(path).remove()))
      );
      cy.logout();
    });

    it('adds the aerodrome to a new departure and shows its name in the list', () => {
      push('departures', 'LSZB').then(key => {
        waitForEnrichment(`/departures/${key}`).then(stored => {
          expect(stored).to.include(LSZB);
          // the rest of the movement is kept
          expect(stored).to.include({immatriculation: IMMATRICULATION, location: 'LSZB'});
        });

        cy.viewport(1400, 900);
        cy.visit('#/movements');
        cy.get(`[data-id="${key}"] .location`).should('contain', 'BERN-BELP');
      });
    });

    it('adds the aerodrome to a new arrival', () => {
      push('arrivals', 'LSZB').then(key =>
        waitForEnrichment(`/arrivals/${key}`).then(stored => {
          expect(stored).to.include(LSZB);
          expect(stored).to.include({landingCount: 1, location: 'LSZB'});
        })
      );
    });

    it('clears the aerodrome for an unknown location and adds it again', () => {
      push('departures', 'LSZB').then(key => {
        const path = `/departures/${key}`;
        waitForEnrichment(path);

        cy.window().then(win => win.firebase.getRef(path).update({location: 'LSZR'}));
        waitForMovement(path, value =>
          value.location === 'LSZR' &&
          value.locationName === undefined &&
          value.locationCountry === undefined &&
          value.locationTimezone === undefined,
        'lost the location fields');

        cy.window().then(win => win.firebase.getRef(path).update({location: 'LSZB'}));
        waitForMovement(path, value => value.locationName === 'BERN-BELP', 'got BERN-BELP again')
          .then(stored => expect(stored).to.include(LSZB));
      });
    });
  });
});
