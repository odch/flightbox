// The profile page reads and changes the own profile through the API
// (functions/account: /users/me/profile); the database rules lock
// /profiles, /logins, /webauthnCredentials and /settings/readAccess.
//
// foo's clean state: no memberNr, email, firstname, lastname, phone or
// language, and no aircraft at all. create_departure_spec.js and
// create_arrival_spec.js rely on it (no prefilled values in the wizards).
describe('user', () => {
  describe('profile', () => {
    const REGISTRATION = 'HBZ' + String(Date.now()).slice(-5);
    const CLEARED_FIELDS = ['memberNr', 'email', 'firstname', 'lastname', 'phone', 'language'];

    // Cypress waits for a promise returned from .then() only up to the
    // command timeout (4 s by default), and cy.wait for a request only up
    // to 5 s. A request can take several seconds when the api function
    // starts cold (token revocation check, /admins read and a transaction
    // each); resetProfile chains three rounds, and the profile load at
    // sign-in waits for the session flags request first. So every API
    // call and every wait for a request here gets API_TIMEOUT, as
    // admin_spec's session request does.
    const API_TIMEOUT = 20000;

    const api = (method, path, body) =>
      cy.window().then({ timeout: API_TIMEOUT }, win => win.firebase.apiRequest(method, path, body));

    const signIn = () => {
      cy.visit('#/');
      cy.login();
    };

    const resetProfile = () =>
      cy.window().then({ timeout: API_TIMEOUT }, win =>
        win.firebase.apiRequest('GET', 'users/me/profile')
          .then(({ profile }) => Promise.all([
            win.firebase.apiRequest('PATCH', 'users/me/profile',
              { memberNr: null, email: null, firstname: null, lastname: null, phone: null, language: null }),
            ...(profile.aircrafts || []).map(aircraft =>
              win.firebase.apiRequest('DELETE',
                `users/me/profile/aircrafts/${encodeURIComponent(aircraft.immatriculation)}`)),
          ]))
          .then(() => win.firebase.apiRequest('GET', 'users/me/profile'))
          .then(({ profile }) => {
            CLEARED_FIELDS.forEach(field => expect(profile).not.to.have.property(field));
            expect(profile).not.to.have.property('aircrafts');
          }));

    // Signs out at the end: the first test's beforeEach runs on this page
    // (test isolation clears the page before a test, not between its
    // hooks), where cy.visit('#/') does not reload, and a sign-in to the
    // account already signed in fires no new auth event, so the profile
    // would not load.
    before(() => {
      signIn();
      resetProfile();
      cy.logout();
    });

    // Each test starts signed out (the before hook) or on a blank page
    // (Cypress test isolation). The sign-in loads the profile
    // (profile/sagas onAuthentication); a test starts once that answer is
    // in, so the page's own load is the next '@load' and no later answer
    // of the sign-in meets what a test types. (ProfileForm also keeps
    // typed values when an equal profile arrives.)
    beforeEach(() => {
      cy.intercept('GET', '**/api/users/me/profile').as('load');
      signIn();
      cy.wait('@load', { timeout: API_TIMEOUT });
    });

    after(() => {
      signIn();
      resetProfile();
      cy.logout();
    });

    it('loads and saves the profile through the API', () => {
      cy.intercept('PATCH', '**/api/users/me/profile').as('save');

      cy.visit('#/profile');
      cy.wait('@load', { timeout: API_TIMEOUT }).then(({ response }) => {
        expect(response.statusCode).to.eq(200);
        expect(response.body.profile).to.be.an('object');
      });

      // final-form has taken the loaded (empty) values over, and no other
      // profile request is pending (beforeEach): nothing typed is lost to
      // a re-initialization
      ['lastname', 'firstname', 'email', 'phone'].forEach(name =>
        cy.get(`form [data-cy=${name}]`).should('have.value', ''));

      cy.get('form [data-cy=lastname]').type('Muster');
      cy.get('form [data-cy=firstname]').type('Max');
      cy.get('form [data-cy=email]').type('max@example.com');
      cy.get('form [data-cy=phone]').type('0791234567');

      cy.get('form [data-cy=phone]').invoke('val').then(phone => {
        cy.get('[data-cy=profile-save]').click();

        cy.wait('@save', { timeout: API_TIMEOUT }).then(({ request, response }) => {
          expect(request.body).to.deep.equal({
            memberNr: null,
            email: 'max@example.com',
            firstname: 'Max',
            lastname: 'Muster',
            phone,
          });
          expect(response.statusCode).to.eq(200);
          expect(response.body.profile).to.include({
            email: 'max@example.com',
            firstname: 'Max',
            lastname: 'Muster',
          });
        });

        cy.reload();
        cy.wait('@load', { timeout: API_TIMEOUT });
        cy.get('form [data-cy=lastname]').should('have.value', 'Muster');
        cy.get('form [data-cy=firstname]').should('have.value', 'Max');
        cy.get('form [data-cy=email]').should('have.value', 'max@example.com');
        cy.get('form [data-cy=phone]').should('have.value', phone);

        // The server trims the texts, so this save answers the stored
        // profile unchanged: the form shows it and is pristine again
        // (ProfileForm, savedCount)
        cy.get('form [data-cy=firstname]').type(' ');
        cy.get('[data-cy=profile-save]').should('not.be.disabled').click();
        cy.wait('@save', { timeout: API_TIMEOUT }).its('request.body.firstname').should('eq', 'Max ');
        cy.get('form [data-cy=firstname]').should('have.value', 'Max');
        cy.get('[data-cy=profile-save]').should('be.disabled');
      });

      api('GET', 'users/me/profile').its('profile.firstname').should('eq', 'Max');
    });

    it('adds, changes and removes a favourite aircraft', () => {
      cy.intercept('POST', '**/api/users/me/profile/aircrafts').as('add');
      cy.intercept('PUT', '**/api/users/me/profile/aircrafts/*').as('change');
      cy.intercept('DELETE', '**/api/users/me/profile/aircrafts/*').as('remove');

      cy.visit('#/profile');
      cy.wait('@load', { timeout: API_TIMEOUT });

      // The server refuses a longer type
      cy.get('[data-cy=profile-aircraft-add] [data-cy=aircraftType]').should('have.attr', 'maxlength', '20');

      cy.get('[data-cy=profile-aircraft-add]').within(() => {
        cy.get('[data-cy=immatriculation]').type(REGISTRATION);
        cy.get('[data-cy=aircraftType]').type('DR40');
        cy.get('[data-cy=mtow]').type('1000');
        cy.get('[data-cy=aircraftCategory]').click();
        cy.get('[data-cy=aircraftCategory-option-Flugzeug]').click();
        cy.get('[data-cy=profile-aircraft-add-button]').click();
      });

      cy.wait('@add', { timeout: API_TIMEOUT }).then(({ request, response }) => {
        expect(request.body).to.deep.equal({
          immatriculation: REGISTRATION,
          aircraftType: 'DR40',
          mtow: 1000,
          aircraftCategory: 'Flugzeug',
        });
        expect(response.statusCode).to.eq(200);
        expect(response.body.profile.aircrafts).to.deep.include({
          immatriculation: REGISTRATION,
          aircraftType: 'DR40',
          mtow: 1000,
          aircraftCategory: 'Flugzeug',
        });
      });

      const item = `[data-cy=profile-aircraft-${REGISTRATION}]`;
      cy.get(item).should('be.visible');

      cy.get(`${item} [data-cy=profile-aircraft-edit]`).click();
      cy.get(`${item} [data-cy=profile-aircraft-edit-form] [data-cy=aircraftType]`).clear().type('DR400');
      cy.get(`${item} [data-cy=profile-aircraft-save]`).click();

      cy.wait('@change', { timeout: API_TIMEOUT }).then(({ request, response }) => {
        expect(request.url).to.match(new RegExp(`/aircrafts/${REGISTRATION}$`));
        expect(response.statusCode).to.eq(200);
        const changed = response.body.profile.aircrafts
          .find(aircraft => aircraft.immatriculation === REGISTRATION);
        expect(changed).to.include({ aircraftType: 'DR400' });
      });

      cy.reload();
      cy.get(item).should('contain', 'DR400');

      cy.get(`${item} [data-cy=profile-aircraft-remove]`).click();
      cy.wait('@remove', { timeout: API_TIMEOUT }).its('response.statusCode').should('eq', 200);
      cy.get(item).should('not.exist');

      api('GET', 'users/me/profile').then(({ profile }) => {
        const registrations = (profile.aircrafts || []).map(aircraft => aircraft.immatriculation);
        expect(registrations).not.to.include(REGISTRATION);
      });
    });

    it('refuses direct database access to profiles, logins, passkeys and read access', () => {
      ['/profiles/foo', '/logins/foo', '/webauthnCredentials/foo', '/settings/readAccess/foo@example%2Ecom']
        .forEach(path => {
          cy.window().then(win =>
            win.firebase.getRef(path).once('value').then(
              () => {
                throw new Error(`The database allowed reading ${path}`);
              },
              e => expect(e.message).to.match(/permission/i)
            )
          );
        });

      cy.window().then(win =>
        win.firebase.getRef('/profiles/foo').update({ language: 'en' }).then(
          () => {
            throw new Error('The database allowed writing /profiles/foo');
          },
          e => expect(e.message).to.match(/permission/i)
        )
      );

      // Writes that would give foo rights: each is refused; should one go
      // through, it is removed again before the test fails
      // (the bridge of src/util/firebase.ts has update, no set)
      [
        ['/logins/foo', 'admin', true],
        ['/settings/readAccess', 'foo@example%2Ecom', true],
        ['/webauthnCredentials/foo', 'Y3lwcmVzcw', { publicKey: 'eA', counter: 0, createdAt: 1 }],
      ].forEach(([parent, key, value]) => {
        cy.window().then(win =>
          win.firebase.getRef(parent).update({ [key]: value }).then(
            () => win.firebase.getRef(`${parent}/${key}`).remove().then(() => {
              throw new Error(`The database allowed writing ${parent}/${key}`);
            }),
            e => expect(e.message).to.match(/permission/i)
          )
        );
      });
    });

    it('serves the session and passkeys of the login', () => {
      api('GET', 'users/me/session').then(({ session }) => {
        expect(session.admin).to.eq(false);
        expect(session.readAccess).to.eq(false);
        expect(Object.keys(session).sort()).to.deep.equal(
          ['admin', 'hintsDismissable', 'links', 'movementDetectionVisible', 'readAccess']);
        Object.values(session).forEach(flag => expect(flag).to.be.a('boolean'));
      });

      api('GET', 'users/me/passkeys').its('passkeys').should('be.an', 'array');
    });

    it('saves the language choice to the profile', () => {
      cy.intercept('PATCH', '**/api/users/me/profile').as('language');
      cy.visit('#/profile');

      cy.get('button[aria-label=English]:visible').first().click();
      cy.wait('@language', { timeout: API_TIMEOUT }).then(({ request, response }) => {
        expect(request.body).to.deep.equal({ language: 'en' });
        expect(response.statusCode).to.eq(200);
        expect(response.body.profile.language).to.eq('en');
      });
      // The choice is stored, not only in the browser
      api('GET', 'users/me/profile').its('profile.language').should('eq', 'en');

      cy.get('button[aria-label=Deutsch]:visible').first().click();
      cy.wait('@language', { timeout: API_TIMEOUT }).its('request.body').should('deep.equal', { language: 'de' });
      api('GET', 'users/me/profile').its('profile.language').should('eq', 'de');
    });
  });
});
