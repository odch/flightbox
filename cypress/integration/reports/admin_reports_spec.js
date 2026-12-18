// The reports of the admin export tab read their data through the app API
// (GET /api/reports/...), admins only. The airstat CSV and the twelve months
// of the yearly summary come as CSV from the server's airstat engine; the
// other files are built in the browser. cypress-testing: ICAO LSXX, runways
// 36/18, shared access,
// paymentMethods ["cash"] (the invoices form is hidden there, so its data
// is checked through the API alone), no member management.
// The movements are seeded directly in /departures and /arrivals (an admin
// may still write those nodes, but not their paymentMethod: the cash
// payment is recorded through the payment API) and removed again after
// the last test; once clients can no longer write them, the seeding and
// the removal must move to the test-only seeding of the movements.
const AUTH_URL = 'https://europe-west1-cypress-testing.cloudfunctions.net/auth';
const API_URL = 'https://europe-west1-cypress-testing.cloudfunctions.net/api';

// The 1st of last month, as the forms preselect it
const now = new Date();
const MONTH_START = new Date(now.getFullYear(), now.getMonth() - 1, 1);
const YEAR = MONTH_START.getFullYear();
const MONTH = MONTH_START.getMonth() + 1;
const MM = String(MONTH).padStart(2, '0');
const MMYYYY = `${MM}${YEAR}`;
const LAST_DAY = String(new Date(YEAR, MONTH, 0).getDate()).padStart(2, '0');
const LANDINGS_FILE = `cypress/downloads/landings_${YEAR}-${MM}-01_${YEAR}-${MM}-${LAST_DAY}.csv`;
const MONTH_QUERY = `year=${YEAR}&month=${MONTH}`;

const AIRSTAT_HEADER = 'ARP,TYPMO,ACREG,TYPTR,NUMMO,ORIDE,PAX,DATMO,TIMMO,PIMO,TYPPI,DIRDE,CID,CDT,CDM';
// The query of the airstat CSV as the forms send it (the comma unless the
// admin picks the semicolon)
const airstatQuery = internal => ({year: String(YEAR), month: String(MONTH), internal: String(internal),
  delimiter: 'comma'});
// Never in the airstat CSV without the internal columns
const PERSONAL_VALUES = ['Reportpilot', 'report-pilot@example.com', 'Cashpilot', 'cash-pilot@example.com'];
// Never in any airstat CSV, not even with the internal columns: the report
// does not print them
const NEVER_PRINTED_VALUES = ['Report,', 'Cash,', 'DR40'];
const LANDING_KEYS = ['key', 'immatriculation', 'mtow', 'landingCount'];
const INVOICE_KEYS = ['key', 'dateTime', 'immatriculation', 'mtow', 'firstname', 'lastname', 'email',
  'flightType', 'feeTotalNet', 'feeVat', 'feeRoundingDifference', 'feeTotalGross', 'landingFeeTotal',
  'paymentMethod'];
const BEARER = /^Bearer \S+$/;
// The three routes, the airstat one with and without the personal columns
const REPORT_PATHS = [
  `reports/airstat?${MONTH_QUERY}&internal=false&delimiter=comma`,
  `reports/airstat?${MONTH_QUERY}&internal=true&delimiter=comma`,
  `reports/landings/arrivals?${MONTH_QUERY}`,
  `reports/invoices/arrivals?${MONTH_QUERY}`,
];

// The airstat CSV of the server: a download of the engine's file, never
// cached
const expectAirstatCsv = (response, fileName) => {
  expect(response.statusCode).to.equal(200);
  expect(response.headers['cache-control']).to.equal('no-store');
  expect(response.headers['content-type']).to.equal('text/csv; charset=utf-8');
  expect(response.headers['content-disposition']).to.equal(`attachment; filename="${fileName}"`);
  expect(response.body).to.be.a('string');
  return response.body;
};

// On the 15th of last month (runner local time, well inside the Zurich month)
const at = (hours, minutes) => new Date(YEAR, MONTH - 1, 15, hours, minutes, 0, 0);
const stamp = date => ({dateTime: date.toISOString(), negativeTimestamp: -date.getTime()});
const REPORT_PILOT = {firstname: 'Report', lastname: 'Reportpilot', email: 'report-pilot@example.com'};
const aircraft = immatriculation => ({
  immatriculation, aircraftType: 'DR40', mtow: 1000, aircraftCategory: 'Flugzeug',
});
const departure = {
  ...aircraft('HBREP'), ...stamp(at(12, 0)), ...REPORT_PILOT, flightType: 'private',
  departureRoute: 'west', runway: '36', duration: '01:00', location: 'LSZR',
};
// Not paid: no paymentMethod
const arrival = {
  ...aircraft('HBREP'), ...stamp(at(12, 30)), ...REPORT_PILOT, flightType: 'private',
  arrivalRoute: 'west', runway: '36', landingCount: 1, location: 'LSZR',
};
// Paid in cash: seeded with its fee, the method then recorded through the
// payment API (no client may write paymentMethod, admins included)
const cashArrival = {
  ...aircraft('HBCSH'), ...stamp(at(13, 0)), firstname: 'Cash', lastname: 'Cashpilot',
  email: 'cash-pilot@example.com', flightType: 'private', arrivalRoute: 'west', runway: '36',
  landingCount: 1, location: 'LSZR', landingFeeSingle: 30, landingFeeTotal: 30, feeTotalNet: 27.85,
  feeVat: 2.15, feeRoundingDifference: 0, feeTotalGross: 30,
};

const apiRefusal = (win, method, path) =>
  win.firebase.apiRequest(method, path).then(
    () => ({status: 200, reason: null}),
    e => ({status: e.status, reason: e.reason}));

// Each test starts on a blank page (Cypress test isolation)
const signInAsAdmin = () => {
  cy.visit('#/');
  cy.loginAdmin();
};

const openExportTab = () => {
  cy.visit('#/admin?tab=export');
};

// Every report route answers the signed-in caller 403 admin-required
const expectAllRefused = () => {
  REPORT_PATHS.forEach(path => {
    cy.window().then(win => apiRefusal(win, 'GET', path))
      .should('deep.equal', {status: 403, reason: 'admin-required'});
  });
};

const expectOnlyKeys = (entries, allowed) => {
  entries.forEach(entry => {
    Object.keys(entry).forEach(key => expect(allowed, `field ${key}`).to.include(key));
  });
};

describe('reports', () => {
  describe('admin reports through the API', () => {
    const keys = {};
    // The seeded movements, removed again after the last test
    const created = [];
    let guestToken = null;

    const seed = (list, name, movement) => {
      cy.window().then(win =>
        win.firebase.getRef(`/${list}`).push(movement).then(ref => {
          keys[name] = ref.key;
          created.push(`/${list}/${ref.key}`);
        })
      );
    };

    before(() => {
      signInAsAdmin();
      // Read only, never written or rotated: the token is the shared
      // project's, and a rotation revokes the guest sessions there.
      cy.window().then(win =>
        win.firebase.loadSetting('guest-access-token').then(token => {
          guestToken = token || null;
        })
      );
      seed('departures', 'departure', departure);
      seed('arrivals', 'arrival', arrival);
      seed('arrivals', 'cashArrival', cashArrival);
      // The lock date is cleared before every spec (support/e2e.js), so
      // last month's arrival may still be paid.
      cy.window().then(win =>
        win.firebase.apiRequest('POST', `app/movements/arrivals/${keys.cashArrival}/payment`, {method: 'cash'})
      ).should('deep.equal', {method: 'cash'});
    });

    beforeEach(() => {
      signInAsAdmin();
    });

    // The project is shared: the movements must not pile up in last month
    // or show up in the movement list and other specs
    after(() => {
      signInAsAdmin();
      cy.window().then(win =>
        Promise.all(created.map(path => win.firebase.getRef(path).remove()))
      );
      cy.window().then(win =>
        win.firebase.apiRequest('GET', `reports/landings/arrivals?${MONTH_QUERY}`).then(({arrivals}) => {
          const listed = arrivals.map(entry => entry.key);
          expect(listed).not.to.include(keys.arrival);
          expect(listed).not.to.include(keys.cashArrival);
        })
      );
      cy.logout();
    });

    it('downloads the airstat CSV of the server without personal data', () => {
      cy.intercept('GET', '**/api/reports/airstat*').as('airstat');
      openExportTab();

      cy.get('[data-cy=airstat-report]').within(() => {
        cy.get('[data-cy=report-download]').click();
      });

      cy.wait('@airstat').then(({request, response}) => {
        expect(request.headers.authorization).to.match(BEARER);
        expect(new URL(request.url).pathname).to.match(/\/api\/reports\/airstat$/);
        expect(Object.fromEntries(new URL(request.url).searchParams)).to.deep.equal(airstatQuery(false));
        const served = expectAirstatCsv(response, `ARP_LSXX_${MMYYYY}.csv`);
        expect(served.startsWith(`${AIRSTAT_HEADER}\n`)).to.equal(true);
        expect(served).to.contain(',HBREP,');
        expect(served).to.contain(',HBCSH,');
        PERSONAL_VALUES.forEach(value => expect(served).not.to.contain(value));

        cy.readFile(`cypress/downloads/ARP_LSXX_${MMYYYY}.csv`, {timeout: 15000}).should('equal', served);
      });
      cy.get('[data-cy=airstat-report]').within(() => {
        cy.get('[data-cy=report-error]').should('not.exist');
        cy.get('[data-cy=report-download]').should('not.be.disabled');
      });
    });

    it('adds the personal columns only to the internal report', () => {
      cy.intercept('GET', '**/api/reports/airstat*').as('airstat');
      openExportTab();

      cy.get('[data-cy=airstat-report]').within(() => {
        cy.get('[data-cy=report-internal]').check();
        cy.get('[data-cy=report-download]').click();
      });

      cy.wait('@airstat').then(({request, response}) => {
        expect(request.headers.authorization).to.match(BEARER);
        expect(Object.fromEntries(new URL(request.url).searchParams)).to.deep.equal(airstatQuery(true));
        const served = expectAirstatCsv(response, `ARP_LSXX_${MMYYYY}_internal.csv`);
        expect(served.split('\n')[0]).to.contain(',LASTNAME,EMAIL,');
        expect(served).to.contain('Reportpilot');
        expect(served).to.contain('report-pilot@example.com');
        // Only the printed personal fields, never the others
        NEVER_PRINTED_VALUES.forEach(value => expect(served).not.to.contain(value));

        // Remarks of other specs' movements may hold a '#', where the
        // download of a data URL ends: the file is compared up to the seed
        cy.readFile(`cypress/downloads/ARP_LSXX_${MMYYYY}_internal.csv`, {timeout: 15000}).then(csv => {
          expect(csv.split('\n')[0]).to.equal(served.split('\n')[0]);
          expect(csv).to.contain('Reportpilot');
        });
      });
    });

    it('tells which movements the airstat CSV cannot render', () => {
      cy.intercept('GET', '**/api/reports/airstat*', {
        statusCode: 422,
        body: {
          error: {
            code: 'unprocessable-entity',
            message: 'Some movements of this month cannot be reported. Correct them and try again.',
            details: {
              reason: 'invalid-movement-data',
              problems: [{code: 'unknown_flight_type', list: 'arrivals', reference: 'AODD', value: 'bogus'}],
            },
          },
        },
      }).as('airstatInvalid');
      openExportTab();

      cy.get('[data-cy=airstat-report]').within(() => {
        cy.get('[data-cy=report-download]').click();
      });
      cy.wait('@airstatInvalid');

      cy.get('[data-cy=airstat-report]').within(() => {
        cy.get('[data-cy=report-error]').should('be.visible')
          .and('have.attr', 'data-failure', 'invalidMovements')
          .and('contain', 'AODD');
        cy.get('[data-cy=report-download]').should('not.be.disabled');
      });
    });

    it('generates the landings list through the API', () => {
      cy.intercept('GET', '**/api/reports/landings/arrivals*').as('landings');
      openExportTab();

      cy.get('[data-cy=landings-report]').within(() => {
        cy.get('[data-cy=report-download]').click();
      });

      cy.wait('@landings').then(({request, response}) => {
        expect(request.headers.authorization).to.match(BEARER);
        expect(Object.fromEntries(new URL(request.url).searchParams))
          .to.deep.equal({year: String(YEAR), month: String(MONTH)});
        expect(response.statusCode).to.equal(200);
        expect(response.headers['cache-control']).to.equal('no-store');
        expect(response.body.arrivals.map(entry => entry.key)).to.include.members([keys.arrival, keys.cashArrival]);
        expectOnlyKeys(response.body.arrivals, LANDING_KEYS);
      });

      cy.readFile(LANDINGS_FILE, {timeout: 15000}).then(csv => {
        expect(csv).to.contain('HBREP');
        expect(csv).to.contain('HBCSH');
      });
    });

    it('generates the yearly summary from the twelve airstat CSVs of the server', () => {
      cy.intercept('GET', '**/api/reports/airstat*').as('airstat');
      openExportTab();

      cy.get('[data-cy=yearly-summary-report]').within(() => {
        cy.get('[data-cy=report-download]').click();
      });

      cy.wait(Array.from({length: 12}, () => '@airstat')).then(interceptions => {
        const queries = interceptions.map(({request}) => Object.fromEntries(new URL(request.url).searchParams));
        expect(queries.map(query => Number(query.month)).sort((a, b) => a - b))
          .to.deep.equal([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
        queries.forEach(query => {
          expect(query).to.deep.equal({year: queries[0].year, month: query.month, internal: 'false',
            delimiter: 'comma'});
        });
        interceptions.forEach(({request, response}) => {
          expect(request.headers.authorization).to.match(BEARER);
          expect(new URL(request.url).pathname).to.match(/\/api\/reports\/airstat$/);
          // Twelve months without personal data
          const served = expectAirstatCsv(response,
            `ARP_LSXX_${new URL(request.url).searchParams.get('month').padStart(2, '0')}${queries[0].year}.csv`);
          expect(served.startsWith(AIRSTAT_HEADER)).to.equal(true);
          PERSONAL_VALUES.forEach(value => expect(served).not.to.contain(value));
        });
        cy.readFile(`cypress/downloads/summary_${queries[0].year}.csv`, {timeout: 15000})
          .then(csv => expect(csv.startsWith('Month')).to.equal(true));
      });
    });

    it('answers the invoice data of paid arrivals only', () => {
      cy.window().then(win =>
        win.firebase.apiRequest('GET', `reports/invoices/arrivals?${MONTH_QUERY}`).then(({arrivals}) => {
          const cash = arrivals.find(entry => entry.key === keys.cashArrival);
          expect(cash).to.include({lastname: 'Cashpilot'});
          expect(cash.paymentMethod).to.deep.equal({method: 'cash'});
          expect(arrivals.map(entry => entry.key)).not.to.include(keys.arrival);
          expectOnlyKeys(arrivals, INVOICE_KEYS);
        })
      );
    });

    it('shows a message when a report cannot be generated', () => {
      cy.intercept('GET', '**/api/reports/landings/arrivals*', {
        statusCode: 500,
        body: {error: {code: 'internal', message: 'Internal error'}},
      }).as('landingsFailing');
      openExportTab();

      cy.get('[data-cy=landings-report]').within(() => {
        cy.get('[data-cy=report-download]').click();
      });
      cy.wait('@landingsFailing');

      cy.get('[data-cy=landings-report]').within(() => {
        cy.get('[data-cy=report-error]').should('be.visible').and('have.attr', 'data-failure', 'failed');
        cy.get('[data-cy=report-download]').should('not.be.disabled');
      });
    });

    it('tells an admin without the server\'s admin entry why', () => {
      cy.intercept('GET', '**/api/reports/landings/arrivals*', {
        statusCode: 403,
        body: {error: {code: 'permission-denied', message: 'Admins only', details: {reason: 'admin-required'}}},
      }).as('landingsRefused');
      openExportTab();

      cy.get('[data-cy=landings-report]').within(() => {
        cy.get('[data-cy=report-download]').click();
      });
      cy.wait('@landingsRefused');
      cy.get('[data-cy=landings-report]').within(() => {
        cy.get('[data-cy=report-error]').should('be.visible').and('have.attr', 'data-failure', 'forbidden');
      });

      // Defined last, so it runs first and ends the request phase: the stub
      // no longer answers
      cy.intercept('GET', '**/api/reports/landings/arrivals*', req => req.continue()).as('landingsLive');
      cy.get('[data-cy=landings-report]').within(() => {
        cy.get('[data-cy=report-download]').click();
      });

      // The landings file of this month was already written by an earlier
      // test, so the retry is proven by the network, not by the file
      cy.wait('@landingsLive').then(({request}) => {
        expect(request.headers.authorization).to.match(BEARER);
      });
      cy.get('@landingsLive').its('response.statusCode').should('equal', 200);
      cy.get('[data-cy=landings-report]').within(() => {
        cy.get('[data-cy=report-download]').should('not.be.disabled');
        cy.get('[data-cy=report-error]').should('not.exist');
      });
    });

    it('refuses the report data to users that are not admins', () => {
      cy.logout();
      cy.login();

      expectAllRefused();
    });

    it('refuses the report data to a pilot signed in with an e-mail address', () => {
      cy.logout();
      cy.loginEmail();

      expectAllRefused();
    });

    it('refuses the report data to the guest session', function () {
      if (!guestToken) {
        this.skip();
      }

      cy.logout();
      cy.request('POST', AUTH_URL, {mode: 'guest_token', token: guestToken}).then(response => {
        cy.window().then(win => win.firebase.authenticate(response.body.token, true));
      });

      expectAllRefused();
    });

    it('answers 401 without a token and caches nothing', () => {
      cy.logout();

      REPORT_PATHS.forEach(path => {
        cy.request({url: `${API_URL}/${path}`, failOnStatusCode: false}).then(response => {
          expect(response.status).to.equal(401);
          expect(response.headers['cache-control']).to.equal('no-store');
          expect(response.body.error.code).to.equal('unauthenticated');
        });
      });
    });
  });
});
