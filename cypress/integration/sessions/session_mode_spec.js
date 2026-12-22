// Session mode (firebaseAuth: false, FA4/FA5) end to end: the app signs in
// with the instance's own sessions (functions/sessions) and never with
// Firebase Authentication. Only the session run (cy:test:sessions, the
// project cypress-sessions on the emulators) has such sessions; the
// Firebase runs show these specs as pending with the reason.
//
// - A sign-in answers a session; the app asks the server who it is
//   (GET /users/me/session, which also gives the admin flag) and keeps
//   it: a personal session in localStorage, a guest's in sessionStorage.
//   The app's requests carry it as the bearer.
// - Signing out ends it at the server (POST /auth/session/sign-out): the
//   old token gets 401 afterwards.
// - A 401 to the app, on its check of the kept session at a reload or to
//   any request of its own, signs the app out.
// - A guest may not delete (403 shared-session).
// - No request ever goes to Firebase Authentication (Identity Toolkit,
//   the Secure Token API) or to firebaseapp.com.
//
// The session tokens are never logged: assertions about them compare in
// code and log only the outcome, and the requests that carry one are not
// logged (log: false).
import { describeInMode, functionsUrl, PILOT_EMAIL, ADMIN_EMAIL } from '../../support/runConfig';
import { emailKey } from '../../../functions/settings/domain/emailKey';

// Where src/util/sessionAuthClient.ts keeps the session
const SESSION_KEY = 'flightbox_session';
const FIREBASE_AUTH_HOSTS = /identitytoolkit\.googleapis\.com|securetoken\.googleapis\.com|firebaseapp\.com|firebaseinstallations\.googleapis\.com/;
const API_TIMEOUT = 20000;

const keptIn = (storage) => {
  const value = storage.getItem(SESSION_KEY);
  return value === null ? null : JSON.parse(value);
};

const hasToken = kept => kept !== null && typeof kept.token === 'string' && kept.token.length > 0;

// The kept session of the page, checked to be there
const keptSession = (storageName) =>
  cy.window().then(win => {
    const kept = keptIn(win[storageName]);
    expect(hasToken(kept), `a session token in ${storageName}`).to.equal(true);
    return kept;
  });

// A request of the app API with `token` as the bearer, not logged; yields
// the status
const statusWith = (token, method, path) =>
  cy.request({
    method,
    url: functionsUrl(`api/${path}`),
    headers: { Authorization: `Bearer ${token}` },
    failOnStatusCode: false,
    log: false,
  }).then(response => {
    Cypress.log({ name: 'api', message: `${method} ${path} with the old session: ${response.status}` });
    return response.status;
  });

// Ends a session at the server behind the app's back, not logged. The
// status is checked here, not by cy.request: its failure on a status
// would list the request headers, i.e. the token.
const endAtServer = token =>
  cy.request({
    method: 'POST',
    url: functionsUrl('api/auth/session/sign-out'),
    headers: { Authorization: `Bearer ${token}` },
    failOnStatusCode: false,
    log: false,
  }).then(response => {
    Cypress.log({ name: 'api', message: `sign-out: ${response.status}` });
    expect(response.status, 'the status of the sign-out').to.equal(204);
  });

const sessionFlags = () =>
  cy.window().then({ timeout: API_TIMEOUT }, win => win.firebase.apiRequest('GET', 'users/me/session'));

describeInMode('session', 'only the session run has instance sessions (firebaseAuth: false)', 'sessions', () => {
  describe('session mode', () => {
    let firebaseAuthRequests;

    beforeEach(() => {
      firebaseAuthRequests = [];
      cy.intercept({ url: FIREBASE_AUTH_HOSTS }, req => {
        firebaseAuthRequests.push(`${req.method} ${new URL(req.url).hostname}`);
        req.reply({ statusCode: 418, body: {} });
      });
      cy.visit('#/');
    });

    afterEach(() => {
      cy.then(() => expect(firebaseAuthRequests, 'requests to Firebase Authentication').to.deep.equal([]));
    });

    it('signs the pilot in with a session kept in localStorage', () => {
      cy.intercept('GET', '**/api/users/me/session').as('identity');

      cy.login();

      cy.get('[data-cy=login-info]').contains(PILOT_EMAIL);
      keptSession('localStorage').then(kept => {
        expect(kept.user).to.deep.equal({
          uid: emailKey(PILOT_EMAIL),
          email: PILOT_EMAIL,
          emailVerified: true,
          kind: 'personal',
        });
        cy.window().then(win => expect(keptIn(win.sessionStorage), 'a session in sessionStorage').to.equal(null));
        // The app asked who it is with the session as the bearer
        cy.wait('@identity', { timeout: API_TIMEOUT }).then(({ request, response }) => {
          expect(request.headers.authorization === `Bearer ${kept.token}`, 'the session token as the bearer')
            .to.equal(true);
          expect(response.statusCode).to.equal(200);
        });
      });
      sessionFlags().its('session.admin').should('equal', false);
      cy.get('[data-cy=admin]').should('not.exist');
    });

    it('takes the admin flag from GET /users/me/session', () => {
      cy.loginAdmin();

      cy.get('[data-cy=login-info]').contains(ADMIN_EMAIL);
      sessionFlags().its('session.admin').should('equal', true);
      cy.get('[data-cy=admin]').click();
      cy.hash().should('eq', '#/admin');
    });

    it('creates no storage of Firebase Authentication', () => {
      cy.login();
      cy.get('[data-cy=login-info]').contains(PILOT_EMAIL);

      cy.window().then(win => (win.indexedDB.databases ? win.indexedDB.databases() : Promise.resolve([])))
        .then(databases => {
          expect(databases.map(({ name }) => name)).not.to.include('firebaseLocalStorageDb');
        });
    });

    it('refuses the static login of the auth function', () => {
      cy.request({
        method: 'POST',
        url: functionsUrl('auth'),
        body: { mode: 'static', username: 'foo', password: 'bar' },
        failOnStatusCode: false,
      }).then(response => {
        expect(response.status).to.be.within(400, 499);
        expect(response.body).not.to.have.property('token');
        expect(response.body).not.to.have.property('sessionToken');
      });
    });

    it('ends the session at the server on logout, so the old token gets 401', () => {
      cy.intercept('POST', '**/api/auth/session/sign-out').as('signOut');
      cy.login();
      cy.get('[data-cy=login-info]').contains(PILOT_EMAIL);
      statusFor200();

      keptSession('localStorage').then(kept => {
        cy.get('[data-cy=login-info]').click();
        cy.get('[data-cy=logout]').click();

        cy.wait('@signOut', { timeout: API_TIMEOUT }).then(({ request, response }) => {
          expect(request.headers.authorization === `Bearer ${kept.token}`, 'the session signed out')
            .to.equal(true);
          expect(response.statusCode).to.equal(204);
        });
        cy.expectLoginPage();
        cy.window().then(win => expect(keptIn(win.localStorage), 'the kept session').to.equal(null));

        statusWith(kept.token, 'GET', 'users/me/session').should('equal', 401);
        statusWith(kept.token, 'GET', 'app/movements/version').should('equal', 401);
      });
    });

    it('signs the app out when its kept session gets 401 at a reload', () => {
      cy.login();
      cy.get('[data-cy=login-info]').contains(PILOT_EMAIL);

      keptSession('localStorage').then(kept => endAtServer(kept.token));
      cy.reload();

      cy.expectLoginPage();
      cy.get('[data-cy=login-info]').should('not.exist');
      cy.window().then(win => expect(keptIn(win.localStorage), 'the kept session').to.equal(null));
    });

    it('signs the app out when one of its own requests gets 401', () => {
      cy.login();
      cy.get('[data-cy=login-info]').contains(PILOT_EMAIL);

      keptSession('localStorage').then(kept => endAtServer(kept.token));
      // No reload: the movement list asks the API with the ended session
      cy.intercept('GET', '**/api/app/movements/list*').as('list');
      cy.visit('#/movements');
      cy.wait('@list', { timeout: API_TIMEOUT }).its('response.statusCode').should('equal', 401);

      cy.visit('#/');
      cy.expectLoginPage();
      cy.window().then(win => expect(keptIn(win.localStorage), 'the kept session').to.equal(null));
    });

    describe('the guest', () => {
      let guestToken;
      let departureKey;

      const departure = () => ({
        immatriculation: 'HBKOF',
        dateTime: new Date().toISOString(),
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
      });

      beforeEach(() => {
        cy.loginAdmin();
        // Seeded on the emulator (tasks/cypressSessions/seed.js): never
        // missing in this run
        cy.window().then({ timeout: API_TIMEOUT }, win => win.firebase.loadSetting('guest-access-token'))
          .then(token => {
            expect(typeof token === 'string' && token.length > 0, 'the seeded guest access token').to.equal(true);
            guestToken = token;
          });
        cy.createMovement('departure', departure()).then(({ key }) => {
          departureKey = key;
        });
        cy.logout();
      });

      afterEach(() => {
        cy.logout();
        cy.loginAdmin();
        cy.removeMovement('departure', departureKey);
        cy.logout();
      });

      it('keeps its shared session in sessionStorage only', () => {
        cy.then(() => cy.loginGuest(guestToken));

        cy.get('[data-cy=login-info]').should('be.visible');
        keptSession('sessionStorage').then(kept => {
          expect(kept.user).to.include({ uid: 'guest', email: null, kind: 'guest' });
        });
        cy.window().then(win => expect(keptIn(win.localStorage), 'a session in localStorage').to.equal(null));
      });

      it('cannot delete a movement (403 shared-session)', () => {
        cy.then(() => cy.loginGuest(guestToken));

        cy.window()
          .then({ timeout: API_TIMEOUT }, win => win.firebase.apiRequest('DELETE', `app/movements/departures/${departureKey}`)
            .then(() => ({ status: 200, reason: null }), e => ({ status: e.status, reason: e.reason })))
          .should('deep.equal', { status: 403, reason: 'shared-session' });

        cy.logout();
        cy.loginAdmin();
        cy.readMovement('departure', departureKey).should('not.equal', null);
      });
    });
  });
});

// The fresh session works before the logout ends it
function statusFor200() {
  keptSession('localStorage').then(kept => statusWith(kept.token, 'GET', 'users/me/session').should('equal', 200));
}
