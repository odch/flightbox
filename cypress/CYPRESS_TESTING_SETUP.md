# Cypress Testing Setup

Documents the required persistent data in the `cypress-testing` Firebase project,
and the second, hermetic run in session mode on the Firebase emulators
(see [The session run](#the-session-run-cytestsessions)).

## Firebase project

Project: `cypress-testing`
Auth endpoint: the `auth` function of the project, as the app calls it
(`functionsOrigin` of the run, `cypress/support/runConfig.js`)

## Auth credentials (already in place)

| Username | Password | Role  |
|----------|----------|-------|
| `foo`    | `bar`    | user  |
| `admin`  | `12345`  | admin |

The admin needs `/logins/admin/admin = true` (the flag of the user interface,
which the app gets from `GET /users/me/session`; `admin_spec.js`) and
`/admins/admin = true` (the rights of the API and the database rules).

## Email user login (for `loginEmail` command)

The `cy.loginEmail()` command authenticates as `cypress-pilot@example.com` via the
`createTestEmailToken` Cloud Function. Because it mints a custom token for a fixed
user, it is deployed **only** to the `cypress-testing` project, gated twice:

1. **Deploy gate:** `functions/index.js` exports it only when
   `functions/test-config.generated.js` exists and is truthy. That file is
   gitignored and is written by the `deploy:cypress` script, so the function is
   never deployed to any other environment.
2. **Runtime gate:** the function returns 403 unless `TESTING_ENABLED=true` is
   set in its environment. This must be present in `functions/.env.cypress-testing`.

Deploy it with:

```bash
cd functions && npm run deploy:cypress
```

This writes `project-config.generated.json` (see `projects/Configuration.md`)
and `test-config.generated.js`, and runs
`firebase deploy --only functions --project cypress-testing`. Make sure
`functions/.env.cypress-testing` contains `TESTING_ENABLED=true` first, or the
deployed function will return 403.

## Guest session

`cypress/integration/movements/delete_movement_api_spec.js` signs in as the
guest (a `POST` to the `auth` function with
`{mode: 'guest_token', token}`, then `win.firebase.authenticate(token, true)`,
as the app does it) to show that a guest cannot delete a movement (`403`
with the reason `shared-session`). The token is read as admin through the
settings API (`win.firebase.loadSetting('guest-access-token')`), so the test
needs `/settings/guestAccessToken` set on `cypress-testing` (an admin sets it
on the admin page); without it the test is skipped in Firebase mode. In
session mode the seed sets it, so a missing token fails the test
(`guestTokenOrSkip`, `cypress/support/runConfig.js`). Specs never change or
rotate the token: a rotation revokes the guest sessions on this shared
project.

## Deploy by CI

The PR workflow (`.github/workflows/test-pull-request.yml`) builds the app of the
PR and serves it locally (`npm run cy:test`, `npm run cy:test:api`), but the app
talks to the deployed `cypress-testing` project: its Realtime Database
(`cypress-testing-eu`), its database rules and its Cloud Functions. Before the
specs run, the workflow puts the PR's functions and rules there when they differ
from what runs there (`.github/scripts/deploy-cypress-testing.sh --if-changed`):

* What runs there is recorded at `/cypressDeployment` in the database, a
  fingerprint of the files the deploy is built from (functions, rules template,
  `tasks`, the cypress project configs; specs left out). The record is removed
  before a deploy and written after it, so a failed deploy is retried by the
  next run.
* The deploy is part of the Cypress job, inside its concurrency group
  `cypress-testing`: no other run deploys between this run's deploy and its
  specs. Runs of PRs with different functions deploy in turn.
* The functions are built as `npm run deploy:cypress` builds them (config of
  `cypress-testing`, the test e-mail token, no PPR, no retention jobs), the
  rules as `npm run build --project=cypress-testing` builds them. The functions
  go first, so the API is there when the rules lock nodes.
* All PRs share this project: once rules that lock a node are deployed, the
  Cypress runs of branches whose app or specs still access that node directly
  fail until they take the change over (e.g. `resetMovementsTestData` clearing
  the lock date). Once the rules that lock `/logins` and `/profiles` are
  deployed, the runs of branches that still read them (e.g. `admin_spec.js`)
  fail. The specs and support files themselves no longer read or write the
  database (see «Movement test data through the API»); only the refusal
  checks send it requests, which the rules must refuse.

The workflow «Deploy (cypress-testing)» (`.github/workflows/deploy-cypress-testing.yml`)
deploys a chosen branch by hand («Run workflow»), e.g. for a local Cypress run.

### Repository secrets

* `GCP_SA_KEY_CYPRESS`: the JSON key of a service account of the project
  `cypress-testing` that may deploy the functions and the database rules and
  read and write the database (e.g. the roles Firebase Admin, Cloud Functions
  Admin and Service Account User). Only for this project: PR runs can use it.
* `CYPRESS_AUTH_STATIC_CREDENTIALS`: the static logins of the specs
  (`cypress/support/commands.js`), as `user:password,…`, for
  `AUTH_STATIC_CREDENTIALS` of the functions.

Without them the Cypress job fails at the deploy step.

### By hand

`cd functions && npm run deploy:cypress` still deploys the functions from a
laptop, with the local `functions/.env.cypress-testing`. It removes the record,
so the next PR run deploys again. The rules from a laptop:

```bash
npm run build --project=cypress-testing
firebase deploy --only database:main --project cypress-testing
```

## Settings through the API

The settings of the admin area (lock date, privacy, invoice recipients, …) are
locked in the database. Specs read and change them through the settings API
(`win.firebase.loadSetting(name)`, `win.firebase.saveSetting(name, value)`,
exposed in `src/util/firebase.ts` while Cypress runs), as the signed-in user.
`privacySettings` is on for this project so the privacy tab of the admin area
is shown (`cypress/integration/settings/privacy_settings_spec.js`); the
retention jobs are not deployed here, as neither deploy enables them.

The lists among the settings go the same way
(`win.firebase.loadSettingList(path, field)`,
`win.firebase.changeSettingList(method, path, field)`), e.g. the club
aircraft (`cypress/integration/settings/aircraft_lists_spec.js`, which adds
and removes `HBCYP` and leaves `HBKOF` alone). The aircraft register and the
aerodromes are locked as well; the app reads them through the API
(`/api/aircraft-register`, `/api/aerodromes`).

Other requests to the app API go through `win.firebase.apiRequest(method,
path, body)`, e.g. the messages (`/messages` is locked;
`cypress/integration/messages/messages_spec.js` sends one through the form and
removes it again with `DELETE messages/<key>`) and the aerodrome status
(`/status` is locked; `cypress/integration/settings/aerodrome_status_spec.js`
sets `open` with the text `Cypress`, then changes the text on the admin page,
so the current status of this project is `open` with a text `Cypress <time>`),
and the movements: `cypress/integration/movements/delete_movement_api_spec.js`
deletes a movement through the UI (the `DELETE` answer is delayed, so the
spec sees the confirm button disabled while it runs and exactly one request)
and checks the outcome with `GET`/`DELETE app/movements/departures/<key>`;
`edit_movement_spec.js` verifies its edit with
`GET app/movements/departures/<key>`, opens a movement by its URL
(`#/departure/<key>`) and prefills a departure from an arrival
(`#/departure/new/<arrivalKey>`), both read by the app through
`GET app/movements/<type>/<key>` (the edit form and the prefill always read
the movement there, never from the rows of the list). The movement list,
its change marker and the associations come through the API as well
(`GET app/movements/list`, `GET app/movements/version`). The delete and edit
specs clean up through
the API (`DELETE app/movements/<type>/<key>`, a `404` when the test deleted
the movement already).

### Refusal checks against the database

Where a spec shows that the rules lock a node (e.g. `/settings/...`,
`/messages`, `/status`, `/card-payments`, `/profiles`, `/logins`,
`/movementAssociations`, `paymentMethod` of an arrival), it sends the request
to the REST API of the Realtime Database itself, with the ID token of the
signed-in user (`?auth=<ID token>`), as a client that went around the app
API would: `cy.expectDatabaseRefusal(method, path, body)` and
`cy.databaseRequest(method, path, body)` in `cypress/support/commands.js`.
`GET` reads, `PUT`/`PATCH`/`POST`/`DELETE` write like the SDK's `set`,
`update`, `push` and `remove`. The rules refuse with `401` and the error
`Permission denied` (a broken token gets `401` with another error, so the
check tells them apart); where a write was checked, the spec reads the data
back through the API to show that nothing changed.

* The database URL comes from the project config
  (`environments.test.firebaseDatabaseUrl` of `projects/cypress-testing.json`;
  `cypress-testing-api` extends it and uses the same database), handed to the
  specs as `Cypress.expose('databaseUrl')` by `cypress.config.js`.
* The ID token comes from `win.firebase.getIdToken()`, exposed in
  `src/util/firebase.ts` while Cypress runs. `cy.request` does not log these
  requests (their URL carries the token); a line with method, path and status
  is logged instead. When such a request fails at the network level (DNS,
  TLS, timeout), Cypress prints the full URL in the error; a `fail` handler
  in `cypress/support/e2e.js` replaces every token in a failure's message
  and stack by `<token>` (`cypress/support/redactTokens.js`) before Cypress
  reports it. The token would otherwise be the short-lived (1 h) ID token
  of a static test login on `cypress-testing`; the REST API of the
  database accepts ID tokens only as `auth=` in the URL, not in a header.
* Each path segment is URL-encoded, so a key goes to the database as it is
  (e.g. `foo@example%2Ecom` in `profile_spec.js`).

Each test starts on a blank page (Cypress test isolation, `testIsolation` is
on by default), so the new and changed specs sign in again in `beforeEach`
(as `aerodrome_status_spec.js`) and never rely on another test's page.

`/card-payments` is locked for reads and writes alike; the landing fee goes
through `apiRequest` (`app/movements/arrivals/<key>/payment…`, see «Landing
fee payment through the API»).

`/logins`, `/profiles`, `/webauthnCredentials` and `/settings/readAccess` are
locked as well: the session flags, the profile and the passkeys go through
`apiRequest` (`users/me/session`, `users/me/profile…`, `users/me/passkeys`).
The specs rely on a clean state of foo: no `memberNr`, `email`, `firstname`,
`lastname`, `phone` or `language` in its profile and no aircraft at all.
`create_departure_spec.js` and `create_arrival_spec.js` need it: with names or
exactly one aircraft the wizard prefills them, and `type()` appends to the
prefilled values. `cypress/integration/user/profile_spec.js` resets foo to that
state before and after its run (removing the leftovers of an aborted run, such
as `HBZ<digits>` aircraft, too), and in between saves names, adds, changes and
removes an `HBZ<digits>` aircraft and switches the language. To repair it by
hand, as foo:
`win.firebase.apiRequest('PATCH', 'users/me/profile', {memberNr: null, email:
null, firstname: null, lastname: null, phone: null, language: null})`, and
`win.firebase.apiRequest('DELETE', 'users/me/profile/aircrafts/<registration>')`
for each aircraft.

## Aerodrome settings (already in place)

- Runway `36` with `departureRoute` options including `west`
- Runway `36` with `arrivalRoute` options (required for association E2E tests)
- Flight type `private` enabled
- Aerodrome ICAO and general app settings

## Aircraft settings required for association tests

### Homebase aircraft — `HBKOF`

Used by the existing `create_departure_spec.js` and the new association tests.
Must be present under `/settings/aircrafts/club` (the database rules lock the
node: add it as an admin on the aircraft tab of the admin area, or in the
Firebase console):

```json
/settings/aircrafts/club/HBKOF = true
```

This makes `isHomeBase('HBKOF')` return `true` in the Cloud Function.

### External aircraft — `DEXYZ`

Must **not** be present under `/settings/aircrafts/club` or `/settings/aircrafts/homeBase`.
No entry needed anywhere — any immatriculation not in those paths is treated as external.

## Aerodromes — `LSZB` only

The enrich triggers (`functions/enrichMovements.js`) add the name, country
and time zone of the aerodrome in `location` from `/aerodromes/<ICAO>`.
`cypress/integration/triggers/enrich_movements_spec.js` checks them with the
one aerodrome this project holds there (set in the Firebase console):

```json
/aerodromes/LSZB = { "name": "BERN-BELP", "country": "CH", "timezone": "Europe/Zurich" }
```

Keep everything else out of `/aerodromes`:

- `LSZR`, the location of the other movement specs, must stay unknown: they
  confirm the "aerodrome not found" dialog.
- `LSXX` is this project's own aerodrome (local flights).
- `/settings/updateAerodromesCronJobEnabled` stays unset: the scheduled sync
  would fill in all European aerodromes, `LSZR` among them.

The spec writes its movements with the aircraft `HBENR` (external, no
settings entry) through the app API, reads them back there (`GET
app/movements/<type>/<key>`, polled until the trigger has written), changes
their location with `PATCH` and deletes them afterwards.

## Movement test data through the API

No spec and no support file seeds, reads back or removes movements in
`/departures` and `/arrivals` directly; only the refusal checks (see above)
send requests there, which the rules must refuse. The commands of `cypress/support/commands.js` go through the app API
as the signed-in user:

| Command | Request |
|---|---|
| `cy.createMovement(type, movement)` | `POST app/movements/<type>s`, yields `{key}` |
| `cy.updateMovement(type, key, changes)` | `PATCH app/movements/<type>s/<key>` |
| `cy.readMovement(type, key)` | `GET app/movements/<type>s/<key>` (the full movement: access is shared here), `null` for `404` |
| `cy.waitForMovement(type, key, settled, what)` | the same `GET`, polled until `settled(movement)` |
| `cy.listStoredMovements(type)` | `GET app/movements/list?from=0` (all times), the rows of the type; fails when the answer is cut off |
| `cy.deleteMovement(type, key)` | `DELETE app/movements/<type>s/<key>`, must answer `204` |
| `cy.removeMovement(type, key)` | the same for cleanups, `404` accepted |
| `cy.resetMovementsTestData()` | clears the lock date, then lists and deletes every movement (as admin) |

`type` is `departure` or `arrival`. The API checks what the app's wizard
requires (runway `36`, flight type `private` for `Flugzeug`, the routes of
this project), and the server sets `negativeTimestamp`, `createdBy` and its
order key: the static logins `admin` and `foo` have no e-mail, so their
movements have no owner, as before. The API never delivers
`negativeTimestamp` and `createdBy_orderKey`;
`save_movement_api_spec.js` shows the derived `negativeTimestamp` by finding
the movement in the list of exactly its `dateTime` (the list asks the
database by `negativeTimestamp`).

Deleting through the API has limits the direct `remove()` did not have: a
movement in the locked period (`409`, the reset clears the lock date first)
and an anonymized one (`409`) are not deleted, and the list leaves out
stored rows it cannot read (logged by the function as skipped). The reset
fails with the keys of any movement it could not delete; remove such
leftovers by hand (below).

## Test isolation

The association spec (`associated_movements_spec.js`) writes its movements
through the app API instead of using the UI, to isolate trigger behavior from
form validation.

Each test:
- Creates departures and/or arrivals (`cy.createMovement`)
- Cleans up in `afterEach` (`cy.removeMovement`)

`/movementAssociations` is locked for clients (`.read` and `.write` false), so only the
Cloud Functions (admin SDK) read and write there. Movement deletions trigger `onDelete`
which cleans up the corresponding association records automatically. `waitForAssociation`
(`cypress/support/commands.js`) therefore reads the association through the list API in
span mode (`GET app/movements/list?from=<now - 2 days>&to=<now + 2 days>`), not the newest
page: future-dated rows left on the shared database by earlier runs could push the test
rows out of the newest 100, while the specs that use the command write their movements
on the current day.

`movement_list_spec.js` checks the list without live listeners: the app polls the change
marker every 15 s. Its movements are created through `POST app/movements/departures` in
all runs (the movement routes exist on every deploy). Before it looks for a row, it waits for
`GET app/movements/version` to rise (every 2 s, up to 90 s: the trigger's first run after a
deploy is a cold start), then gives the list 40 s (two poll ticks). It also checks that the
direct reads of `/movementAssociations` and `/movementChanges` are refused and that an
e-mail login sees only its own rows. That a static login sees them with masked contact data
is checked in Firebase mode only; in session mode, which has no static login, the admin lists
the foreign row (see «Which specs run in which mode» below).

**Important:** The existing `create_departure_spec.js` asserts exactly 1 departure exists.
The association spec uses `afterEach` cleanup to avoid leaving data that interferes, and
the global `before()` of `cypress/support/e2e.js` resets the movements before each spec
(`cy.resetMovementsTestData()`). If that reset fails on a movement the API does not
delete (see above), clean up manually:

```bash
# Via Firebase CLI (use --instance for the EU database)
firebase database:remove /departures --project cypress-testing --instance cypress-testing-eu
firebase database:remove /arrivals --project cypress-testing --instance cypress-testing-eu
firebase database:remove /movementAssociations --project cypress-testing --instance cypress-testing-eu
```

## Running E2E tests

```bash
# In terminal 1: start dev server against cypress-testing project
npm start --project=cypress-testing   # or the equivalent cypress-testing config

# In terminal 2: open Cypress
npm run cy:open

# Or headless
npm run cy:run
```

### The second run (`cy:test:api`)

```bash
npm run cy:test:api
```

It builds the app from `projects/cypress-testing-api.json`, the same
configuration as `cypress-testing` under another title, and runs
`cypress/integration/movements/**` and `cypress/integration/movements_api/**`.
Both runs save movements through the app API, since the app does so on every
project (`projects/Configuration.md`, «Movement writes through the API»).
`movements_api` holds the specs of the UI's answers to the API (validation
error, double click, network error and server error with a retry) and runs in
both of these runs. CI runs both (`.github/workflows/test-pull-request.yml`);
whether the second one is still needed is open.

Reading one movement and deleting it go through the API in all runs: their
routes (`GET` and `DELETE app/movements/<type>/<key>`) exist on every deploy,
so their specs live in `movements/`, not `movements_api/`. That a user cannot
delete another pilot's movement (`404`) cannot be shown here: this project has
shared access (`loginForm` is not `email`), where every signed-in user may
delete every unlocked movement. The unit tests on `lsze`
(`functions/movements/http/movementRoutes.spec.js`) and the delete cases of
the movement domain (`functions/movements/domain/testing/readCases.js`)
cover it.

### The session run (`cy:test:sessions`)

```bash
npm run cy:test:sessions
# or only some specs (arguments go to `cypress run`)
npm run cy:test:sessions -- --spec cypress/integration/sessions/session_mode_spec.js
```

All specs again, in session mode (`firebaseAuth: false`, see
`projects/Configuration.md`), hermetic on the Firebase emulators of this
machine: no Google Cloud project, no secret, no deploy, no Firebase
Authentication emulator (session mode does not use Firebase
Authentication). Needs Java (database emulator) and `firebase-tools`
14.27.0 on the PATH, the version CI installs (job `cypress_sessions` of
`.github/workflows/test-pull-request.yml`, outside the `cypress-testing`
concurrency group, as it shares nothing with the Firebase runs; it runs on
PRs from forks too, may only read the code and stops after 30 minutes).
The script fails on another `firebase-tools` version
(`FIREBASE_TOOLS_VERSION` in `run.sh`; `test/cypressSessionsRun.spec.js`
keeps it equal to the one of CI) and when port 8080 is busy, so the run
never tests another app that answers there.
`tasks/cypressSessions/run.sh`:

1. Writes the functions' generated config of `projects/cypress-sessions.json`
   (`project-config.generated.json`) and the test sign-in
   (`test-config.generated.js`), as `deploy:cypress` does for
   `cypress-testing`; no PPR and no retention jobs. Generated files already
   there (a local deploy) are put aside and restored afterwards.
   `functions/.env.demo-cypress-sessions` (committed, no secret; read only
   for the emulator-only project `demo-cypress-sessions`) sets
   `TESTING_ENABLED=true`, the database URL of the emulator (the same one
   the database triggers get their data from), the namespace of the
   triggers and their region `us-central1`, the only one the database
   emulator fires (the HTTP functions stay in `europe-west1`).
2. Runs `firebase emulators:exec --only functions,database --project
   demo-cypress-sessions --config firebase.cypress-sessions.json`: functions
   on `127.0.0.1:5001`, database on `127.0.0.1:9000` (also the hub on 4400,
   logging on 4500, and the eventarc and tasks emulators the functions
   emulator starts on 9299 and 9499). The database starts locked
   (`test/rules/emulator.rules.json`) until
   `tasks/cypressSessions/seedEmulator.js` has loaded the rules the app's
   build makes for the project and the seed (`tasks/cypressSessions/seed.js`).
3. Serves the app of `cypress-sessions` on `http://0.0.0.0:8080` (with
   `--port 8080`: a busy port fails, the app never moves to another one)
   and runs `cypress run`; both read the project from `npm_config_project`.
   `cypress.config.js` accepts only `cypress-testing`,
   `cypress-testing-api` and `cypress-sessions`
   (`tasks/cypressRunConfig.js`), so a run never signs in to and deletes
   the movements of a real aerodrome.

The project `cypress-sessions` extends `cypress-testing` (the same
aerodrome, runways, routes, flight types and payment methods) with:
`firebaseProjectId` `demo-cypress-sessions` (emulator only),
`firebaseAuth: false`, `centralLoginOnly`, `passkeysEnabled: false`,
`loginForm` `email` (personal access: a pilot lists its own movements, the
admin all of them), `maskContactInformation` off (as on the instances meant
for session mode, e.g. `lspl`; the wizard then shows the pilot's prefilled
address in a plain field, which the specs clear and replace), the functions emulator as `functionsOrigin` (allowed for
`demo-*` projects only, `projects/Configuration.md`) and the database
emulator as `firebaseDatabaseUrl`. Its central login has reserved hosts
(`login.invalid`) that are never reached, and the silent sign-in starts only
on the origin of `appUrl`, not on the one Cypress serves.

`cypress.config.js` exposes the run of the project
(`tasks/cypressRunConfig.js`): `authMode` (`firebase` or `session`),
`functionsOrigin` and `databaseUrl`; `cypress/support/runConfig.js` gives
the specs `functionsUrl(path)`, `isSessionMode()` and the guards
`itInMode`/`describeInMode`, which show a test of the other mode as pending
with its reason in the title, never silently. Without them a command fails.

Sign-ins in session mode (`cypress/support/commands.js`): the `auth`
function refuses static logins, so `cy.login()` and `cy.loginEmail()` are the
pilot `cypress-pilot@example.com` and `cy.loginAdmin()` the admin
`cypress-admin@example.com`, both through `createTestEmailToken`
(`{user: 'admin'}` for the admin, accepted only in session mode), which
answers a personal session. `cy.loginGuest(token)` signs in a guest with the
seeded guest access token. The database refusal checks send no credential:
the session is the instance's own and is never sent to the database.

The seed (`tasks/cypressSessions/seed.js`, the same at every run):

| Path | Value | For |
|---|---|---|
| `/admins/cypress-admin@example%2Ecom` | `true` | the rights of the API (the uid of a personal session is the e-mail key of its address) |
| `/logins/cypress-admin@example%2Ecom/admin` | `true` | the admin flag of the UI (`GET /users/me/session`) |
| `/settings/guestAccessToken`, `/settings/kioskAccessToken` | fixed test values | the guest specs run; a missing token fails them |
| `/settings/aircrafts/club/HBKOF` | `true` | the association specs |
| `/aerodromes/LSZB` | `{name: 'BERN-BELP', country: 'CH', timezone: 'Europe/Zurich'}` | the enrich triggers |

Nothing else: no movements, no lock date, and nothing that makes a function
call a service off this machine. Without `/settings/customsDeclarationApp`
the customs triggers stop before calling the customs app, without
`/settings/webhookUrl` the webhook does nothing, the scheduled syncs of the
aircraft register and the aerodromes are not run by the emulator (no Pub/Sub
emulator) and their flags are unset, PPR (mail) is off, and no payment
method but `cash` is offered.

Which specs run in which mode: every spec runs in both, except

* `user/login_spec.js`: the username and password form is Firebase mode
  only (session mode refuses static logins and has no such form); the page
  of the central login alone and the sign-in with a session are session
  mode only;
* `movements/movement_list_spec.js`: the list of a static login with masked
  contact data is Firebase mode only (session mode has no login without an
  e-mail address);
* `sessions/session_mode_spec.js` is session mode only: the session in
  localStorage (personal) or sessionStorage (guest), the admin flag from
  `GET /users/me/session`, logout ending the session at the server (the old
  token then gets 401), a 401 signing the app out, the guest refused to
  delete (`403 shared-session`), and no request ever to Identity Toolkit,
  the Secure Token API, firebaseapp.com or Firebase Installations.

### Landing fee payment through the API

The arrival wizard asks the server how the landing fee may be paid
(`GET app/movements/arrivals/<key>/payment`) and records the choice with
`POST` on the same path, in all runs: the payment routes exist on every
deploy. The server records the method on the arrival; a direct write of
`paymentMethod` is refused by the rules, and an edit in the wizard keeps
the stored method.

cypress-testing offers only `cash` (no Stripe, no card terminal), so the
terminal and the online checkout cannot be run end to end here. Clients
cannot create `/card-payments` entries, so neither can a spec show that a
payment id of another caller answers `404`; the unit tests
(`functions/movements/http/arrivalPaymentRoutes.spec.js`) and the emulator
tests (`test/rules/movementApiPayment.rules.js`) cover the terminal, the
checkout, status, cancel and the locked node. Specs that record an arrival
clean up through `DELETE app/movements/arrivals/<key>`. Choosing the method
waits for the server's answer before the wizard moves on, so the finish
button can take a few seconds longer than before.

## Reports

`cypress/integration/reports/admin_reports_spec.js` generates the reports of
the admin export tab, whose data comes from the admin routes of the API
(`GET /api/reports/...`, README «Admin reports»): the airstat CSV and the
twelve months of the yearly summary come ready from the server, the other
files are built in the browser. The routes exist in every
deploy; no extra config is needed. The spec creates its movements of last
month through the app API (as the association spec does) and deletes them
again as admin after its last test, so they do not pile up in the shared
project.

It checks the requests (Bearer token, query, no personal data without the
internal columns), the answers (for the airstat CSV `no-store` and
`text/csv`) and the downloaded files in
`cypress/downloads`. That folder is ignored by git and emptied by Cypress
before a run, not between tests, so a file name is asserted only by the
first test that writes it. The invoices form is hidden on this project
(`paymentMethods` has no `invoice`), so the invoices data is checked through
the API only. Non-admins (the static pilot, the e-mail pilot and, where its
token is set, the guest session) get `403`, requests without a token `401`.

## Operator check

`cypress/integration/operator_check/operator_check_spec.js` covers the
operator check (movement detections, README «Operator check») as far as this
project allows. `cypress-testing` has no `movementDetectionEnabled`, so its
deploy has neither the detection routes nor the `/movementDetections` node.
The spec checks that the reads (`GET /api/app/movement-detections/...`) and
the actions (`POST /api/v1/movement-detections/<date>/actions`) answer `404`
to an admin, that the database refuses a direct read of a detection day to
an admin and to a pilot, and that the admin page shows no "Abgleich" tab and
asks for no detection data. It writes nothing.

The UI flow itself (the day, the polling and the reload after an action, the
pilot hints, the link candidates) cannot be tested here: the tab depends on
`movementDetectionEnabled` in the project config, which is compiled into the
bundle (`__CONF__`), so stubbing the API with `cy.intercept` cannot show it.
The client sagas and remote specs (`src/modules/movementDetections`), the route
specs (`functions/movementDetections`) and the emulator test
(`test/rules/movementDetections.rules.js`, routes on the real database and
the locked node) cover it.

## Cloud Functions deployment

The association E2E tests (Scenarios 3–6) require the **fixed** trigger functions
to be deployed to the `cypress-testing` Firebase project. CI deploys them (see
[Deploy by CI](#deploy-by-ci)); by hand use `npm run deploy:cypress`, not a plain
`firebase deploy`: without the generated config every save of the app fails (the
movement routes answer 500).

Scenarios 1–2 (basic bidirectional linking) work with both old and new trigger code.
Scenarios 3 (delete trigger) and 6 (cascade re-evaluation) require the fixed code.
