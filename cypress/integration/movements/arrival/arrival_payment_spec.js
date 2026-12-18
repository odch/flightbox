// The landing fee is paid through the app API (GET/POST
// /api/app/movements/arrivals/<key>/payment and, for terminal and online
// payments, GET .../payment/<id> and POST .../payment/<id>/cancel); the
// browser no longer reads or writes /card-payments, and the payment method
// of an arrival is the server's.
//
// What cypress-testing can show: the options of the API (paymentMethods
// ["cash"] there), recording the only one, the refusals of direct database
// access (admins included) and the answers for unknown payment ids. What it
// cannot: no Stripe and no terminal are configured, and no client can
// create a card payment, so the terminal and checkout flows run against
// stubbed API answers, and another user's payment id cannot be created
// (shared access: every user may pay every arrival there). Those are
// covered by functions/movements/http/arrivalPaymentRoutes.spec.js and
// test/rules/movementApiPayment.rules.js.
const API_URL = 'https://europe-west1-cypress-testing.cloudfunctions.net/api';
const PAYMENT = '**/api/app/movements/arrivals/*/payment';
const STATUS = '**/api/app/movements/arrivals/*/payment/*';
const CANCEL = '**/api/app/movements/arrivals/*/payment/*/cancel';
const UNKNOWN_ID = '-Ncypress00000000001';
const CARD_ID = '-Ncypress00000000002';
const CHECKOUT_ID = '-Ncypress00000000003';
const PERMISSION_DENIED = /permission[_ ]denied/i;

const apiStatus = (win, method, path) =>
  win.firebase.apiRequest(method, path).then(() => 200, e => e.status);
const apiRefusal = (win, method, path, body) =>
  win.firebase.apiRequest(method, path, body).then(
    () => ({ status: 200, reason: null }),
    e => ({ status: e.status, reason: e.reason }));
// What the database answers a direct access: 'allowed' or its refusal
const databaseAnswer = promise => promise.then(() => 'allowed', e => e.code || e.message);

// Each test starts on a blank page (Cypress test isolation)
const signIn = () => {
  cy.visit('#/');
  cy.login();
};

describe('movements', () => {
  describe('arrival payment through the API', () => {
    let key;
    let key2;

    const ARRIVAL = {
      immatriculation: 'DEXYZ',
      dateTime: new Date().toISOString(),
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
      location: 'LSZR',
      landingFeeSingle: 30,
      landingFeeTotal: 30,
      feeTotalNet: 27.85,
      feeVat: 2.15,
      feeRoundingDifference: 0,
      feeTotalGross: 30,
    };

    const arrivalPath = k => `app/movements/arrivals/${k}`;
    const paymentPath = k => `${arrivalPath(k)}/payment`;
    const storedPaymentMethod = k =>
      cy.window().then(win => win.firebase.apiRequest('GET', arrivalPath(k)).then(({ movement }) => movement.paymentMethod));

    // The payment page of the arrival with the API's answers stubbed
    const stubbedPaymentPage = ({ payment, choose, statuses = [] }) => {
      cy.intercept('GET', PAYMENT, { statusCode: 200, body: payment }).as('load');
      if (choose) {
        cy.intercept('POST', PAYMENT, { statusCode: 200, body: choose }).as('choose');
      }
      // The most recent matching intercept answers first: the last status
      // stays, each earlier one answers once, in order.
      statuses.slice().reverse().forEach((body, reversedIndex) => {
        const last = reversedIndex === 0;
        cy.intercept({ method: 'GET', url: STATUS, ...(last ? {} : { times: 1 }) }, { statusCode: 200, body });
      });
      cy.visit(`#/arrival/${key2}/payment`);
      cy.wait('@load');
    };

    before(() => {
      signIn();
      // The deployed functions of cypress-testing have the movement routes
      // in both runs (CYPRESS_TESTING_SETUP.md, "Movement writes via the API")
      cy.window().then(win => win.firebase.apiRequest('POST', 'app/movements/arrivals', ARRIVAL).then(body => {
        key = body.key;
      }));
      cy.window().then(win => win.firebase.apiRequest('POST', 'app/movements/arrivals', ARRIVAL).then(body => {
        key2 = body.key;
      }));
    });

    beforeEach(() => {
      signIn();
    });

    after(() => {
      signIn();
      [key, key2].filter(Boolean).forEach(k => {
        // 204 maps to 200; 404 when a test removed it already
        cy.window().then(win => apiStatus(win, 'DELETE', arrivalPath(k))).should('be.oneOf', [200, 404]);
      });
      cy.logout();
    });

    it('offers the API\'s options and records the only one through the API', () => {
      cy.intercept('GET', PAYMENT).as('load');
      cy.intercept('POST', PAYMENT).as('choose');
      cy.visit(`#/arrival/${key}/payment`);

      cy.wait('@load').then(({ request, response }) => {
        expect(request.headers.authorization).to.match(/^Bearer /);
        expect(response.statusCode).to.equal(200);
        expect(response.body).to.deep.equal({
          due: true, amount: 30, currency: 'CHF', options: [{ method: 'cash' }], state: 'open',
        });
      });
      cy.wait('@choose').then(({ request, response }) => {
        expect(request.headers.authorization).to.match(/^Bearer /);
        expect(request.body).to.deep.equal({ method: 'cash' });
        expect(response.body).to.deep.equal({ method: 'cash' });
      });

      cy.get('[data-cy=payment-completed]').should('have.attr', 'data-method', 'cash');
      cy.get('[data-cy=finish-button]').should('be.visible');
      storedPaymentMethod(key).should('deep.equal', { method: 'cash' });
      // The page chose once; counted before the spec's own request below,
      // which goes through the same intercept.
      cy.get('@choose.all').should('have.length', 1);

      cy.window()
        .then(win => apiRefusal(win, 'POST', paymentPath(key), { method: 'cash' }))
        .should('deep.equal', { status: 409, reason: 'already-paid' });
    });

    it('keeps the recorded payment method for the server', () => {
      // Its own precondition: cash recorded through the API (already-paid
      // when the test before recorded it).
      cy.window()
        .then(win => apiRefusal(win, 'POST', paymentPath(key), { method: 'cash' }))
        .should(answer => expect([200, 409]).to.include(answer.status));
      storedPaymentMethod(key).should('deep.equal', { method: 'cash' });

      const methodRef = win => win.firebase.getRef(`/arrivals/${key}/paymentMethod`);
      const directWrites = [
        win => methodRef(win).update({ status: 'completed' }),
        win => methodRef(win).remove(),
        win => win.firebase.getRef(`/arrivals/${key}`).update({ paymentMethod: { method: 'invoice', invoiceRecipientName: 'X' } }),
      ];
      directWrites.forEach(write => {
        cy.window().then(win => databaseAnswer(write(win))).should('match', PERMISSION_DENIED);
        storedPaymentMethod(key).should('deep.equal', { method: 'cash' });
      });

      cy.window()
        .then(win => apiRefusal(win, 'PATCH', arrivalPath(key), { paymentMethod: { method: 'cash', status: 'completed' } }))
        .should('deep.equal', { status: 400, reason: 'validation-failed' });
      storedPaymentMethod(key).should('deep.equal', { method: 'cash' });

      // An edit through the wizard no longer sends the payment method
      cy.viewport(1400, 900);
      cy.visit('#/movements');
      cy.get(`[data-id="${key}"]`).should('exist');
      cy.get(`[data-id="${key}"]`).find('.immatriculation').click();
      cy.get('[data-cy=action-edit]').first().click();
      cy.hash().should('include', `/arrival/${key}`);
      cy.get('[data-cy=next-button]').click();
      cy.get('[data-cy=next-button]').click();
      cy.get('[data-cy=next-button]').click();
      cy.get('[data-cy=next-button]').click();
      cy.get('[data-cy=location-confirmation-dialog-confirm], [data-cy=remarks]', { timeout: 8000 })
        .then($els => {
          if ($els.filter('[data-cy=location-confirmation-dialog-confirm]').length > 0) {
            cy.get('[data-cy=location-confirmation-dialog-confirm]').click();
          }
        });
      cy.get('[data-cy=remarks]').clear().type('Nach der Zahlung korrigiert');
      cy.get('[data-cy=next-button]').click();
      cy.get('[data-cy=finish-button]', { timeout: 20000 }).should('be.visible');

      cy.window().then(win => win.firebase.apiRequest('GET', arrivalPath(key)).then(({ movement }) => {
        expect(movement.remarks).to.equal('Nach der Zahlung korrigiert');
        expect(movement.paymentMethod).to.deep.equal({ method: 'cash' });
      }));
    });

    it('shows the server\'s amount', () => {
      stubbedPaymentPage({
        payment: { due: true, amount: 42.5, currency: 'CHF', options: [{ method: 'cash' }, { method: 'card' }], state: 'open' },
      });
      cy.get('[data-cy=payment-amount]').should('contain', '42.50');
    });

    it('refuses direct reads and writes of /card-payments', () => {
      const attempts = [
        win => win.firebase.getRef('/card-payments').once('value'),
        win => win.firebase.getRef('/card-payments').push({ amount: 3000, currency: 'CHF', arrivalReference: key, status: 'pending' }),
        win => win.firebase.getRef(`/card-payments/${UNKNOWN_ID}`).update({ status: 'cancelled' }),
      ];
      attempts.forEach(attempt => {
        cy.window().then(win => databaseAnswer(attempt(win))).should('match', PERMISSION_DENIED);
      });

      cy.logout();
      cy.loginAdmin();
      attempts.forEach(attempt => {
        cy.window().then(win => databaseAnswer(attempt(win))).should('match', PERMISSION_DENIED);
      });
    });

    // An unknown id and another user's id get the same answer by design;
    // another user's id cannot be created here (no client writes
    // /card-payments, no terminal or checkout is configured).
    it('answers 404 for an unknown payment id', () => {
      const notFound = { status: 404, reason: 'not-found' };
      cy.window().then(win => apiRefusal(win, 'GET', `${paymentPath(key)}/${UNKNOWN_ID}`)).should('deep.equal', notFound);
      cy.window().then(win => apiRefusal(win, 'POST', `${paymentPath(key)}/${UNKNOWN_ID}/cancel`)).should('deep.equal', notFound);
      cy.window().then(win => apiRefusal(win, 'GET', `${paymentPath(key)}/abc`)).should('deep.equal', notFound);
      cy.window().then(win => apiRefusal(win, 'GET', `${paymentPath('-Ncypressunknownkey01')}/${UNKNOWN_ID}`))
        .should('deep.equal', notFound);

      [
        ['GET', `${paymentPath(key)}/${UNKNOWN_ID}`],
        ['POST', `${paymentPath(key)}/${UNKNOWN_ID}/cancel`],
        ['GET', paymentPath(key)],
      ].forEach(([method, path]) => {
        cy.request({ method, url: `${API_URL}/${path}`, failOnStatusCode: false }).then(response => {
          expect(response.status).to.equal(401);
          expect(response.body.error.code).to.equal('unauthenticated');
        });
      });
    });

    it('runs a terminal payment to success (stubbed API)', () => {
      stubbedPaymentPage({
        payment: { due: true, amount: 30, currency: 'CHF', options: [{ method: 'card' }, { method: 'cash' }], state: 'open' },
        choose: { method: 'card', paymentId: CARD_ID },
        statuses: [{ status: 'pending', method: 'card' }, { status: 'success', method: 'card' }],
      });
      // Defined last, so it sees each status request before the stubs
      // answer it; it answers nothing itself.
      cy.intercept('GET', STATUS).as('status');

      cy.get('[data-cy=payment-method-0]').click();
      cy.get('[data-cy=next-button]').click();
      cy.wait('@choose').its('request.body').should('deep.equal', { method: 'card' });
      cy.wait('@status').then(({ request }) => {
        expect(request.url).to.match(new RegExp(`/${key2}/payment/${CARD_ID}$`));
        expect(request.headers.authorization).to.match(/^Bearer /);
      });
      cy.get('[data-cy=payment-cancel]').should('be.visible');
      cy.get('[data-cy=payment-completed]', { timeout: 10000 }).should('have.attr', 'data-method', 'card');
    });

    it('shows the failure and offers the options again (stubbed)', () => {
      stubbedPaymentPage({
        payment: { due: true, amount: 30, currency: 'CHF', options: [{ method: 'card' }, { method: 'cash' }], state: 'open' },
        choose: { method: 'card', paymentId: CARD_ID },
        statuses: [{ status: 'failure', method: 'card' }],
      });

      cy.get('[data-cy=payment-method-0]').click();
      cy.get('[data-cy=next-button]').click();
      cy.get('[data-cy=payment-notice]', { timeout: 10000 }).should('have.attr', 'data-notice', 'failure');
      cy.get('[data-cy=payment-method-0]').should('be.visible');
    });

    it('cancels a running terminal payment (stubbed)', () => {
      stubbedPaymentPage({
        payment: { due: true, amount: 30, currency: 'CHF', options: [{ method: 'card' }, { method: 'cash' }], state: 'open' },
        choose: { method: 'card', paymentId: CARD_ID },
        statuses: [{ status: 'pending', method: 'card' }],
      });
      cy.intercept('POST', CANCEL, { statusCode: 200, body: { status: 'cancelled', method: 'card' } }).as('cancel');

      cy.get('[data-cy=payment-method-0]').click();
      cy.get('[data-cy=next-button]').click();
      cy.get('[data-cy=payment-cancel]').should('be.visible').click();
      cy.wait('@cancel').then(({ request }) => {
        expect(request.url).to.match(new RegExp(`/${CARD_ID}/cancel$`));
        expect(request.headers.authorization).to.match(/^Bearer /);
      });
      cy.get('[data-cy=payment-method-0]').should('be.visible');
      cy.get('[data-cy=payment-notice]').should('not.exist');
    });

    it('keeps a terminal payment in view when its cancel fails (stubbed)', () => {
      stubbedPaymentPage({
        payment: { due: true, amount: 30, currency: 'CHF', options: [{ method: 'card' }, { method: 'cash' }], state: 'open' },
        choose: { method: 'card', paymentId: CARD_ID },
        statuses: [{ status: 'pending', method: 'card' }],
      });
      // The most recent matching intercept answers first: the first cancel
      // fails, the second one is answered.
      cy.intercept('POST', CANCEL, { statusCode: 200, body: { status: 'cancelled', method: 'card' } }).as('cancel');
      cy.intercept({ method: 'POST', url: CANCEL, times: 1 }, { statusCode: 500, body: { error: { code: 'internal' } } });

      cy.get('[data-cy=payment-method-0]').click();
      cy.get('[data-cy=next-button]').click();
      cy.get('[data-cy=payment-cancel]').should('be.visible').click();
      cy.get('[data-cy=payment-notice]').should('have.attr', 'data-notice', 'cancelFailed');
      cy.get('[data-cy=payment-cancel]').should('be.visible');
      cy.get('[data-cy=payment-method-0]').should('not.exist');

      cy.get('[data-cy=payment-cancel]').click();
      cy.wait('@cancel');
      cy.get('[data-cy=payment-method-0]').should('be.visible');
      cy.get('[data-cy=payment-notice]').should('not.exist');
    });

    it('never follows an unsafe checkout URL (stubbed)', () => {
      cy.location('origin').then(origin => {
        stubbedPaymentPage({
          payment: { due: true, amount: 30, currency: 'CHF', options: [{ method: 'checkout' }, { method: 'cash' }], state: 'open' },
          choose: { method: 'checkout', checkoutUrl: 'http://evil.example.com/', paymentId: CHECKOUT_ID },
          statuses: [{ status: 'failure', method: 'checkout' }],
        });

        cy.get('[data-cy=payment-method-0]').click();
        cy.get('[data-cy=next-button]').click();
        cy.get('[data-cy=payment-notice]', { timeout: 10000 }).should('have.attr', 'data-notice', 'failure');
        cy.location('origin').should('equal', origin);
      });
    });
  });
});
