// The enrich triggers (functions/enrichMovements.js) add the name, country
// and time zone of the aerodrome in `location` to a movement, from
// /aerodromes/<ICAO>. cypress-testing holds a single aerodrome there, LSZB
// (see cypress/CYPRESS_TESTING_SETUP.md); LSZR, used by the other movement
// specs, stays unknown. The specs write the movements through the app API
// as admin, like delete_movement_spec, and read them back there; the
// triggers run on any write.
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
      return type === 'departure'
        ? {...common, departureRoute: 'west', duration: '01:00'}
        : {...common, arrivalRoute: 'west', landingCount: 1};
    };

    // Creates the movement through the app API; yields its key
    const push = (type, location) =>
      cy.createMovement(type, movement(type, location)).then(({key}) => {
        created.push({type, key});
        return key;
      });

    // Polls the stored movement (GET app/movements/<type>s/<key>, in full
    // on this project) until `settled` holds. Up to 30 s: the triggers of a
    // fresh deployment can take several seconds to start.
    const waitForMovement = (type, key, settled, what) =>
      cy.waitForMovement(type, key, settled, what, 60);

    const waitForEnrichment = (type, key) =>
      waitForMovement(type, key, value => value.locationName !== undefined, 'got a location name');

    beforeEach(() => {
      cy.visit('#/');
      cy.loginAdmin();
    });

    after(() => {
      cy.visit('#/');
      cy.loginAdmin();
      created.forEach(({type, key}) => cy.removeMovement(type, key));
      cy.logout();
    });

    it('adds the aerodrome to a new departure and shows its name in the list', () => {
      push('departure', 'LSZB').then(key => {
        waitForEnrichment('departure', key).then(stored => {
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
      push('arrival', 'LSZB').then(key =>
        waitForEnrichment('arrival', key).then(stored => {
          expect(stored).to.include(LSZB);
          expect(stored).to.include({landingCount: 1, location: 'LSZB'});
        })
      );
    });

    it('clears the aerodrome for an unknown location and adds it again', () => {
      push('departure', 'LSZB').then(key => {
        waitForEnrichment('departure', key);

        // Changed through the app API (PATCH merges like update())
        cy.updateMovement('departure', key, {location: 'LSZR'});
        waitForMovement('departure', key, value =>
          value.location === 'LSZR' &&
          value.locationName === undefined &&
          value.locationCountry === undefined &&
          value.locationTimezone === undefined,
        'lost the location fields');

        cy.updateMovement('departure', key, {location: 'LSZB'});
        waitForMovement('departure', key, value => value.locationName === 'BERN-BELP', 'got BERN-BELP again')
          .then(stored => expect(stored).to.include(LSZB));
      });
    });
  });
});
