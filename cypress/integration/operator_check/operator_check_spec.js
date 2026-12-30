// The operator check (movement detections) reads its day, rows, pilot
// hints and link candidates through the app API only (GET
// /app/movement-detections/..., admins with movementDetectionVisible), and
// the database refuses every client read of /movementDetections.
//
// cypress-testing has no movementDetectionEnabled, and the project config
// (__CONF__) is compiled into the bundle, so the "Abgleich" tab cannot be
// shown here: the UI flow (the day, the polling after an action, the pilot
// hints and the link candidates) is covered by the unit and emulator tests.
// This spec checks what a project without the feature offers: no detection
// routes, no database access, no tab and no detection request. It writes
// no data, so there is nothing to clean up.
describe('operator check', () => {
  // A request can take several seconds when the api function starts cold.
  const API_TIMEOUT = 20000;

  // Yesterday in Zurich, the default day of the check
  const yesterday = () => new Date(Date.now() - 24 * 60 * 60 * 1000)
    .toLocaleDateString('sv-SE', { timeZone: 'Europe/Zurich' });

  const expectStatus = (method, path, status, body) =>
    cy.window().then({ timeout: API_TIMEOUT }, win =>
      win.firebase.apiRequest(method, path, body).then(
        () => {
          throw new Error(`The API answered ${method} ${path}`);
        },
        e => expect(e.status, `${method} ${path}`).to.equal(status)
      ));

  // A read of the database's REST API with the user's ID token
  const expectDayRefused = () =>
    cy.expectDatabaseRefusal('GET', `/movementDetections/days/${yesterday()}`);

  beforeEach(() => {
    cy.visit('#/');
    cy.loginAdmin();
  });

  it('has no detection routes without the feature', () => {
    const date = yesterday();
    [
      `app/movement-detections/days/${date}`,
      `app/movement-detections/days/${date}/version`,
      `app/movement-detections/days/${date}/rows/d_x`,
      `app/movement-detections/days/${date}/link-candidates`,
      'app/movement-detections/pilot-hints?registration=HBXYZ',
    ].forEach(path => expectStatus('GET', path, 404));
    expectStatus('POST', `v1/movement-detections/${date}/actions`, 404,
      { action: 'contact', detectionIds: ['adsb_icao_4b0001_T_1'] });
  });

  it('refuses the detection day to an admin and to a pilot in the database', () => {
    expectDayRefused();
    cy.logout();
    cy.login();
    expectDayRefused();
    // Else the next test starts as the pilot: its visit of the admin area can
    // come before the admin's flags are loaded, and leads to the start page
    cy.logout();
  });

  it('shows no operator check tab and asks for no detections', () => {
    cy.intercept('GET', '**/api/app/movement-detections/**', cy.spy().as('detections'));
    cy.visit('#/admin?tab=operator-check');

    cy.get('[data-cy=airstat-report]').should('exist');
    cy.get('[data-cy=operator-check]').should('not.exist');
    cy.get('@detections').should('not.have.been.called');
  });
});
