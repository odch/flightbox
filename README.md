# open digital Flightbox

[![GitHub release](https://img.shields.io/github/release/odch/flightbox.svg)](https://www.github.com/odch/flightbox/releases/)

### Getting Started

#### Required Node Versions

Node Version for building the app: 22

Node Version for deploying to Firebase and for the cloud functions: 22

#### Start locally

```
$ npm install
$ npm start [--project={PROJECT_NAME}]
```

Then open [http://0.0.0.0:8080/webpack-dev-server/](http://0.0.0.0:8080/webpack-dev-server/) in your browser.

#### Parameters

* `project` (optional): Name of the project. There must a configuration file called `{PROJECT_NAME}.json` be available
                        in the `projects` directory. The default project is `lszt`.

### How to Test

```
$ npm test
```

The database rules (`firebase-rules-template.json`, built by
`tasks/processFirebaseRules.js`) lock the whole database for clients:
`.read` and `.write` are `false` at the root, and below it there are only
indexes (`.indexOn`): those of the functions' queries
(`functions/testing/databaseQueries.js` lists them) and three kept from
before that no query uses today (`/aircrafts` on `type`, `/aerodromes` on
`name`, `/messages` on `negativeTimestamp`). The app and every
other client go through the API of the functions, which reads and writes
with the Admin SDK.

The database rules tests run on the Realtime Database emulator (they need
Java and the Firebase CLI); the PR workflow runs them on every pull request:

```
$ npm run test:rules
```

### How to Deploy

#### Install the required node modules

```
$ npm install
```
#### Build

##### Parameters

* `project` (optional): Name of the project. There must a configuration file called `{PROJECT_NAME}.json` be available
                        in the `projects` directory. The default project is `lszt`.

##### Development or test environment

```
$ npm run build [--project={PROJECT_NAME}]
```

##### Production environment

```
$ npm run build:prod [--project={PROJECT_NAME}]
```

#### Push to Firebase

Node version for this step: 22

Prerequisites: Firebase Tools must be installed (`npm install -g firebase-tools@13`).

**Caution:** Ensure that you have selected the right Firebase project (list all projects by typing `firebase list` and change it if necessary (with `firebase use`)).

##### Set up env

##### Database

###### Flightbox

**Code**:

The web app does not access the database itself: every read and write
goes through the app API of the functions. Only the Cypress specs read
`environments.test.firebaseDatabaseUrl` of the project conf JSON file,
for the requests the database rules must refuse.

**Functions**:

Set the realtime database name for the cloud functions:

```
firebase functions:config:set rtdb.instance={RTDB NAME}
```

(e.g. `firebase functions:config:set rtdb.instance=lszt-test`)


If the database is not in the default location and the database URL is not `{instance}.firebaseio.com`, you also have
to set the database URL additionally:

```
firebase functions:config:set rtdb.url={RTDB URL}
```

(e.g. `firebase functions:config:set rtdb.url=https://lszt-test-eu.europe-west1.firebasedatabase.app`)

###### Flightbox-Stripe repository

In the https://github.com/odch/flightbox-stripe repository, set the following Github-Workflow environment variables:

- `FIREBASE_RTDB_NAME`
- `FIREBASE_RTDB_URL`

The service and `updateArrivalPaymentStatus` write `/card-payments` and the arrivals with the Admin SDK, so the
rules, which lock the database for clients, do not affect them.

Deploy the cloud functions first, then the app and its rules: the app reads data through the API that the
functions serve, and the rules lock the whole database for clients. The deploy workflows do the same
(`needs: build_and_deploy_functions`).

##### Deploy app

Before executing this command, make sure the correct project was built using the Node version
mentioned at the beginning of this document.

```
$ firebase target:apply database main {RTDB NAME}
$ firebase deploy --only hosting,database:main
```

(e.g. `lszt-test` for `{RTDB NAME}`)

##### Deploy cloud functions

Use the following commands to deploy the cloud functions.

Before executing these commands, make sure you selected the correct Node version for the cloud
functions, which is mentioned at the beginning of this document.

```
$ cd functions && npm ci && cd ..
$ node tasks/generateServerConfig.js {PROJECT} {test|production} functions/project-config.generated.json {FIREBASE PROJECT}
$ firebase deploy --only functions
```

(e.g. `lsze`, `test` and `lsze-test`). Without this file, features that need the tenant config (such as the
airstat report API) stay disabled.

## Cloud functions

### `auth`

Can be called to create a custom authentication token. Has to be called via **`POST`**.

The following authentication modes are implemented: `static`, `guest_token` and `kiosk_token`.

#### Mode *static*

Returns a token if the given username and password match one of the configured static credentials. The credentials
are configured via the `AUTH_STATIC_CREDENTIALS` environment variable as a comma-separated list of `username:password`
pairs (e.g. `AUTH_STATIC_CREDENTIALS="foo:bar,admin:12345"`). If no credentials are configured, authentication always
fails.

Request example:

```
$ curl \
    -X POST \
    -H "Content-Type: application/json" \
    -d '{"mode": "static", "username": "<USERNAME>", "password": "<PASSWORD>"}' \
    https://europe-west1-<PROJECT_ID>.cloudfunctions.net/auth
```

### API

The paths below are on the app's own domain, e.g. `https://lsze.flightbox.aero/api/v1/aerodrome/status`
(production) or `https://lsze-test.web.app/api/v1/aerodrome/status` (test): Firebase Hosting forwards `/api/**`
to the `api` function, with a timeout of 60 seconds. Give external programs this URL. The function also answers
on `https://europe-west1-<PROJECT_ID>.cloudfunctions.net` with the same paths, which the app itself uses.

The `/v1` paths stay compatible; an incompatible change would get a new version. `/api/aerodrome/status` stays
as an alias of `/api/v1/aerodrome/status` for existing callers. The other paths serve the app itself and change
with it. All routes answer CORS requests from any origin.

| Method | Path | Caller | Returns |
|--------|------|--------|---------|
| `GET` | `/api/v1/aerodrome/status` | anyone | [Aerodrome status](#aerodrome-status) |
| `GET` | `/api/v1/reports/airstat` | API key or admin | [Airstat report](#airstat-report) (CSV) |
| `GET`, `POST` | `/api/v1/api-keys` | admin | List and create [API keys](#api-keys) |
| `DELETE` | `/api/v1/api-keys/<id>` | admin | Revoke an [API key](#api-keys) |
| `GET` | `/api/customs/invoices` | admin, not guest or kiosk | [Customs](#customs) invoices of a month |
| `GET` | `/api/customs/checkouts` | admin, not guest or kiosk | [Customs](#customs) checkouts of a month |
| `POST` | `/api/customs/prepopulated-forms` | owner of the movement or admin (anyone where access is shared), not guest or kiosk | [Customs](#customs) form for a movement |
| `GET` | `/api/customs/availability` | user | Whether [customs](#customs) is configured |
| `GET` | `/api/reports/airstat` | admin | Airstat CSV of a month for the [admin reports](#admin-reports) (airstat, yearly summary) |
| `GET` | `/api/reports/landings/arrivals` | admin | Arrivals of a month for the landings list, see [admin reports](#admin-reports) |
| `GET` | `/api/reports/invoices/arrivals` | admin | Paid arrivals of a month for the invoice recipients, see [admin reports](#admin-reports) |
| `GET` | `/api/users/me/session` | user | The [session flags](#session-profile-and-passkeys) |
| `GET` | `/api/users/me/profile` | user, not guest or kiosk | The own [profile](#session-profile-and-passkeys) |
| `PATCH` | `/api/users/me/profile` | user, not guest or kiosk | Changes its fields |
| `POST` | `/api/users/me/profile/privacy-policy-acceptance` | user, not guest or kiosk | Records the acceptance once |
| `POST` | `/api/users/me/profile/aircrafts` | user, not guest or kiosk | Adds a favourite aircraft |
| `PUT`, `DELETE` | `/api/users/me/profile/aircrafts/<registration>` | user, not guest or kiosk | Changes or removes one |
| `GET` | `/api/users/me/passkeys` | user, not guest or kiosk | The own passkeys (no keys) |
| `GET` | `/api/settings/help-text` | user | The [help text](#help-text) at the top of the help page |
| `PUT` | `/api/settings/help-text` | admin | Sets or removes the [help text](#help-text) |
| `GET` | `/api/settings/read-access` | admin | The logins with [read access](#read-access) |
| `PUT`, `DELETE` | `/api/settings/read-access/<email>` | admin | Grants or revokes [read access](#read-access) |
| `GET` | `/api/settings/<name>` | anyone, user or admin, by setting | A [setting with one value](#settings-with-one-value) |
| `PUT` | `/api/settings/<name>` | admin | Changes a [setting with one value](#settings-with-one-value) |
| `GET` | `/api/settings/privacy-policy` | anyone | The [privacy policy](#privacy-policy) Flightbox builds, while it is published |
| `GET` | `/api/settings/privacy-policy/details` | admin | Its entries, also while an own policy is linked |
| `PUT` | `/api/settings/privacy-policy` | admin | Publishes the [privacy policy](#privacy-policy) |
| `GET` | `/api/settings/customs-self-declaration-emails` | admin | The [customs self-declaration](#customs) logins, see [setting lists](#setting-lists) |
| `PUT`, `DELETE` | `/api/settings/customs-self-declaration-emails/<email>` | admin | Adds or removes one, see [setting lists](#setting-lists) |
| `GET` | `/api/settings/invoice-recipients` | admin | The [invoice recipients](#invoice-recipients), see [setting lists](#setting-lists) |
| `PUT`, `DELETE` | `/api/settings/invoice-recipients/<name>` | admin | Adds or removes a recipient, see [setting lists](#setting-lists) |
| `PUT`, `DELETE` | `/api/settings/invoice-recipients/<name>/emails/<email>` | admin | Adds or removes a recipient's address, see [setting lists](#setting-lists) |
| `GET` | `/api/settings/club-aircraft`, `/api/settings/home-base-aircraft` | user | The club and home-base aircraft, see [setting lists](#setting-lists) |
| `PUT`, `DELETE` | `/api/settings/club-aircraft/<registration>`, `/api/settings/home-base-aircraft/<registration>` | admin | Adds or removes an aircraft, see [setting lists](#setting-lists) |
| `GET` | `/api/aircraft-register` | user | The [aircraft register](#aircraft-register-and-aerodromes) |
| `GET` | `/api/aerodromes`, `/api/aerodromes/<icao>` | user | The [aerodromes](#aircraft-register-and-aerodromes), or one of them |
| `POST` | `/api/messages` | user | Sends a message of the contact form, see [Messages](#messages) |
| `GET` | `/api/messages` | admin | The [messages](#messages), newest first |
| `DELETE` | `/api/messages/<key>` | admin | Removes a [message](#messages) |
| `GET` | `/api/aerodrome/status/history` | admin | The last changes of the [aerodrome status](#changes-of-the-aerodrome-status) |
| `POST` | `/api/aerodrome/status/history` | admin | Sets the [aerodrome status](#changes-of-the-aerodrome-status) |
| `POST` | `/api/app/movements/<type>` | user | Creates a departure or arrival, see [Movement writes](#movement-writes) |
| `PATCH` | `/api/app/movements/<type>/<key>` | user | Updates a departure or arrival, see [Movement writes](#movement-writes) |
| `GET` | `/api/app/movements?from=<ISO>&to=<ISO>[&type][&mine=true]` | user (not guest or kiosk); central login (`movements:read`) | The movements of a period the caller may see, see [pilot app](#pilot-app) |
| `GET` | `/api/app/movements/<type>/<key>` | user; central login (`movements:read`) | One movement, see [One movement and its delete](#one-movement-and-its-delete) |
| `DELETE` | `/api/app/movements/<type>/<key>` | user, not guest or kiosk | Deletes a movement, see [One movement and its delete](#one-movement-and-its-delete) |
| `GET` | `/api/app/movements/arrivals/<key>/payment` | user; central login (`movements:write`) | How the caller may pay the landing fee, see [Paying the landing fee](#paying-the-landing-fee) |
| `POST` | `/api/app/movements/arrivals/<key>/payment` | user; central login (`movements:write`) | Chooses the payment method, starts a terminal or online payment |
| `GET` | `/api/app/movements/arrivals/<key>/payment/<paymentId>` | user (Firebase ID token only) | Status of the caller's card payment |
| `POST` | `/api/app/movements/arrivals/<key>/payment/<paymentId>/cancel` | user (Firebase ID token only) | Cancels the caller's pending card payment |
| `GET` | `/api/app/movements/list` | user, not guest or kiosk | The app's [movement list](#movement-list-of-the-app) |
| `GET` | `/api/app/movements/version` | user, not guest or kiosk | Its change marker, see [movement list](#movement-list-of-the-app) |
| `GET` | `/api/app/movements/frequent-aerodromes` | user, not guest or kiosk | The caller's most frequent aerodromes, see [movement list](#movement-list-of-the-app) |
| `GET` | `/api/app/movement-detections/days/<date>` | admin with the operator check, only with `movementDetectionEnabled` | The day of the [operator check](#operator-check) |
| `GET` | `/api/app/movement-detections/days/<date>/version` | admin with the operator check, only with `movementDetectionEnabled` | Its version, see [operator check](#operator-check) |
| `GET` | `/api/app/movement-detections/days/<date>/rows/<rowId>` | admin with the operator check, only with `movementDetectionEnabled` | A row's prefill, see [operator check](#operator-check) |
| `GET` | `/api/app/movement-detections/days/<date>/link-candidates` | admin with the operator check, only with `movementDetectionEnabled` | The movements of the day a row can be linked to, see [operator check](#operator-check) |
| `GET` | `/api/app/movement-detections/pilot-hints?registration=<reg>` | admin with the operator check, only with `movementDetectionEnabled` | Who flew an aircraft recently, see [operator check](#operator-check) |
| `POST` | `/api/v1/movement-detections/<date>/actions` | admin with the operator check, only with `movementDetectionEnabled` | An operator action on detections, see [operator check](#operator-check) |
| `GET` | `/api/app/config` | anyone | The instance's configuration for the [pilot app](#pilot-app) |
| `GET` | `/api/app/profile` | user, not guest or kiosk; central login | The caller's own profile for the [pilot app](#pilot-app) |
| `PUT` | `/api/app/profile` | central login (`profile:write`), only with `centralLogin.profileUrl` | The pilot app's profile of the caller, taken over into the caller's profile here if there is one, which links it (see [pilot app](#pilot-app)) |
| `GET` | `/api/app/ppr/requests` | central login only (`ppr:read`), only with `ppr` | The caller's own PPR requests for the [pilot app](#pilot-app) |
| `POST` | `/api/app/ppr/requests` | central login only (`ppr:write`), only with `ppr` | Submits a PPR request from the [pilot app](#pilot-app) |
| `DELETE` | `/api/app/ppr/requests/<key>` | central login only (`ppr:write`), only with `ppr` | Withdraws the caller's own pending PPR request |
| `GET` | `/api/app/ppr/closures` | central login only (`ppr:read`), only with `ppr` | The days without PPR that have not ended |
| `GET` | `/api/app/movements/counterpart` | central login only | Whether a counterpart of a flight is recorded, for the [pilot app](#pilot-app) |
| `POST` | `/api/auth/central` | anyone with the login's code | The app's silent sign-in through the central login: `{code, codeVerifier, nonce}` → `{token}`, a Firebase custom token; with `centralLogin.profileUrl` it takes the pilot's profile over from the pilot app (`projects/Configuration.md`, `centralLogin.webClientId`) |
| `POST` | `/api/auth/central/token` | anyone with a sign-in token of the pilot app | The app's sign-in from the pilot app's link: `{token}` (for this instance, scope `sign-in`, once) → `{token}`, a Firebase custom token (`projects/Configuration.md`, «Sign-in tokens of the pilot app») |
| `POST` | `/api/auth/central/profile` | user (not guest or kiosk) with a profile token of the pilot app or the login's code, for their verified address | Takes the pilot's profile over from the pilot app: with the profile token of the pilot app's link, `{token}` (for `centralLogin.profileUrl`, scope `pilot-profile:read`), or the login's answer to the web app, `{code, codeVerifier, nonce}`, which signs no one in → `{applied}` (`projects/Configuration.md`, «Sign-in tokens of the pilot app») |

*Anyone* needs no authentication, *user* the Firebase ID token of a logged-in user, *admin* that of an admin,
*central login* an access token of the Flightbox account where the project sets `centralLogin`
(see [Authentication](#authentication)). The airstat report and the API keys exist only on projects with
`reportApiEnabled`, the admin report data on every project, the movement routes (writes, the period list, one
movement and its delete, the movement list and paying the landing fee) on every project, the counterpart check
only on
projects with `centralLogin`, the silent sign-in only where the environment's `centralLogin` has a `webClientId`
(see `projects/Configuration.md`).

#### Authentication ####

* **API key** (external programs): `Authorization: Bearer fbx_...`, see [API keys](#api-keys).
* **Access token of the central login** (the pilot app, only where the project sets `centralLogin`, see
  `projects/Configuration.md`): `Authorization: Bearer <access token>` for exactly this instance, with the scope the
  route needs (`movements:write`, `movements:read` or `profile:read`; without it `403` with the reason
  `insufficient-scope`).
* **Firebase ID token** (the app): `Authorization: Bearer <ID token>` of a logged-in user. Without a valid,
  unrevoked token the answer is `401 Unauthorized`. Routes for admins answer `403 Forbidden: Admins only` to
  other users, and the customs form answers `403 Forbidden: not available to shared sessions` to guest and kiosk
  logins. These answers are not JSON: the body is just that text (sent as `text/html`). The
  [movement writes](#movement-writes), [one movement and its delete](#one-movement-and-its-delete), the
  [movement list](#movement-list-of-the-app), the [help text](#help-text), the [read access](#read-access), the
  [settings](#settings-with-one-value), the [setting lists](#setting-lists), the
  [aircraft register and aerodromes](#aircraft-register-and-aerodromes), the [messages](#messages), the
  [changes of the aerodrome status](#changes-of-the-aerodrome-status), the
  [session, profile and passkeys](#session-profile-and-passkeys), the [admin reports](#admin-reports) and the
  [pilot app](#pilot-app) answer in their JSON error format instead. Deleting a movement, the admin reports and the movement list take
  only Firebase ID tokens: an access token of the central login gets `401 unauthenticated` there.

#### Aerodrome status ####

Returns the current aerodrome status, without authentication.

`GET /api/v1/aerodrome/status` (also `/api/aerodrome/status`, the path from before `/v1`)

Returns (example):
```
{
  "status": "closed",
  "last_update_by": "Hans Meier",
  "last_update_date": "2020-04-12T22:29:01.565Z",
  "message": "Flugplatz geschlossen. Kinderspielplatz und Restaurant geschlossen."
}
```

`last_update_by` is the name of the admin who set the status (first and last name of their profile, or the
name stored with older statuses), or `""` when no name is known. The answer never holds the user id or
an e-mail address (until 2026-12 it had them in `last_update_user`, and `last_update_by` could be the user id).
If no status is set, `{}` is returned. The answer is the last status set also where the admins do not show the
status to pilots (`aerodromeStatus` in `GET /api/app/config`, which the pilot app follows). The answer is never
cached (`Cache-Control: no-cache, no-store, must-revalidate`). Admins set the status on the admin page, see
[changes of the aerodrome status](#changes-of-the-aerodrome-status).

#### Changes of the aerodrome status ####

The admin page reads and sets the status through the API; the database node (`/status`) is locked for clients.
Admins only, Firebase ID tokens; the answers are never cached (`Cache-Control: no-store`).

* `GET /api/aerodrome/status/history`: `200 {"history": [{"key": "...", "status": "closed", "details": "Schnee",
  "timestamp": 1765000000000, "by": "<uid>", "uid": "<uid>", "firstname": "Hans", "lastname": "Meier", "email":
  "hans@example.ch"}, ...]}`, the last ten changes, newest first. Fields a change lacks are left out.
* `POST /api/aerodrome/status/history` with `{"status": "open" | "restricted" | "closed", "details": "..."}`: a
  new change, which becomes the current status and is posted to the webhook (`settings/webhookUrl`):
  `201 {"entry": {...}}` as in the history. The text is trimmed, at most 5000 characters (`""` if left out). Who
  made the change comes from the token (uid, e-mail) and the admin's profile (name), never from the body.

Errors: `400 invalid-argument` (reason `validation-failed`: the field `status` `invalid`, `details` `not-a-string`
or `too-long`; reason `invalid-body`), `401 unauthenticated`, `403 permission-denied` (reason `admin-required`) and
`500 internal`.

#### Messages ####

The messages of the contact form go through the API; the database node (`/messages`) is locked for clients.
`scheduledCleanupMessages` removes them after `settings/messageRetentionDays`. Firebase ID tokens; the answers are
never cached (`Cache-Control: no-store`).

* `POST /api/messages` (user, also guest and kiosk) with `{"name", "email", "phone", "message"}`: `201 {"key":
  "..."}`. The texts are trimmed; name at most 200 characters, e-mail address 254, phone 30 (may be left out),
  text 5000. Other fields are ignored; the server adds the time.
* `GET /api/messages` (admin): `200 {"messages": [{"key": "...", "name": "Max Muster", "email":
  "max@example.com", "phone": "079 123 45 67", "message": "...", "timestamp": 1765000000000}, ...]}`, newest first.
* `DELETE /api/messages/<key>` (admin): removes the message, `204` (also if there was none).

Errors: `400 invalid-argument` (reason `validation-failed`: the fields `name`, `email`, `phone`, `message` with
`required`, `not-a-string`, `too-long` or, for `email` and `key`, `invalid`; reasons `invalid-body`,
`body-too-large`), `401 unauthenticated`, `403 permission-denied` (reason `admin-required`) and `500 internal`.

#### Airstat report ####

Returns the airstat (BAZL) report of one month as CSV, the same file as the export in the admin area. Only
available on projects with `reportApiEnabled` (see `projects/Configuration.md`).

`GET /api/v1/reports/airstat?year=2026&month=9&internal=true&delimiter=semicolon`

* `year`, `month`: required, the Europe/Zurich calendar month.
* `internal`: `true` adds the additional columns ("Zusätzliche Informationen inkludieren"), default `false`.
* `delimiter`: `comma` (default) or `semicolon` (`,` and `;` work too).

Requires an API key with the scope `reports:airstat` (`reports:airstat:internal` too for `internal=true`) or
the Firebase ID token of an admin, both as `Authorization: Bearer <API key or ID token>`. For an ID token
that is not valid the answer is `401`, for a user who is not an admin `403` (text, not JSON). For the API key
errors see [API keys](#api-keys).

The report's own errors are JSON: `400` for invalid parameters, `500` with `error: "invalid_movement_data"` and
the references of the movements to correct when some movements cannot be reported, otherwise `500`.

Example:

```
$ curl -H "Authorization: Bearer fbx_..." \
    "https://lsze-test.web.app/api/v1/reports/airstat?year=2026&month=9"
```

#### Admin reports ####

The export tab of the admin area gets the data of its reports from these routes, on every project
(`functions/reports`); the database is not read by the app for them. Each route answers one Europe/Zurich calendar
month by the movements' `dateTime` (the bounds of the airstat engine, `monthRange`):

* `GET /api/reports/airstat?year=2026&month=9&internal=false&delimiter=comma`: `200` with the airstat (BAZL) CSV of
  the engine (`functions/reports/airstat`, the same as the [airstat report](#airstat-report) of the API),
  `Content-Type: text/csv; charset=utf-8` and `Content-Disposition: attachment; filename="ARP_<ICAO>_<MMYYYY>.csv"`
  (`_internal` before `.csv` with the internal columns). The app offers it for download unchanged; the yearly
  summary asks for the twelve months with `internal=false` and the comma. `internal=true` adds the internal columns
  (personal data; the member number only on projects with `memberManagement`). `422 unprocessable-entity` (reason
  `invalid-movement-data`) when movements of the month cannot be rendered: `details.problems` lists them with
  `code`, `list`, `reference` (the reference number the form shows the admin) and `value`.

The landings and the invoices are built in the browser (CSV, PDF, Excel); their routes answer the arrivals in the
order of the database query (by `dateTime`, then key), with only the fields the report prints:

* `GET /api/reports/landings/arrivals?year=2026&month=9`: `200 {"arrivals": [...]}` for the landings list: `key`,
  `immatriculation`, `mtow` and `landingCount` of the arrivals with a registration.
* `GET /api/reports/invoices/arrivals?year=2026&month=9`: `200 {"arrivals": [...]}` for the invoice recipients
  (PDF and Excel): only the arrivals paid in cash, by checkout or by invoice to a named recipient, not pending, with
  `key` (the reference number), `dateTime`, `immatriculation`, `mtow`, `firstname`, `lastname`, `email`,
  `flightType`, the fees (`feeTotalNet`, `feeVat`, `feeRoundingDifference`, `feeTotalGross`, `landingFeeTotal`) and
  `paymentMethod` (`method`, and `invoiceRecipientName` for an invoice).

Query: `year` (2000-2099) and `month` (1-12) are required; `internal` (`true` or `false`, default `false`) and
`delimiter` (`comma` or `semicolon`, default `comma`) exist on the airstat route only; other or repeated parameters
are refused. In the arrivals, fields absent in the database are absent in the answer; a field holding a value
other than a text, a number or a boolean is left out. For admins (`/admins/<uid>`) with a Firebase ID token only:
never the shared guest and kiosk sessions (even with an admin entry), logins with
[read access](#read-access) or access tokens of the central login. Every answer has `Cache-Control: no-store` and
an `X-Request-Id` header. Errors:

* `400 invalid-argument` (reason `validation-failed`, `details.validationErrors` with the reasons `required`,
  `invalid-format`, `not-allowed` or `unknown-field`);
* `401 unauthenticated`: no valid ID token, also an access token of the central login or an API key;
* `403 permission-denied` (reason `admin-required`): not an admin, also guest and kiosk;
* `422 unprocessable-entity` (airstat only, see above);
* `500 internal`, also on a project whose configuration lacks the aerodrome the airstat CSV needs.

Each answer is logged with the request id, the caller's uid, the report, the month and the number of entries (rows
of the airstat CSV); a refusal with its reason; never the entries, the rows or their values.

The [airstat report](#airstat-report) of the API builds the same CSV for external programs with API keys, on projects
with `reportApiEnabled`; the admin route exists on every project.

#### Operator check ####

The operator check («Abgleich», a tab of the admin area) compares the movements detected by the detection job
(ADS-B, OGN) with the recorded ones. Where `movementDetectionEnabled` is set (`projects/Configuration.md`,
`movementDetection`), it reads everything through these routes (`functions/movementDetections`); elsewhere they do
not exist (`404`). Firebase ID tokens only (an access token of the central login or an API key gets
`401 unauthenticated`), for admins (`/admins/<uid>`) whose login has the operator check turned on
(`/logins/<uid>/movementDetectionVisible: true`), never the shared guest and kiosk sessions:

* `GET /api/app/movement-detections/days/<date>`: `200 {"date", "version", "day"}`. `day` holds the `sources`
  (per source `count`, `purgedAt` and `coverage` with `startAt` and `endAt`) and the `match` with its `summary` and
  its `rows` (`{}` for none), with the fields the check shows; `null` while nothing is stored for the day.
* `GET /api/app/movement-detections/days/<date>/version`: `200 {"date", "version"}`, the version alone.
* `GET /api/app/movement-detections/days/<date>/rows/<rowId>`: `200 {"row": {"detectionIds", "prefill"}}`, what
  the movement wizard needs to record a row (`prefill` only where the row has one); `404 not-found` for an unknown
  row.
* `GET /api/app/movement-detections/days/<date>/link-candidates`: `200 {"date", "candidates": [...]}`, the
  departures and arrivals of the Europe/Zurich day (by `dateTime`, the window the matching uses) a row can be
  linked to, sorted by local time, type and key: `type`, `key`, `time`, `immatriculation`, `runway`, `route`,
  `landingCount`. Anonymised movements and keys the link action would refuse are left out.
* `GET /api/app/movement-detections/pilot-hints?registration=HB-XYZ`: `200 {"hints": [...]}`, at most three
  persons who flew the aircraft recently (of its newest 10 departures and 10 arrivals), newest first: `firstname`,
  `lastname`, `email` and `lastDate` (local date), nothing else of the movements.
* `POST /api/v1/movement-detections/<date>/actions` (also under `/v1`): the operator actions (contact, close,
  reopen, link, recorded, unlink); each ends with a recompute of the day. Same access as the reads: an admin
  without the operator check gets `403 {"error": "forbidden"}`.

`date` is `YYYY-MM-DD` (2000-2099), `rowId` up to 200 letters, digits, `_` and `-`, `registration` up to 20
letters, digits and `-` (compared without separators, in upper case); any other query parameter is refused. Errors
of the reads are JSON as for the [movement writes](#movement-writes): `400 invalid-argument` (reason
`validation-failed`), `401 unauthenticated`, `403 permission-denied` (reason `admin-required`, `shared-session`
or `movement-detection-not-visible`), `404 not-found` (also on a project with the flag but without its
`movementDetection` block), `500 internal`. Every answer, refusals included, has `Cache-Control: no-store`.

Never answered: the raw detections, the match's groups and movements, `computedAt`, the ingest metadata of the
sources, the review history, phone numbers or any other field of the movements.

The version is the sequence number of the day's last recompute (`match/seq`, `null` before the first); every
change the check shows (upload of the job, operator action, movement written, purge) ends in a recompute. The check
loads the day when it opens and then asks for the version 3, 9 and 21 seconds later and every 30 seconds after,
loading the day again only when the version changed; a hidden tab asks nothing and asks at once when shown again.
Failures keep the day on screen and are retried after 5 s, doubling up to 5 min; a `401`, `403` or `404`, and a
`400` (a date outside 2000-2099), show no data until the check is opened again or another date is chosen. After an
own action the day is loaded again at once, and the row's buttons stay disabled until that day is shown. A movement
edited or recorded from the check shows once the movement trigger has recomputed the day: usually within seconds
(the follow-ups), at the latest with the next 30 s poll.

The node `/movementDetections` is locked for clients on every project; the functions read and write it with the
Admin SDK. Each answer is logged with the request id, the caller's uid, the date and counts (for a row its kind,
`d`, `x`, `s`, `t` and so on, not its id, which can hold a registration or an aircraft address); a refusal with its
reason; never names, e-mail addresses, registrations or tokens, and nothing on a version poll. A failed row request
is logged with `:rowId` in place of the row id in its path, a failed row read with the error's name only, and the
app's error report of a row that cannot be loaded names the HTTP status, not the path. The request logs of the
platform keep the full URL, so they contain the row id and the registration of the pilot hints.

#### API keys ####

External programs authenticate with an API key that an admin creates in the admin area ("API-Zugriff").
The tab and these endpoints exist on projects with `reportApiEnabled` only.

A key looks like `fbx_<id>_<secret>` and is shown once, when it is created. Only a hash of the secret is
stored. Each key has a name, one or more scopes and an expiry (3, 6, 12 or 24 months, or none), and can be
revoked at any time.

Scopes:

* `reports:airstat`: the airstat report.
* `reports:airstat:internal`: the report with `internal=true`, which contains personal data. Needs
  `reports:airstat`.

A key allows 100 requests per UTC day. Errors (JSON, `error` field):

* `400 credentials_in_url`: the key (or a parameter such as `key` or `token`) was sent in the URL. The
  request is rejected, the key stays valid; send it in the `Authorization` header.
* `401 invalid_api_key`: unknown or revoked key; `401 key_expired`: the key has expired.
* `403 insufficient_scope`: the key lacks the scope named in `scope`.
* `429 rate_limited`: the daily limit is used up; `Retry-After` gives the seconds until it resets.

Admin endpoints, with the Firebase ID token of an admin (`Authorization: Bearer <ID token>`):

* `GET /api/v1/api-keys`: `{availableScopes, keys}`, the keys without their secrets, newest first.
* `POST /api/v1/api-keys` with `{"name", "scopes", "expiresInMonths": 3|6|12|24|null,
  "confirmPersonalData"}` (`confirmPersonalData: true` is required for `reports:airstat:internal`):
  `201` with `{key, apiKey}`; `key` is the only copy of the full key. `400 invalid_request` with `field`
  for an invalid body.
* `DELETE /api/v1/api-keys/<id>`: revokes the key, `204`.

#### Customs ####

The integration with the customs declaration app configured in the admin area (`/settings/customsDeclarationApp`).
Errors are JSON with an `error` message.

* `GET /api/customs/invoices?year=2026&month=9` (admin, not guest or kiosk): the customs app's invoices of that month as a JSON
  array, `[]` when no customs app is set up (`/settings/customsDeclarationApp` missing). `500` when the customs
  app fails or its settings are incomplete.
* `GET /api/customs/checkouts?year=2026&month=9` (admin, not guest or kiosk): the checkouts of that month,
  like the invoices.
* Both carry the declarants' e-mail addresses for the invoices report. Like the report's arrivals they refuse the
  shared guest and kiosk sessions even with an admin entry (`403 Forbidden: Admins only`, before the query is
  checked), and every answer, also the refusals, carries `Cache-Control: no-store`.
* Both check the query like the [admin reports](#admin-reports) (`year` 2000-2099 and `month` 1-12 required, no
  other parameter) and answer `400` otherwise; the values reach the customs app's URL encoded.
* `POST /api/customs/prepopulated-forms` (user, not guest or kiosk) with
  `{"movementType": "departure" | "arrival", "movementKey": "<key>"}`: builds the customs form from the stored
  movement and posts it to the customs app; returns the customs app's answer. Only the movement's owner
  (`createdBy` equal to the token's verified e-mail address) or an admin (`/admins/<uid>`) may;
  where access is shared (`loginForm` other than `email`) every user may, as for the movement itself. `400` for
  an invalid body, `404` for an unknown movement, a key that is no movement key, and another pilot's movement (the
  same answer, so a key tells nothing), `503` when no customs app is set up, `500` when it fails, its settings are
  incomplete or the functions config lacks `loginForm`.
* `GET /api/customs/availability` (user): `{"available": true}` when the customs settings are complete (access
  token, base URL and aerodrome), else `false`.

Cloud Functions push what is maintained in the admin area to the customs app whenever it is written (`PUT`, a list in
full each time):

* `/settings/invoiceRecipients` → `/api/invoice-recipients`
* `/settings/customsSelfDeclarationEmails` (tab "Zoll-Selbstdeklaration", shown when the project enables
  `customsSelfDeclarationEnabled` and customs is available) →
  `/api/self-declaration-emails`: the logins whose declarations the customs app forwards without review by
  the aerodrome (only for aeroplanes below 2250 kg MTOW; the customs app decides this per declaration).
* `/settings/aircrafts` → `/api/homebased-aircraft`
* `/settings/privacyPolicyUrl` → `/api/privacy-policy-url` (`{"url": "..."}`, `null` removes it), where
  `privacySettings` is on: the link the customs app shows before a declaration is submitted. Also pushed each time the
  [privacy policy](#privacy-policy) built by Flightbox is published.

The outcome is stored in `/settings/customsSyncStatus/<invoiceRecipients|selfDeclarationEmails|privacyPolicyUrl>`
(`status` `ok` or `error`, `timestamp`, `rejected` entries, `httpStatus`), not for the aircraft, and shown on their
admin tabs (for the link only a failure). A failed push is not retried automatically; the next change of the list
pushes the whole list again, and publishing the privacy policy again pushes the link again.

#### Movement writes ####

On every project; the web app saves every departure and arrival this way (creating, editing, the customs form
link). Reading one movement and deleting it: see
[One movement and its delete](#one-movement-and-its-delete). `<type>` is `departures` or `arrivals`; the body is
a JSON object with the movement's fields, as the app stores them in the database.

* `POST /api/app/movements/<type>` (user): creates the movement, `201 {"key": "<key>"}`.
* `PATCH /api/app/movements/<type>/<key>` (user): updates it like a Realtime Database `update()`: each field of the
  body replaces the stored one, `null` removes it, other fields stay. `200 {"key": "<key>"}`.

The checks (`functions/movements/domain`): fields, runways, routes, flight types, ownership, movement lock;
a `customsFormUrl` must start with `settings/customsDeclarationApp/baseUrl`. On top of them the API checks what
the app's wizard requires (`functions/movements/domain/checkAppRules.js`): a runway, except for helicopters where
`aerodrome.noRunwayIfHelicopter` is set, and a flight type offered for the aircraft category (reason
`not-for-aircraft-category`).
`negativeTimestamp`, `createdBy` and `createdBy_orderKey` are set by the server, values sent for them are
ignored. `paymentMethod` is the server's: a write that sets, changes or removes it is refused (`400`,
`{field: 'paymentMethod', reason: 'not-allowed'}`), an unchanged rewrite is accepted; the method is chosen
through [Paying the landing fee](#paying-the-landing-fee). The function writes with the Admin SDK: these checks
decide; the database rules lock the movements for clients. A new movement is stored exactly as checked. An edit is a transaction
on the movement: it is written only as decided on the movement as the database holds it at that moment, and
only the fields of the body (with the server-set ones) change; deleted meanwhile, it answers `404` and is not
re-created; given another owner or moved into the locked period meanwhile, `403` or `409`. A refusal other than
`404` may be decided on the movement as the function instance has it cached or is about to write it, which
may be outdated; it writes nothing. The lock date, the customs link and the caller's admin flag are read
before the transaction, so a change of them in the meantime does not stop that one write. Errors are JSON,
`{"error": {"code", "message", "details"}}`, with an `X-Request-Id` header:

* `400 invalid-argument`: `details.validationErrors` lists `{field, reason}`, or `details.reason` is
  `invalid-body` / `malformed-body`;
* `401 unauthenticated`: no valid ID token;
* `403 permission-denied`: the movement belongs to someone else (only on projects with `loginForm` `email`:
  pilots write their own movements, `createdBy` equal to the token's verified e-mail address;
  guest and kiosk only those without owner, admins all);
* `404 not-found`: unknown `<type>` or key;
* `409 failed-precondition`: the movement is in a locked period;
* `500 internal`: anything else (no `details`).

Every answer has `Cache-Control: no-store`; each saved or refused write is logged with its request ID, the
caller's uid, the type, the key and the refused fields, never values. The app gives up after 70 s and, offline,
sends nothing; see `projects/Configuration.md` for what the user sees.

#### One movement and its delete ####

On every project (`functions/movements/http/movementRoutes.js`, `registerMovementItemRoutes`), for the app: reading
one movement (the edit form, the prefill of a departure from an arrival and the other way round, the associated
movement under a list entry) and deleting movements. The edit form and the prefill always read the movement here,
never from the rows of the [movement list](#movement-list-of-the-app) (those of others are list views). `<type>` is `departures` or `arrivals`, `<key>` a
movement key (`-`, `0-9`, `A-Z`, `a-z`, `_`, at most 128 characters). Both answer `Cache-Control: no-store`; no body
is read. Errors are JSON as for the [movement writes](#movement-writes), with an `X-Request-Id` header.

`GET /api/app/movements/<type>/<key>` (user): `200 {"movement": {...}}`, the movement in full, for whoever may
read it: the owner (`createdBy` equal to the token's verified e-mail address, exact case), admins
(`/admins/<uid>`) and the logins with [read access](#read-access) (verified address, not guest or kiosk); where
access is shared (`loginForm` other than `email`) every user, guest and kiosk included. `movement` has `type`,
`key` and the stored fields of a movement (`FULL_VIEW_FIELDS` in `functions/movements/domain/fullView.js`; as stored; absent and `null` fields left out), plus
`anonymized` once the movement is anonymised; never `negativeTimestamp`, `createdBy_orderKey` or any other stored
field. `404 not-found` (reason `not-found`) when there is none the caller may read: the same answer for another
pilot's movement, for none and for a key that is no movement key. With an access token of the central login
(scope `movements:read`) the route gives the view of the [pilot app](#pilot-app) instead.

`DELETE /api/app/movements/<type>/<key>` (user, Firebase ID token only): removes the movement, `204` without a
body. The decision is made on the stored movement in a transaction (`functions/movements/domain/decideDelete.js`):
the owner, admins and, where access is shared, every user may delete a movement, unless it is in the locked period
(`/settings/lockDate`, also for admins; by its stored `negativeTimestamp`, and by its
`dateTime`) or anonymised. Paid arrivals can be deleted as before. Errors:

* `401 unauthenticated`: no valid ID token, also an access token of the central login;
* `403 permission-denied` with the reason `shared-session` (guest and kiosk, on every project) or `not-owner` (a
  login with read access and another's movement);
* `404 not-found` with the reason `unknown-movement-type` (unknown `<type>`) or `not-found` (none, a key that is
  no movement key, or one the caller may not read: the same answer);
* `409 failed-precondition` with the reason `movement-locked` (locked period or anonymised);
* `500 internal`: anything else, also without the functions config (`loginForm`).

Each delete and each refused delete is logged with the request id, the caller's uid, type, key and, when refused,
the reason; never with the e-mail address or the movement's values.

#### Movement list of the app ####

On every project (`functions/movements/http/movementListRoutes.js`, registered with the routes of one movement),
for the app's movement list; Firebase ID tokens only (an access token of the central login gets
`401 unauthenticated`; its own `GET /api/app/movements` is unchanged). All three answer `Cache-Control: no-store`,
refuse guest and kiosk with `403 permission-denied` (reason `shared-session`) and read no body. Errors are JSON as
for the [movement writes](#movement-writes).

`GET /api/app/movements/list` gives the movements newest first, in one of two modes (times in ms since the epoch,
at most `8999999999999`):

* pages: `limit` (1 to 100) and optionally `before` (exclusive): the newest `limit` departures and arrivals together
  older than `before`, plus every other one at the same time as the oldest of them. `next` is the cursor of the
  next older page (`null`: none). A page can hold fewer rows, or none, while `next` is set (stored rows that are
  not listed stood in the way); the app then loads on by itself.
* a span: `from` and optionally `to` (both inclusive; without `to` up to the newest): at most 1000 movements (plus
  the rest of those at the same time as the last). When more exist, `truncated` is `true` and `next` is the cut:
  the answer holds every movement from `next` to `to`. The admin date filter shows a note then.

Any other parameter, a repeated one, `limit` or `before` together with `from`, `to` without `from` or before `from`
is refused with `400 invalid-argument` (reason `validation-failed`, `details.validationErrors` as
`{field, reason}`; unknown names are not echoed). The answer (gzip when accepted):
`{"version": 42, "movements": [...], "next": 1734426000000, "truncated": false}`. `version` is the change marker
read before the movements. Each row has `type`, `key`, its fields and `associatedMovement`: `null` while nothing is
stored yet, `{"type": "none"}`, or the partner's `type` with its `key` where the caller may read the partner (admins,
[read access](#read-access), everybody where access is shared, the partner's owner), else without the key (the app
shows «recorded by another person»).

Which movements and which fields (`functions/movements/domain/listScope.js`, `listView.js`), as the app's list
showed them:

* where `loginForm` is `email`: the logins with [read access](#read-access) see all; admins (`/admins/<uid>`) all
  with the admin flag of the app's UI (`/logins/<uid>/admin`) or without an e-mail address, otherwise their own;
  pilots only their own (`createdBy` equal to the token's verified e-mail address, exact case); a login without a
  verified e-mail address none (an address that is not verified, e.g. on an account registered with a password, may
  be another pilot's; a sign-in with an e-mail code verifies it). Where access is shared, a login with an e-mail
  address sees all with the UI's admin flag (`/logins/<uid>/admin`), otherwise its own; one without (static logins)
  all.
* admins (`/admins/<uid>`) get every row in full (as `GET /api/app/movements/<type>/<key>`), and where access is
  shared so do the logins with the UI's admin flag (`/logins/<uid>/admin`); everybody else gets its own movements in
  full and those of others only with what the list shows: no `createdBy`, `privacyPolicyAcceptedAt`, fee details or
  payment method (only `{"status": "pending"}` or `{}`), `memberNr` only with `memberManagement`, the customs form
  only where access is shared, and the e-mail address and phone masked where the project sets
  `maskContactInformation`.

Stored rows the app never writes (a `negativeTimestamp` that is no whole number of ms in range, no `dateTime`, an
invalid key; in a pilot's own list one of another owner or with a mismatching `createdBy_orderKey`) are not listed;
their keys are logged (at most 10 per request).

`GET /api/app/movements/version`: `200 {"version": 42}` (`0` when none). The change marker lies at
`/movementChanges/version`; the triggers `movementChangesOnDepartureWrite`, `movementChangesOnArrivalWrite` and
`movementChangesOnAssociationWrite` raise it by one on every write of a departure, an arrival or an association
(`functions/movements/triggers/movementChanges.js`). The app asks for it every 15 seconds while the list is shown and
the tab is visible, at once when the tab becomes visible again, and reads the loaded window again when it changed and
right after its own writes (save, delete, payment method, customs form). A `401` or `403` stops the polling until
the list is shown again; other failures are logged and leave the list as it is.

`GET /api/app/movements/frequent-aerodromes`: `200 {"aerodromes": ["LSZR", "LSZB"]}`, at most 5 ICAO codes, most
frequent first, without the home aerodrome, counted over the caller's own newest 50 departures and 50 arrivals (the
owner comes from the token only; `[]` without an e-mail address, and where `loginForm` is `email` without a
verified one). The app asks for it for admins and logins with
read access, whose list is not their own.

`/movementAssociations` and `/movementChanges` are locked for clients: the server reads them with the Admin SDK.
Each list request is logged with the request id, uid, mode, count, `next` and `truncated`; never with the e-mail
address or any movement value.

#### Paying the landing fee ####

On every project, for the app's arrival wizard (Firebase ID tokens) and the pilot app (central login, scope
`movements:write`). Every answer has `Cache-Control: no-store`; errors use the envelope of
[Movement writes](#movement-writes).

* `GET /api/app/movements/arrivals/<key>/payment`: `200 {due, amount, currency, options, state}`. `amount` is
  the arrival's `feeTotalGross` in CHF (or `null`), `options` the methods the caller may choose
  (`[{method}]`, an invoice once per recipient as `{method: 'invoice', invoiceRecipientName}`, an online
  payment limited to some payment methods as `{method: 'checkout', paymentMethodTypes: ['twint']}`; `[]`
  when nothing is due), `state` `open` (no method chosen, or a terminal payment not completed), `pending` (online
  payment started), `paid` or `arranged` (another method chosen).
* `POST /api/app/movements/arrivals/<key>/payment` with `{method, invoiceRecipientName?, paymentMethodTypes?}`,
  one of the `options` as they were answered: records the method and answers `200 {method}`, with
  `invoiceRecipientName` for an invoice, `paymentId` for the terminal (`card`, kiosk sessions only), `checkoutUrl` (and, for Firebase ID tokens, `paymentId`) for an online
  payment. `checkoutUrl` is `null` when the payment service is slow or its URL is not plain https.
* `GET /api/app/movements/arrivals/<key>/payment/<paymentId>` (Firebase ID tokens only): `200 {status,
  method}`, `status` `pending`, `success`, `failure` or `cancelled`, `method` `card` or `checkout`, and
  `checkoutUrl` while an online payment is pending. Never the amount, e-mail or owner.
* `POST /api/app/movements/arrivals/<key>/payment/<paymentId>/cancel` (Firebase ID tokens only): turns a
  pending payment into `cancelled` and answers its status as above; a payment completed or failed meanwhile
  stays as it is. The reader action at Stripe is not cancelled (only a following online payment of the kiosk
  clears the terminal): a terminal payment the pilot still completes marks the arrival paid, unless it was settled
  another way meanwhile.

Who may pay: a central-login pilot its own arrivals (`createdBy` its address) or any as an app admin; other
callers what they may write (owner, admin, guest and kiosk for arrivals without owner, everyone where access
is shared). Where access is personal the address must be verified. Invoice recipients are offered only for
a verified address, never to the shared guest and kiosk sessions. A Firebase caller that may not pay gets `404 not-found`, a central-login token
`403 not-owner`. Status and cancel answer `404 not-found` alike for every entry the caller did not start
(admins see all of the arrival), so nothing about others' payments leaks.

The server records the method with the Admin SDK in a transaction on the arrival, decided by
`functions/movements/domain/arrivalPayment.js` on the stored state (payer, method offered, fee due, movement
lock). Card and online payments are recorded as `{method, status: 'pending'}`; the server then writes the
`/card-payments` entry itself, complete in one push from the stored arrival (amount
`round(feeTotalGross * 100)` cents, at least 1; `owner` the caller's uid), and the payment service completes
it. Clients can still write the fee the arrival carries (`feeTotalGross`). Where `/settings/landingFeesStrategy`
is set (see `landingFeesStrategy` in `projects/Configuration.md`) the server computes the fee itself
(`functions/fees/serverFees.js`, the computation of the fee function): a payment asked for right after the
arrival was written waits up to 3 s until the stored fee is that one, a card or online payment is refused while
they differ (`409 fee-pending`), and a payment completes the arrival only when its amount is the fee computed
at that moment. A fee the server cannot compute (strategy not ported, `default` without fee tables, or a tariff
without a fee for the arrival) is logged with the request id and key; the payment is still shown with the stored fee
and cash and invoices can be recorded, but card and online payments are left out of the options and a choice of
them is refused (`409 fee-not-computable`). A failing database read answers 500 as before. Where no strategy is set the fee is the one the app
computed and stored, and nothing on the server checks it: such a project trusts its clients for the amount.

Other refusals: `400 invalid-argument` (`validation-failed`, `method-not-offered`), `409
failed-precondition` (`already-paid`, `no-payment-due`, `fee-pending`, `fee-not-computable`, `movement-locked`,
`checkout-failed`). Logs carry only the request id, uid, key, payment id, method, status and reason.

`/card-payments` is closed to every client (`.read`/`.write` false); only the functions and the payment
service write it, with the Admin SDK. After `/settings/movementRetentionDays`, counted from the payment, the
nightly job (`functions/anonymizeMovements.js`) removes the e-mail address, the registration and the owner of an
entry; amount, references, method and status stay.

#### Pilot app ####

What the Flightbox pilot app (`odch/flightbox-app`, `app.flightbox.aero`) reads from each instance, through the
`api` function (`https://europe-west1-<PROJECT_ID>.cloudfunctions.net/api/app/...`, also without `/api`). The code is
in `functions/pilotApp`.

`GET /api/app/config` (anyone): the instance's configuration, from the deployed project config
(`functions/project-config.generated.json`, see `projects/Configuration.md`), on every instance deployed with it,
and what the aerodrome's admins set: the link to its privacy policy (`/settings/privacyPolicyUrl`; an http(s) URL,
else `null`: the app then shows no notice, as the footer here shows no link) and whether pilots see the aerodrome
status (`aerodromeStatus`, below). Nothing secret and nothing personal.
`Cache-Control: public, max-age=300`. Example (`lsze` test, shortened):

```
{
  "version": 1,
  "icao": "LSZE",
  "name": "Bad Ragaz",
  "timeZone": "Europe/Zurich",
  "location": { "lat": 47.0137, "lon": 9.4845 },
  "themeColor": "#063155",
  "appUrl": "https://lsze-test.web.app",
  "runways": [ { "name": "12", "surface": "A" }, { "name": "30", "surface": "A" } ],
  "noRunwayIfHelicopter": true,
  "departureRoutes": [ { "name": "N", "label": "Nord" }, ... ],
  "arrivalRoutes": [ { "name": "N", "label": "Nord" }, ... ],
  "flightTypes": [ "private", "instruction", ... ],
  "aircraftCategories": [ "Flugzeug", "Eigenbauflugzeug", ... ],
  "paymentMethods": [ { "name": "checkout", "authCondition": "notKiosk" }, ..., "invoice" ],
  "departureCommitRequirements": [ { "de": "Meine Ausweise sind gültig.", "en": "My documents are valid." }, ... ],
  "centralLogin": { "audience": "flightbox-lsze-test", "profileSync": true, "signIn": true, "profileToken": true },
  "privacyPolicyUrl": "https://www.example.ch/datenschutz",
  "aerodromeStatus": true,
  "ppr": null
}
```

* `version`: `1`, the shape of this answer.
* `icao`, `name`: of the `aerodrome`.
* `timeZone`: `aerodrome.timeZone`, else that of `movementDetection`, else `Europe/Zurich`.
* `location`: the aerodrome reference point in WGS 84 degrees (`aerodrome.referencePoint`, else that of
  `movementDetection`), else `null`.
* `themeColor`: `#rrggbb`, or `null` (see `themeColor` in `projects/Configuration.md`).
* `appUrl`: the environment's `appUrl`, else `https://<firebaseProjectId>.web.app`.
* `runways`: in the app's order, `surface` `A` (asphalt) or `G` (grass); `noRunwayIfHelicopter` as configured.
* `departureRoutes`, `arrivalRoutes`: `{name, label}`; a movement stores the `name`.
* `flightTypes`: `enabledFlightTypes` in the configured order.
* `aircraftCategories`: the category names movements are stored with (`src/util/aircraftCategoriesData.js`).
* `paymentMethods`: a name, or `{name, authCondition}` with `authCondition` `kiosk` or `notKiosk`; without the online
  payments limited to some payment methods (`paymentMethodTypes` in `projects/Configuration.md`).
* `departureCommitRequirements`: what a pilot confirms before a departure, `{de, en?}` each, `[]` when there are none.
* `centralLogin`: `{audience, profileSync, signIn, profileToken}`: `audience` of the environment's `centralLogin`
  (the name of this instance at the login); `profileSync` whether the silent sign-in takes the pilot's profile over
  from the pilot app (`centralLogin.profileUrl`), which then sends the pilot's changes here (`PUT
  /api/app/profile`); `signIn` whether the web app takes the pilot app's sign-in tokens (`centralLogin.webClientId`,
  `POST /api/auth/central/token`); `profileToken` whether it takes the pilot app's profile tokens
  (`centralLogin.profileUrl`, `POST /api/auth/central/profile`). `null` where `centralLogin` is not set.
* `aerodromeStatus`: whether pilots see the [aerodrome status](#aerodrome-status): the switch «Status den Piloten
  anzeigen» on the admins' status page (`/settings/aerodromeStatusBannerEnabled`), which also shows it on the start
  page here; `false` until an admin switches it on. Where it is `false` the pilot app shows no status, not even the
  last one set; the public status API answers as before (a website showing it decides on its own).

* `ppr`: `null`, or where pilots request PPR in the pilot app (`ppr` and `centralLogin` on, the routes below exist)
  `{"runwayChoices": [{"surface": "A", "runways": ["05", "23"]}, ...]}`: the runways a request chooses from, one per
  surface, `[]` where the runways have one surface.

`500 internal` (JSON, as for the [movement writes](#movement-writes)) when the deployed config lacks these fields.

PPR requests of the pilot app (`functions/ppr/pilotAppRoutes.js`), only where the project has `ppr` and
`centralLogin`, and only for access tokens of the central login with the scope `ppr:read` or `ppr:write`, which the
login gives the pilot app alone, not AI clients (`EXCHANGE_TARGETS` there names them for this instance). They run the
use cases of the web app: the same rules, automatic answers, e-mails and limit of 10 requests per hour, and the
requests are the same as under «Meine PPR-Anfragen», by the token's verified e-mail address.

* `GET /api/app/ppr/requests`: `{"requests": [...]}`, each with `key`, `status` (`pending`, `approved`, `rejected`,
  `revoked`), the flight as requested, `reviewRemarks`, `createdAt` (ms), `automatic` and `canWithdraw`; not who
  answered it.
* `GET /api/app/ppr/closures`: `{"closures": [{"from", "to", "reason"}]}`.
* `POST /api/app/ppr/requests` with the fields of the request form (`runwayType` is a `surface` of `runwayChoices`,
  `language` that of the e-mails): `201 {"key", "status", "reviewRemarks"?, "receiptInfo"?, "emailSent"}`. The address
  is the token's; one in the body is ignored. `400` (`invalid-request`), `429` (`rate-limited`).
* `DELETE /api/app/ppr/requests/<key>`: `{"deleted": true}`; `404` (`not-found`, also for another pilot's request),
  `409` (`not-pending`).

Errors are JSON as for the [movement writes](#movement-writes). Admins answer the requests in the web app.

`GET /api/app/profile`: the caller's own Flightbox profile at this instance (`/profiles/<uid>`), so the pilot app can
take it over. For an access token of the central login (scope `profile:read`) the profile of the app's user with the
token's verified e-mail address (a user whose address is not verified, or disabled, counts as none, and so do the
shared guest and kiosk users, whose sessions can set an address on them; the owner's next e-mail code or central
sign-in moves such an address to an own user); for a Firebase ID token that of the signed-in user.
`Cache-Control: no-store`. Answers `200`:

```
{
  "profile": {
    "firstname": "Anna",
    "lastname": "Muster",
    "phone": "+41 79 123 45 67",
    "aircrafts": [
      { "immatriculation": "HBKOF", "aircraftType": "C172", "aircraftCategory": "Flugzeug", "mtow": 1043 }
    ]
  }
}
```

or `{"profile": null}` when there is no such user or no profile. Strings are trimmed, empty ones `null`; aircraft
without an immatriculation are left out; `mtow` is a number or `null`. A profile of the single-aircraft shape (the
aircraft's fields at its top level, from before `aircrafts`) comes converted as the app converts it
(`src/modules/profile/migration.ts`). Nothing else of the profile is returned: no member number, e-mail address,
language or privacy settings. Errors are JSON as for the [movement writes](#movement-writes): `401 unauthenticated`,
`403 permission-denied` with the reason `insufficient-scope` (a token of the login without `profile:read`) or
`shared-session` (guest and kiosk), `500 internal`.

`PUT /api/app/profile` (only an access token of the central login with the scope `profile:write`, which the login
gives the pilot app alone, not AI clients; only on an instance with `centralLogin.profileUrl`, which keeps
the profile the same as the pilot app and answers `centralLogin.profileSync: true` in `GET /api/app/config`:
elsewhere the web app edits the profile itself, the route does not exist and a `PUT` gets the HTML `404` of an
unknown route, not a JSON error): the pilot app sends the pilot's profile after the pilot changed it there or
completed its welcome step with a new profile, or after the app made it itself of the pilot's profiles at the
aerodromes, `{"profile": {"givenName", "familyName", "phone", "aircraft"}}` as its
profile endpoint for Flightbox answers it. It is taken over into the profile of the app's user with the token's
verified e-mail address (as for `GET`: a user whose address is not verified, or disabled, counts as none, and so do
the shared guest and kiosk users; in session mode the e-mail key of the address) as the silent sign-in takes it over
(see `centralLogin.profileUrl` in `projects/Configuration.md`): name, phone and aircraft replaced (none in the app:
none here), the address replaced by the token's and `centralProfileSyncedAt` set, every other field kept
(`functions/pilotApp/application/updateOwnProfile.js`). So it links a profile the sign-in did not take over as well,
one the pilot kept here alone: once the pilot has first and last name in the pilot app, the app's profile is the
original, and the first request replaces the name, phone and aircraft entered here with the app's and the e-mail
address with the login's verified one, without asking; «Profil» in the web app then opens the pilot app's profile
page (on an instance with `profileUrl`, the ones the pilot app sends it to). It never creates a profile: a pilot
without one here gets none (in session mode every valid address has a key, also of pilots who never used the
instance), and a profile removed while it is taken over does not come into being again (checked and written in one
transaction). Answers `200 {"applied": true}`, or `{"applied": false, "reason": ...}`, writing nothing, with
`no-user` (no such user here), `incomplete` (no first and last name in the app: the profile stays) or `no-profile`
(the user has no profile here; not the `no-profile` of `POST /api/auth/central/profile`, which means that the pilot
app has none); `Cache-Control: no-store`. Errors: `400 invalid-argument` (no JSON object with `profile`, at most 16
KB), `401 unauthenticated`, `403 permission-denied` with `central-login-required` (a Firebase ID token; in session
mode a session token of this instance, where a Firebase ID token is `401`) or `insufficient-scope`, `500 internal`.

`GET /api/app/movements?from=<ISO>&to=<ISO>[&type=departure|arrival][&mine=true]` (scope `movements:read`): the
movements of a period the caller may see, `{from, to, movements, truncated}` (at most 200 per type, newest first;
`functions/movements/application/listMovements.js`). Pilots get their own, admins and the logins with
[read access](#read-access) all, those of others without personal data. With `mine=true` everyone gets only their
own, read by owner like a pilot's list, so an admin's own list is complete too; the pilot app pairs its flights
from it (on every project; tokens of the central login only where `centralLogin` is set; guest and kiosk get
`403 shared-session`, as on the app's own list).

`GET /api/app/movements/<type>/<key>` (`departures` or `arrivals`, scope `movements:read`): one of these movements
by its key, `{movement}`. With an access token of the central login the movement is given as the list would give
it (`functions/movements/application/getMovement.js`; read by the server, which gives exactly what the caller
may read); `404 not-found` when there is none the caller may read, the same answer for another
pilot's movement as for none. The web app's Firebase ID tokens get it in full where they may
read it, see [One movement and its delete](#one-movement-and-its-delete).
The pilot app opens a flight's page by the key of its movement and learns from it when the flight was.

`GET /api/app/movements/counterpart?type=<departure|arrival>&immatriculation=<registration>&location=<ICAO>&from=<ISO>&to=<ISO>`
(only where the project sets `centralLogin`; an access token of the central login with the scope `movements:read`):
whether this instance holds the counterpart of a flight, e.g. the arrival here of a departure the pilot recorded at
the other aerodrome. The pilot app pairs a pilot's flights from the pilot's own movements (`mine=true`), so it cannot
see a counterpart recorded by the aerodrome staff or under another login (such as a shared guest login) and would
show "arrival missing"; it asks here instead. Answers `200 {"found": true}` or `200 {"found": false}`,
`Cache-Control: no-store`, nothing else (`functions/movements/application/checkCounterpart.js`).

A movement counts when it is of `type`, its `dateTime` lies in [`from`, `to`] (inclusive), its registration equals
`immatriculation` and its `location` (the destination of a departure, the origin of an arrival) equals `location`,
whoever recorded it. Registrations are compared as the app stores them, upper case without separators (`HB-KLA` is
`HBKLA`), locations trimmed and upper-cased; `location` must be an ICAO code of four letters (any case), so free-text
locations never match. Anonymised movements (`/settings/movementRetentionDays`) have lost their registration and never
match.

Limits: `from` and `to` as for the movement list (UTC, e.g. `2026-11-20T08:00:00Z`), `from` <= `to`, at most 24 hours
apart, `from` at most 32 days back. At most 120 checks per account of the central login and hour, counted in the
database (`/movementCounterpartRateLimits`, keyed by a hash of the caller, pruned hourly by
`cleanupExpiredSignInCodes`), so the limit holds across function instances. Each check is logged with its request id,
the caller (`login:<account id>`), type, registration, location, period and answer, never with the token or the
e-mail address.

Why only yes or no: to find counterparts recorded by others, Flightbox reads all movements of the period with the
server's rights, while a pilot may read only their own. So the answer must tell nothing about other
pilots' movements: no key, time, name or count. The narrow window, the limit and the log keep it a pairing aid and
not a way to search the movements. Tokens of the central login for this instance are issued only to the pilot app's
server, which asks only with the values of a movement Flightbox listed as the pilot's own.

Errors as for the [movement writes](#movement-writes): `400 invalid-argument` (`details.validationErrors` with the
reasons `required`, `invalid-format` for `immatriculation`, `location`, `from` and `to`, `not-allowed` for `type`,
`before-from` and `range-too-long` for `to`, `too-old` for `from`), `401 unauthenticated`, `403 permission-denied`
with the reason `insufficient-scope` (a token without `movements:read`) or `central-login-required` (a Firebase ID
token of the web app, also of admins, guest and kiosk), `429 resource-exhausted` (reason `rate-limited`, with
`Retry-After` in seconds), `500 internal`.

#### Session, profile and passkeys ####

What the app knows of its own login, its profile and its passkeys. The database rules lock `/logins`, `/profiles`,
`/webauthnCredentials` and `/settings/readAccess` for clients: the app reads and changes them here
(`functions/account`). Firebase ID tokens only (an access token of the central login answers `401`); the answers
are never cached (`Cache-Control: no-store`). Guest and kiosk get the session flags, but no profile and no
passkeys: `403 permission-denied` with the reason `shared-session`, and nothing is read for them.

`GET /api/users/me/session` (user, also guest and kiosk): the flags of the session, always these five, as booleans:

```
{"session": {"admin": false, "readAccess": false, "links": true, "hintsDismissable": true,
             "movementDetectionVisible": false}}
```

* `admin`, `links`, `hintsDismissable` and `movementDetectionVisible` come from `/logins/<uid>`, which stays set by
  hand in the Firebase console: `admin` and `movementDetectionVisible` only if `true` there, `links` and
  `hintsDismissable` unless `false` there. Without a record the defaults above apply. When the app cannot load the
  flags (an error, or no answer within 15 seconds), it uses these defaults too, but the kiosk without `links`: a
  failed request must not show the kiosk's menu with its sign-out.
* `admin` is the flag of the user interface (the admin area in the menu). The rights of the API come from
  `/admins/<uid>`; set both for an admin.
* `readAccess`: whether the login has [read access](#read-access): only where logins are personal (`loginForm`
  `email`), for a verified address of a login other than guest and kiosk. The address is that of the token, never
  one of the request.
* `centralProfileWanted`, a sixth one only on an instance that takes the pilot app's profile over
  (`centralLogin.profileUrl`): `true` for a verified address of a login other than guest and kiosk whose profile here
  is empty (no name, phone or aircraft) and not the pilot app's. The web app then asks for that one before it starts
  (`projects/Configuration.md`, «Sign-in tokens of the pilot app»).

`GET /api/users/me/profile`: `200 {"profile": {...}}`, `{"profile": {}}` without one. Only these keys, each where it
is set: `memberNr`, `email`, `firstname`, `lastname`, `phone` (as stored), `language` (`de` or `en`),
`privacyPolicyAcceptedAt`, `centralProfileSyncedAt` and `aircrafts`, a list of
`{immatriculation, aircraftType, mtow, aircraftCategory}` (`null` for a value not set). A profile of the former
form, with one aircraft in top-level fields, is shown as a list of that aircraft; the next aircraft change stores it
so. On an instance that takes the pilot app's profile over (`centralLogin.profileUrl`), `email` is the address the
pilot signs in with, whatever is stored, also without a profile: the profile page there shows it read-only, as the
pilot app does. Only a session without an address has the stored one there too.

```
{"profile": {"firstname": "Max", "lastname": "Muster", "email": "max@example.com", "language": "de",
  "privacyPolicyAcceptedAt": "2026-12-01T10:00:00.000Z",
  "aircrafts": [{"immatriculation": "HBKOF", "aircraftType": "DR40", "mtow": 1000, "aircraftCategory": "Flugzeug"}]}}
```

Every change answers `200` with the profile after it, as `GET` does:

* `PATCH /api/users/me/profile` with some of these fields (at most 8 KiB); `null`, or a text that is blank after
  trimming, removes one. The other keys of the profile stay.

  | Field | Value |
  |---|---|
  | `memberNr` | text, trimmed, at most 50 characters |
  | `email` | text, trimmed, at most 254 characters, an e-mail address; with `centralLogin.profileUrl` ignored, and the address of the session, if it has one, stored instead |
  | `firstname`, `lastname` | text, trimmed, at most 100 characters |
  | `phone` | text, trimmed, at most 30 characters |
  | `language` | `de` or `en` |

* `POST /api/users/me/profile/privacy-policy-acceptance` (no body): records the time of the server as
  `privacyPolicyAcceptedAt`, unless one is recorded already.
* `POST /api/users/me/profile/aircrafts` with an aircraft (at most 4 KiB). A registration listed already is left as
  it is; otherwise the aircraft is added and the list sorted by registration, at most 50 aircraft.

  | Field | Value |
  |---|---|
  | `immatriculation` | required; text, trimmed, at most 20 characters, not dots only (`.`, `..`: a path segment of dots is dropped from URLs, so `PUT` and `DELETE` could not address it) |
  | `aircraftType` | text, trimmed, at most 20 characters; `null` or blank for none |
  | `mtow` | a number above 0; `null` for none |
  | `aircraftCategory` | one of the categories of `functions/aircraftCategories.js`; `null` for none |

* `PUT /api/users/me/profile/aircrafts/<registration>` with an aircraft as for `POST`: replaces the first aircraft
  with exactly this registration (URL-encoded in the path, 1 to 20 characters, not dots only) and sorts the list. If
  another aircraft has the new registration already, nothing changes. An `aircraftType` above 20 characters is taken
  only when the replaced aircraft has exactly this type (trimmed), as favourites stored before the limit may; any
  other is refused with `too-long`.
* `DELETE /api/users/me/profile/aircrafts/<registration>`: removes the first aircraft with this registration; also
  `200` if there is none.

`GET /api/users/me/passkeys`: the own passkeys, without their keys, in the order of the database:

```
{"passkeys": [{"credentialId": "...", "deviceName": "Chrome on macOS", "createdAt": 1765000000000,
               "lastUsedAt": null}]}
```

`deviceName`, `createdAt` and `lastUsedAt` are `null` where they are not set. Guest and kiosk cannot register a
passkey or sign in with one.

Errors are JSON as for the [movement writes](#movement-writes): `400 invalid-argument` (`details.validationErrors`
with the reasons `unknown-field`, `not-a-string`, `too-long`, `invalid`, `not-allowed` and, for `immatriculation`,
`required`; or `details.reason` `invalid-body`, `malformed-body` or `body-too-large`), `401 unauthenticated`,
`403 permission-denied` (reason `shared-session`), `404 not-found` (reason `aircraft-not-found`, `PUT`),
`409 failed-precondition` (reason `too-many-aircraft`, or `unsupported-uid` for a login whose id cannot be a
database key) and `500 internal`.

The changes are logged with the request id, the uid and the names of the changed fields, or whether something
changed; never their values. No log of the API carries a registration, but `PUT` and `DELETE` have it in their path,
so the request logs of the platform and the path of a logged internal error contain it.

#### Invoice recipients ####

Admins keep the invoice recipients (`/settings/invoiceRecipients`, see [setting lists](#setting-lists)). A
caller whose verified e-mail address is on a recipient's list is offered an invoice to that recipient among the
options of [Paying the landing fee](#paying-the-landing-fee); an address the caller never proved is offered
none, and neither is any address of the shared guest and kiosk sessions. The recipient the payment API
records stays as it is: the fee function does not check it against the arrival's author (an admin may pay a
pilot's arrival to the admin's recipient). There is no route of its own that lists a user's recipients.

#### Help text ####

The text admins show at the top of the help page, e.g. whom to contact while the app is new. Plain text: the app
keeps its line breaks and links e-mail addresses and phone numbers. It is stored in `/settings/helpText`, which
the database rules lock for clients: the app reads and changes it here.

* `GET /api/settings/help-text` (user, also guest and kiosk): `200 {"text": "..."}`, `{"text": null}` without a
  text.
* `PUT /api/settings/help-text` (admin) with `{"text": "..."}`: stores the text, trimmed, at most 2000
  characters; `null` or an empty text removes it. `200` with the stored text, as `GET` answers it.

Errors are JSON as for the [movement writes](#movement-writes): `400 invalid-argument` (`details.validationErrors`
with the reason `required`, `not-a-string` or `too-long` for the field `text`, or `details.reason`
`invalid-body`, `malformed-body` or `body-too-large`), `401 unauthenticated`, `403 permission-denied` (reason
`admin-required`) and `500 internal`.

#### Read access ####

The logins that see every movement, as admins do, but change only their own («Leserechte» in the admin area), by
e-mail address; for projects where pilots see only their own movements (`loginForm` `email`). Where PPR is on, they
also see all PPR requests, without answering them («Alle PPR-Anfragen» on the start page). The list is stored in
`/settings/readAccess` as `<key>: true`, the key being the address with `% . # $ [ ] /` replaced by their percent
codes (`functions/settings/domain/emailKey.js`). The database rules lock the node for clients: admins change it
here.

The app and the movement API
(`GET /api/app/movements`, and the movement list `GET /api/app/movements/list`) check the list live against the address of the login. It counts only for a verified
address (`email_verified`; a sign-in with an e-mail code verifies it, so an older account counts after its next
such sign-in), never for the shared guest and kiosk sessions. The app learns it from `GET /api/users/me/session`
(`readAccess`), at sign-in or reload; clients cannot read the list or an entry. The former flag
`/logins/<uid>/allMovements` no longer counts.

On the movements of others the app offers no change, as the API refuses them (`functions/movements/domain/checkWriteAccess.js`)
(`mayChangeMovement` in `src/util/movements.ts`): no edit, delete or customs action, no recording of the associated
movement, and the form opens them read-only.

The PPR requests come from `GET /api/ppr/requests/all`, which admits admins and these logins with the same check
(`fbAdminOrReadAccessAuth` in `functions/api/fbAuth.js`); answering, revoking and the PPR settings stay with the
admins.

The [admin reports](#admin-reports) stay with the admins: a login with read access gets `403` there.

* `GET /api/settings/read-access` (admin): `200 {"emails": ["flugleiter@example.com", ...]}`, sorted.
* `PUT /api/settings/read-access/<email>` (admin): grants read access to the address, URL-encoded in the path and
  normalized as at the sign-in (trimmed, lower-cased); at most 100 addresses. `200` with the list, as `GET`
  answers it.
* `DELETE /api/settings/read-access/<email>` (admin): revokes it. `200` with the list.

Both changes may be repeated. Errors as for the [help text](#help-text): `400 invalid-argument`
(`details.validationErrors` with the reason `invalid` for the field `email`), `401 unauthenticated`,
`403 permission-denied` (reason `admin-required`), `409 failed-precondition` (reason `too-many-entries`) and
`500 internal`.

#### Settings with one value ####

The settings below are stored under `/settings`, which the database rules lock for clients: the app reads and
changes them here. The movement API reads `/settings/lockDate` for the movement lock.

| Name | Node | Read by | Value |
|------|------|---------|-------|
| `lock-date` | `lockDate` | user | Movements up to this time (ms since 1970) are locked; `null` without a lock |
| `privacy-policy-url` | `privacyPolicyUrl` | anyone | The aerodrome's privacy policy, see [pilot app](#pilot-app); `null` or `""` removes it |
| `aerodrome-status-banner` | `aerodromeStatusBannerEnabled` | anyone | `true` shows the [aerodrome status](#aerodrome-status) on the start page |
| `movement-retention-days` | `movementRetentionDays` | admin | Days until movements are anonymised (1 to 36500); `null` keeps them |
| `message-retention-days` | `messageRetentionDays` | admin | Days until messages are deleted (1 to 36500); `null` keeps them |
| `customs-sync-status` | `customsSyncStatus` | admin | The outcome of the last pushes to the [customs](#customs) app; read only |
| `guest-access-token` | `guestAccessToken` | admin | The token of the guest link; read only (set in the Firebase console) |
| `kiosk-access-token` | `kioskAccessToken` | admin | The token of the kiosk link; read only (set in the Firebase console) |

* `GET /api/settings/<name>`: `200 {"value": ...}`, `{"value": null}` when unset.
* `PUT /api/settings/<name>` (admin, not the read-only ones) with `{"value": ...}`: stores the value, `null`
  removes it. `200` with the stored value, as `GET` answers it.

Errors as for the [help text](#help-text): `400 invalid-argument` (`details.validationErrors` with the reason
`required` or `invalid` for the field `value`, or `details.reason` `invalid-body`, `malformed-body` or
`body-too-large`), `401 unauthenticated`, `403 permission-denied` (reason `admin-required`) and `500 internal`.

#### Privacy policy ####

Admins can have Flightbox build the aerodrome's privacy policy (privacy tab, shown with `privacySettings`). They enter
what Flightbox cannot know; the text (`src/components/PrivacyPolicy`, German only) follows the project's configuration
and the retention periods. It is shown on the public page `#/privacy` of the app. The entries are stored in
`/settings/privacyPolicy`; publishing also sets `/settings/privacyPolicyUrl` to that page. An own link set there later
(`privacy-policy-url` above) replaces the page and keeps the entries.

A change of the standard text gets a new version (`TextV2.tsx` and so on): a published policy keeps the version it was
published with until an admin publishes the new one.

* `GET /api/settings/privacy-policy` (anyone): `200 {"policy": {...}}` with the entries and `retention` (the current
  periods in days, `{"movements", "messages", "ppr"}`); `{"policy": null}` unless it is published and linked.
* `GET /api/settings/privacy-policy/details` (admin): `200 {"policy", "linked", "url"}`; `url` is the address of the page.
* `PUT /api/settings/privacy-policy` (admin) with `{"operator", "address", "email", "customs", "additions",
  "textVersion"}`: publishes. `200` as the details; `409 failed-precondition` (reason `retention-required`, with the
  `missing` ones) while a retention period is not set.

Other errors as for the [help text](#help-text). The routes exist only where the generated project config has `appUrl`.

#### Setting lists ####

The lists of the admin area that change entry by entry, locked for clients like the
[settings](#settings-with-one-value). Each change answers the whole list and may be repeated; the Cloud Functions
push the list to the [customs](#customs) app as before (the aircraft lists as the home-based aircraft).

* `GET /api/settings/customs-self-declaration-emails` (admin): `200 {"emails": ["pilot@example.com", ...]}`
  (`/settings/customsSelfDeclarationEmails`).
* `PUT` and `DELETE /api/settings/customs-self-declaration-emails/<email>` (admin): adds or removes the address,
  URL-encoded in the path, lower-cased; at most 100. `200` with the list.
* `GET /api/settings/invoice-recipients` (admin): `200 {"recipients": [{"name": "...", "emails": [...]}, ...]}`
  (`/settings/invoiceRecipients`).
* `PUT` and `DELETE /api/settings/invoice-recipients/<name>` (admin): adds the recipient without addresses, or
  removes it with them; the name trimmed, 1 to 200 characters; at most 100 recipients. `200` with the list.
* `PUT` and `DELETE /api/settings/invoice-recipients/<name>/emails/<email>` (admin): adds or removes an address of
  the recipient, compared without case; at most 100 per recipient. `200` with the list.
* `GET /api/settings/club-aircraft` and `/api/settings/home-base-aircraft` (user, also guest and kiosk):
  `200 {"registrations": ["HBABC", "HBKOF", ...]}`, sorted (`/settings/aircrafts/club` and `/homeBase`). Fees,
  reports and the movement list tell these aircraft apart.
* `PUT /api/settings/club-aircraft/<registration>` (admin, also `home-base-aircraft`): adds the registration,
  capitals and digits only (lower case is raised), at most 20 characters; at most 1000 per list. `DELETE` removes
  it exactly as stored, also an entry of another shape written by an earlier version. `200` with the list.

Errors as for the [read access](#read-access): `400 invalid-argument` (`details.validationErrors` with the reason
`invalid` for the field `email`, `name` or `registration`), `401 unauthenticated`, `403 permission-denied`,
`404 not-found` (reason `recipient-not-found`), `409 failed-precondition` (reason `too-many-entries`) and
`500 internal`.

#### Aircraft register and aerodromes ####

The registers the app offers in its dropdowns, written once a week by the scheduled functions
`scheduledAircraftListUpdate` and `scheduledAerodromesUpdate` and locked for clients (`/aircrafts`,
`/aerodromes`). Every signed-in user reads them, guest and kiosk sessions included. The answers are compressed
with gzip and may be kept by the browser for an hour (`Cache-Control: private, max-age=3600`); an instance of the
function reads the database at most every five minutes.

* `GET /api/aircraft-register`: `200 {"aircraft": [{"registration": "HBKOF", "type": "DR40", "category":
  "Flugzeug", "mtow": 1000}, ...]}`, sorted by registration (without the hyphen).
* `GET /api/aerodromes`: `200 {"aerodromes": [{"icao": "LSZT", "name": "LOMMIS", "country": "CH", "timezone":
  "Europe/Zurich"}, ...]}`, sorted by code.
* `GET /api/aerodromes/<icao>`: `200 {"aerodrome": {...}}`, or `404 not-found` (reason `aerodrome-not-found`).
  The wizard asks to confirm a location that is no known aerodrome.

Fields the register does not hold are left out. Errors: `400 invalid-argument` (the field `icao`, 2 to 8 capitals
or digits), `401 unauthenticated`, `404 not-found` and `500 internal`.
