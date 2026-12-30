# Configuration

## Projects

All project configurations are located in the `projects` directory. There is one JSON file for each
project.

A project can extend another one with `"extends": "<project>"`: its top-level properties replace those of the
base project as a whole, and each of its environments is merged into the base project's environment of the same
name. This is meant for build variants of one Firebase project, such as `cypress-testing-api` (the second Cypress
run, the same configuration under another title), and for `cypress-sessions` (the session run of Cypress on the
emulators, see `cypress/CYPRESS_TESTING_SETUP.md`). The deploy workflows read `privacySettings` from the project file directly, so a
deployed tenant should not use `extends`.

## Properties

* `aerodrome`
  * `name`
  * `ICAO`
  * `referencePoint`
  * `timeZone`
  * `runways`
  * `noRunwayIfHelicopter`
  * `departureRoutes`
  * `arrivalRoutes`
  * `landingFees`
  * `goAroundFees`
* `environments`
  * `test`
  * `production`
* `theme`
* `themeColor`
* `title`
* `enabledFlightTypes`
* `paymentMethods`
* `departureCommitRequirements`
* `confirmPassengerCountAbove`
* `reportApiEnabled`
* `centralLogin`
* `centralLoginOnly`
* `firebaseAuth`
* `customsSelfDeclarationEnabled`
* `ppr`
* `movementDetectionEnabled`
* `movementDetection`

### `aerodrome`

#### `name`

Human readable name of the aerodrome. Required: the functions deploy fails without it.

Example: `"Lommis"`

#### `ICAO`

ICAO code of the aerodrome.

Example: `"LSZT"`

#### `referencePoint`

The aerodrome reference point (ARP, see the AIP) in WGS 84 degrees, `{lat, lon}` with exactly these two numbers.
The pilot app gets it as the aerodrome's `location` (`GET /api/app/config`, see «Pilot app» in the README).
Optional: without it the pilot app gets the reference point of `movementDetection`, if the project has that
block, else `null`. A value in another form fails the functions deploy. Set on `lsze` (the point of its movement
detection) and `lszm`.

Example (Mollis, AIP 47°04'43"N 009°03'54"E): `{ "lat": 47.0786, "lon": 9.065 }`

#### `timeZone`

The aerodrome's IANA time zone, for the pilot app (`GET /api/app/config`). Optional: without it the pilot app gets
the time zone of `movementDetection`, if the project has that block, else `Europe/Zurich`. An unknown time zone
fails the functions deploy.

Example: `"Europe/Zurich"`

#### `runways`

Array of all runways of the aerodrome. Each runway is described with `name` and `type` (`A` for asphalt,
`G` for grass); the type is reported in the airstat report.

Where the runways have more than one type, e.g. the asphalt runway 05/23 and the grass runway 05R/23L of `lspl`,
the PPR request form (see `ppr`) asks the pilot for the runway: one choice per type with the names of its runways,
e.g. «Hartbelag (05/23)» and «Gras (05R/23L)». The types `A` and `G` have a label, others are shown as they are.

Example: `[ { "name": "06", "type": "G" }, { "name": "24", "type": "G" } ]`

#### `noRunwayIfHelicopter`

With `true`, helicopters (aircraft category `Hubschrauber` or `Eigenbauhubschrauber`; a movement without category by
its registration, `HBX…` or `HBZ…`) are asked for no runway: the movement wizards hide the field, the movement API
requires none (README, «Movement writes»), and the PPR request form, where it asks for the runway (see `runways`),
asks helicopters for none. Disabled by default.

Example: `true`

#### `departureRoutes`

Array of all departure routes. Each route is described with `name` and `label` (both required: the functions deploy
fails without them).

Example:

```json
[
  {
    "name": "south",
    "label": "Sektor Süd"
  },
  {
    "name": "matzingen",
    "label": "Matzingen"
  }
]
```

#### `arrivalRoutes`

Array of all arrival routes. Each route is described with `name` and `label`.

Example:

```json
[
  {
    "name": "north",
    "label": "Sektor Nord"
  },
  {
    "name": "south",
    "label": "Sektor Süd"
  }
]
```

#### `landingFees`

Configuration of the landing fees is structured as follows:

1. map of flight types (and `default` as default for all flight types which aren't handled explicitly)
2. `club` | `homeBase` | `default`
3. Array of MTOW ranges with fee consisting of the properties `mtowMin` (optional), `mtowMax` (optional) and `fee`.

Minimal configuration example for fee of `10` for all flight types, aircraft origins and MTOW ranges:

```
"default": {
  "default": [
    {
      "fee": 10
    }
  ] 
}
```

Example configuration for LSZT (Lommis):

Definition for humans:

|                                     |	MTOM 0 - 750 kg | MTOM 751 - 1499 kg | MTOM > 1500 kg |
|-------------------------------------|-----------------|--------------------|----------------|
| Clubflugzeuge Schulung (exkl. MwSt) |       CHF 11.00 |          CHF 15.00 |              - |
| Alle anderen Flugzeuge (inkl. MwSt) |       CHF 16.00 |          CHF 20.00 |      CHF 50.00 |

Configuration:

```json
{
  "instruction": {
    "club": [
      {
        "mtowMin": 0,
        "mtowMax": 750,
        "fee": 11
      },
      {
        "mtowMin": 751,
        "fee": 15
      }
    ],
    "default": [
      {
        "mtowMin": 0,
        "mtowMax": 750,
        "fee": 16
      },
      {
        "mtowMin": 751,
        "mtowMax": 1499,
        "fee": 20
      },
      {
        "mtowMin": 1500,
        "fee": 50
      }
    ]
  },
  "default": {
    "default": [
      {
        "mtowMin": 0,
        "mtowMax": 750,
        "fee": 16
      },
      {
        "mtowMin": 751,
        "mtowMax": 1499,
        "fee": 20
      },
      {
        "mtowMin": 1500,
        "fee": 50
      }
    ]
  }
}
```

#### `goAroundFees`

Same structure for the go arounds as for the landings. If no go around fees are defined, the pilots won't be charged
for go arounds.

#### `landingFeesStrategy`

The tariff code in `src/util/landingFeeStrategies/<name>.ts` (e.g. `lsze`), used instead of `landingFees` and
`goAroundFees`. The app computes the fees while the pilot records an arrival and saves them with it.

Arrivals recorded without fees (e.g. through the movement API by the Open Digital MCP hub) are priced by the server
when the database holds the strategy under `/settings/landingFeesStrategy` (set it in the Firebase console). The
function `computeArrivalFeesOnWrite` then recomputes the fee fields of every arrival that is written, from the app or
the API, with MTOW and category from the aircraft register where the registration is known, and records where they came
from in `aircraftDataSource` (`registry` or `manual`). Only strategies ported to `functions/fees/landingFeeStrategies`
can be used this way: `lspl`, `lsze`, `lszm` and `lszo`, and `default` for a project without a strategy of its own:
its `landingFees` and `goAroundFees` (top level, as the app has them; e.g. `lszt`), which the functions get with the
generated config (`feeTables`, validated by `tasks/generateServerConfig.js`). Each has a parity test against the app's
tariff. `default` without `landingFees` prices nothing (logged, like an unknown strategy). Arrivals stored before are
priced at their next change.

The payment of the landing fee uses the same computation (`functions/fees/serverFees.js`): a card or online payment
charges only the fee the server computes, and completes the arrival only when the paid amount is that fee. With an
unknown strategy, or a tariff without a fee for the arrival, no card or online payment is offered or can be started
(`fee-not-computable`); the payment still shows the stored fee and cash and invoices can be chosen. A failing
database read is not such a case: the request fails (500) and can be retried. Without the database strategy the amount is
the fee the app stored, which clients can write; see Paying the landing fee in the README.

### `environments`

Description of the environments. Each environment description consists of the following properties:
* `firebaseProjectId`: The Firebase project. Required: the functions deploy fails without it.
* `firebaseDatabaseUrl`: The URL of the Realtime Database.
* `firebaseApiKey`: The Firebase web API key.
* `functionsOrigin`: Where the app calls the Cloud Functions (`src/util/functionsUrl.ts`, the build constant
  `__FUNCTIONS_ORIGIN__`). Leave it out: the app then calls
  `https://europe-west1-<firebaseProjectId>.cloudfunctions.net`, as always. Only an emulator-only project
  (`firebaseProjectId` `demo-*`) may set it, and only to the functions emulator on the same machine,
  `http://127.0.0.1:<port>/<firebaseProjectId>/europe-west1` (or `localhost`), as `cypress-sessions` does (the
  session run of Cypress). Any other value fails the build of the app and the functions deploy
  (`buildFunctionsOrigin` of `tasks/generateServerConfig.js`), so the config of a deployed project can never point
  the app elsewhere.
* `appUrl`: The https origin the app is served from, e.g. `https://lspl-test.web.app` (no path, query or fragment).
  The production instances are served at `https://<project>.flightbox.aero`, e.g. `https://lspl.flightbox.aero`.
  The aerodrome's e-mail about an open PPR request links to the request in the admin area, and the pilot's PPR e-mails
  link to the status of the request. Required where `ppr` is on (the deploy fails without it): a pilot who requested
  without login (see `ppr`) follows the request by these links only. Optional otherwise; a value in another form
  fails the deploy. The pilot app gets it (`GET /api/app/config`), without `appUrl` as
  `https://<firebaseProjectId>.web.app`.

#### `test`

Description of the test environment.

#### `production`

Description of the production environment.

A property set in an environment replaces the top-level property of the same name in the app's configuration
and in the functions' generated configs (`reportApiEnabled`, `memberManagement`,
`maskContactInformation`, `movementDetectionEnabled`, `movementDetection`, `aerodrome`, `centralLogin`, `themeColor`, `appUrl`,
`departureCommitRequirements`; for PPR `ppr`, `themeColor`, `appUrl` and the aerodrome's
`name`, `runways` and `noRunwayIfHelicopter`), e.g.
`"reportApiEnabled": true` in `test` only. `movementDetectionEnabled` and `movementDetection` are only ever set in
`environments.test` (see below), so production cannot enable them by accident. `theme`, the landing and go-around
fees and `privacySettings` are
always read from the top level.

`enabledFlightTypes`, `loginForm` and `lockOnDateTime` must be set at the top level: the movement API checks
them with one value per project, for every environment, so the functions deploy fails when an environment
sets one of them. For the same reason (the movement API runs on every project), an environment-level `aerodrome` may not change the `ICAO`, the runway names or the departure and arrival route
names of the top-level one.

### `theme`

The name of the theme to use (must exist in the `theme` directory in the project root). The default theme is "lszt".

### `themeColor`

The main colour of the theme as a hex colour (`#rgb`, `#rrggbb` or `#rrggbbaa`) or a CSS colour name; keep it the same
as the theme's main colour. The browser's theme colour and the web app manifest use it, and so do the header and the
button of the PPR e-mails. A value in another form fails the deploy. The pilot app gets it as `#rrggbb`
(`GET /api/app/config`; `#rgb` written out, `null` for the other forms or without a colour).

Example: `"#027ABB"`

### `title`

The title of the browser window.

Example: `"MFGT Bewegungen"`

### `enabledFlightTypes`

A list of the enabled flight types.

Available flight types: `private`, `commercial`, `instruction`, `aerotow`, `paradrop`, `glider_private_aerotow`,
`glider_private_winch`, `glider_private_self`, `glider_instruction_aerotow`, `glider_instruction_winch`,
`glider_instruction_self`, `military`, `sar`.

Enabled by default (`projects/default.json`): `private`, `instruction`.

The pilot app gets them in the configured order (`GET /api/app/config`); the web app shows them in its own order.

Example: `["private", "commercial"]`

### `paymentMethods`

How a landing fee can be paid: a list of `card` (card terminal), `checkout` (online payment through Stripe), `cash`,
`card_external`, `twint_external` and `invoice`. An entry is a name, or an object with the `name` and an
`authCondition`: `kiosk` offers the method at the kiosk only, `notKiosk` everywhere else.

An online payment (`checkout`) offers every payment method that is active in the aerodrome's Stripe account. An entry
of `paymentMethods` may limit it with `paymentMethodTypes`, a list of Stripe's names, and there may be several, each a
button of its own:

```json
"paymentMethods": [
  { "name": "checkout", "authCondition": "notKiosk" },
  { "name": "checkout", "authCondition": "kiosk", "paymentMethodTypes": ["twint"] }
]
```

- The types have to be active in the Stripe account, else the payment fails at once.
- An entry with one type is named by `arrival.payment.checkoutTypes.<type>` in `src/locales/`. Without that text, or
  with several types, it is named like the unlimited online payment («Direkt zahlen»).
- No caller may be offered the same method twice; `tasks/generateServerConfig.js` refuses such a configuration.
- `options` of the payment API names the limit (`{method: 'checkout', paymentMethodTypes: ['twint']}`), and the choice
  sends it back; only what is configured is accepted. The `/card-payments` entry carries it as a set
  (`paymentMethodTypes: {twint: true}`). A payment service that does not know the field offers every method.

### `departureCommitRequirements`

What a pilot confirms before recording a departure (the departure wizard's last dialog). Each entry is
`{"de": "...", "en": "..."}` (`en` optional, the German text otherwise), optionally with `styles` (CSS properties
for the entry, e.g. a red warning), or a plain string shown in every language. The pilot app gets the texts without
the styles (`GET /api/app/config`); an entry without a German text fails the functions deploy.

Default (`projects/default.json`): five requirements (valid documents, mass and balance, runway length, recency for
passenger flights, pre-flight check).

Example: `[{ "de": "Meine Ausweise sind gültig.", "en": "My documents are valid." }]`

### `confirmPassengerCountAbove`

Above how many passengers the departure and arrival wizards ask the pilot to confirm the count before going on
("Sie haben 22 Passagiere eingegeben. Stimmt das?"), to catch typos such as 22 for 2. Like the question for an
unknown aerodrome, the pilot changes the entry or confirms it, so larger counts can still be recorded. Only the app
asks; the database and the functions take any count. Not set by default: the wizards never ask.

Example: `10`

### `reportApiEnabled`

Enables the airstat report API (`GET /api/v1/reports/airstat`) in the Cloud Functions, the API key
endpoints and the "API-Zugriff" tab in the admin area, where admins create the keys for external programs.
Disabled by default.

The export tab of the admin area (airstat, landings, yearly summary, invoice recipients) does not depend on this
flag: it reads its data through the admin routes of the API on every project (README, «Admin reports»); its airstat
CSV comes from the same engine as the report API.

The functions get this flag and the aerodrome data they need from `functions/project-config.generated.json`, which
the deploy writes with `node tasks/generateServerConfig.js <project> <test|production> <file> [<Firebase project>]`
(with the Firebase project given, a config for another project fails instead of being ignored at runtime).
The generated config holds only whitelisted fields: the feature flags, `memberManagement`, `loginForm`,
`maskContactInformation`, `lockOnDateTime`, `enabledFlightTypes`, the aircraft category names, the payment methods, `homebasePayment`,
`themeColor`, `appUrl`, the texts of `departureCommitRequirements`, `centralLogin` (if set), `movementDetection`
(with its flag) and, of the `aerodrome`, the `ICAO`, `name`, time zone and reference point, the runways (name and
type) and the names and labels of the departure and arrival routes. The functions use it whenever it was generated
for their Firebase project, also without a feature flag: every instance answers `GET /api/app/config` from it.
Where `maskContactInformation` is true, the movement list of the app (`GET /api/app/movements/list`, README
«Movement list of the app») masks the e-mail address and phone of others' movements for everybody but admins, as
the app's list shows them.

Example: `true`

### Movement writes through the API

Not a property: on every project the app saves every movement (creating and editing departures and arrivals, and
the customs form link) through the API of the Cloud Functions (README, «Movement writes»). The functions check
each write (`functions/movements/domain`: required fields, formats, runways, routes, flight types, ownership,
movement lock) and derive `negativeTimestamp`, `createdBy` and `createdBy_orderKey` themselves. On top of
these they check what the app's wizard requires (`functions/movements/domain/checkAppRules.js`),
so that other API clients (the Open Digital MCP hub) cannot record movements the app would not: a runway, except
for helicopters where `aerodrome.noRunwayIfHelicopter` is set, and a flight type that exists for the aircraft
category (e.g. `glider_*` only for gliders; reason `not-for-aircraft-category`). A new movement is checked as a
whole; a change only in what it writes, so movements stored before without a runway can still be changed. They
write with the Admin SDK: these checks decide, as the database rules lock the database for every client.

In the app (`src/modules/movements/remoteApi.ts`), the writes go to
`https://europe-west1-<firebaseProjectId>.cloudfunctions.net/api/app/movements/...` with the user's ID token,
like the app's other API calls, so they work the same from `npm start` (the webpack dev server has no proxy for
`/api`) and from Firebase Hosting; with `npm start --project=lsze` they go to the functions of `lsze-test`. A
rejected write shows the "Speichern fehlgeschlagen" dialog with what the failure means and the API's message
below it (e.g. `Movement is locked`, or `Validation failed: runway`). Differences to direct database writes:

* Offline nothing is sent ("Keine Verbindung: Die Bewegung wurde nicht gesendet. ...") and nothing is queued;
  a database write waited and was sent once the connection was back. The entries stay in the wizard; saving
  again sends them.
* After 70 s without an answer the app gives up (the function itself times out after 60 s). A new movement is
  created with `POST`, which is not idempotent: after a network error, a timeout or a server error the app says
  that it is unknown whether the movement was saved and asks to check the list before saving again. Guest and
  kiosk cannot open the list, so they are asked to save again instead; a duplicate this may cause is removed by
  the aerodrome staff (creates have no idempotency key yet). An edit can safely be saved again, and the app
  says so.
* A "Wird gespeichert ..." notice is shown while saving, further clicks on "Speichern" are ignored, and the
  wizard cannot be left until the save has ended (the back button and links do nothing; the browser asks before
  a reload).
* The customs form opens as soon as the customs service has answered; its link is stored on the movement
  afterwards. If that fails it is logged and not queued.
* The payment method of an arrival is not part of these writes: on every project the app chooses it through
  the payment API (README, «Paying the landing fee»), which records it before it answers.
* Updating a movement that does not exist (any more) fails with `404` ("Diese Bewegung gibt es nicht mehr");
  the database created it if the rules allowed the write.
* The server sets `negativeTimestamp`, `createdBy` and `createdBy_orderKey`; the values of the app are ignored.
* A flight type that does not fit the aircraft category is refused; the wizard now shows it at the flight type
  field.
* A revoked or disabled account cannot save, even with an ID token that has not expired yet.

**Deploy order:** the functions must serve the routes before an app that calls them. Both deploy workflows
(`.github/workflows/firebase-hosting-dev.yml` and `firebase-hosting-prod.yml`) deploy the functions first, then
build and deploy hosting and the rules, in the same job. A deploy whose functions config fails (e.g. a
`firebaseProjectId` mismatch) stops before hosting. Functions without a valid generated configuration answer
`500` to every save. The database rules lock the whole database for clients (`firebase-rules-template.json`:
`.read` and `.write` `false` at the root, below it only indexes: those of the functions' queries and three kept
from before, `/aircrafts` on `type`, `/aerodromes` on `name`, `/messages` on `negativeTimestamp`). Only an app
that still reads or writes the database directly fails then: one loaded before the app went through the API for
everything (PR I3a) and not reloaded since. The app reloads itself at local midnight (`src/app.tsx`), and its
service worker takes a new version at once (`skipWaiting`), so after one night no open tab or kiosk runs such an
app any more.

The database triggers (fees, payment status, associated movements, lock date) run as before.

### `centralLogin`

Lets the movement API (README, «Movement writes») and the pilot's profile (`GET /api/app/profile`, and with
`profileUrl` also `PUT /api/app/profile`, see «Pilot app» in the README) accept access tokens of the central login
(the Flightbox account of the Flightbox pilot app, `odch/flightbox-app`), next to the Firebase ID tokens of the app.
The pilot app (`app.flightbox.aero`) and its MCP endpoint for AI clients (Claude etc.) use them to record departures
and arrivals for a pilot at every Flightbox aerodrome: the app exchanges the pilot's token at the login (token
exchange, RFC 8693) for a token for exactly this instance and calls `POST/PATCH /api/app/movements/...` with it, and
`GET /api/app/movements?from=&to=` to list movements.

```json
"centralLogin": {
  "issuer": "https://<login origin>",
  "jwksUri": "https://<login origin>/oidc/jwks",
  "audience": "flightbox-lsze-test"
}
```

* `issuer`: origin of the login, without a trailing slash; only tokens whose `iss` is exactly this are checked
  as login tokens, all others go through Firebase as before.
* `jwksUri`: the login's signing keys (cached for 10 minutes, refetched when a token names an unknown key).
* `audience`: the name of this instance at the login; a token for another instance is rejected.
* `webClientId` (optional): the client of this instance's web app at the login, for the silent sign-in (below).
* `profileUrl` (optional, needs `webClientId`): where the pilot app answers a pilot's profile, `https://<app
  origin>/flightbox/profile`; the silent sign-in then takes the pilot's name, phone and aircraft over (below).

#### Silent sign-in (`webClientId`)

With `webClientId`, a pilot who is signed in to the login (e.g. through the pilot app) is signed in to this
instance's web app without a page. A visitor without a session is sent to the login once per browser tab
(`<issuer>/oidc/auth` with `prompt=none`, `scope=openid email`, PKCE S256, `state` and `nonce`); the login sends
them back to `<appUrl>/central-sign-in` at once, with a code if they are signed in there and with
`error=login_required` otherwise, and the app shows its login page as before. The code is redeemed by the api
function (`POST /api/auth/central`, `functions/centralSignIn`) with the PKCE verifier the page kept: it checks the
ID token (ES256, `iss`, `aud` = `webClientId`, `nonce`), reads the verified address from the login's userinfo and
answers a Firebase custom token for the user with that address, created if needed, exactly as the e-mail code
sign-in does (an address on the shared guest or kiosk user: below). Not for kiosk, guest and on-site links (`kt`,
`t`, `guestOnly`), not offline, only on the origin of `appUrl`, and not after the pilot signed out of this web app
(until their next sign-in here). Needs `loginForm` `email`. The login must register the client with this redirect
URI (`FLIGHTBOX_WEB_CLIENTS` in `odch/flightbox-app`, services/login), e.g.
`flightbox-web-lsze-test=https://lsze-test.web.app/central-sign-in`; LSZE, LSZM, LSPL, LSZO and LSZT have it on test,
LSPL in production too.

An address that is set on the shared guest or kiosk user (their sessions can set one with the public API key) never
signs in as that session: here or with an e-mail code it is moved off the shared user, which gets a random
placeholder address in the domain `shared-session.invalid`, and its owner gets an own user
(`functions/auth/verifiedUser.js`). The release does not delete the shared user or revoke its tokens itself;
Firebase may end its sessions as for any change of address. If the address cannot be moved, the sign-in is refused
(`401` here, like a wrong code with an e-mail code).

While the guest or kiosk user carries an address (the one its sessions set, or the placeholder after a release), the
movement API takes that address as the owner of the movements these sessions record: every
guest (or kiosk) session can list, read, change and delete them, with the names, phones and e-mail addresses in
them. Movements recorded under a parked address belong to its owner after the release. So after the warning
`Moved an address off a shared session` (it names the uid, `guest` or `kiosk`), delete that user in Authentication
in the Firebase console: the next guest or kiosk sign-in creates it again without an address, and the shared
sessions signed in at that time sign in again once.

A link with `?signIn=central` (the pilot app's «Flightbox … öffnen») asks for the sign-in: the request goes
without `prompt=none`, also after the pilot signed out here and in a tab that tried already. A pilot signed in to
the login is signed in at once; anyone else sees the login's page (passkey or e-mail code) and comes back signed
in, or to the login page here when they cancel. The parameter is removed from the URL first, so a reload does not
ask again. Not for kiosk, guest and on-site links, not offline; a visitor signed in here stays signed in as is.

#### Sign-in tokens of the pilot app

The pilot app's link also carries a sign-in token in the fragment (`<appUrl>/?signIn=central#signInToken=<jwt>`,
so it reaches no server, log or `Referer`): it signs the pilot in without the login's session, which an installed
pilot app (iOS keeps its cookies apart from the browser's) or a browser blocking cookies does not have. The
pilot app gets it from the login by token exchange with its own sign-in, for this instance only, where the login
allows the scope `sign-in` for this instance (`EXCHANGE_TARGETS` in `odch/flightbox-app`); never for an MCP
client. `GET /api/app/config` answers `centralLogin.signIn: true` where this works (the instances with
`webClientId`).

The page takes the token from the URL before anything reads it (Sentry redacts `signInToken=` and `profileToken=`
all the same) and
sends it to the api function (`POST /api/auth/central/token`, `{token}`), which accepts only a JWT (`typ`
`at+jwt`, ES256, a key of the login's JWKS) with `iss` = `issuer`, `aud` exactly `audience` (this instance),
`scope` exactly `sign-in` (no other scope: API tokens are no sign-in tokens, and the API accepts no sign-in token),
the pilot app acting for itself (`act` = `{client_id}` of the token's `client_id`, no nested `act` as a token of
an MCP client would carry), a verified address, a `jti`, at most 2 minutes from `iat` to `exp` (as the login
issues them) and not expired.
Each `jti` signs in once: the function takes it in `centralSignInTokens/<jti>` (`{expiry}`, a database
transaction, before the sign-in; no client may read or write there, see `firebase-rules-template.json`) and
removes entries a minute after their token expired. It then answers a Firebase custom token for the user with that
address, as the silent sign-in does (the profile comes with the profile token, below). A token that does not hold is
answered `401` and logged with the reason, never the token; the page then asks the login as above. Not for kiosk,
guest and on-site links; a visitor signed in here stays signed in as is.

Anyone with an account can have such a token for themselves and send the link to someone else, who would be
signed in to that account (login CSRF). So the page redeems a token at once only for the account last signed in
here in this browser (any personal sign-in with a verified address, also a restored session; kept in `localStorage` as
a SHA-256 digest of the address, also after a sign-out). For any other account it first asks the visitor to
continue as the token's address (read from the token without checking it; the function checks it): «Fortfahren»
redeems the token, «Abbrechen» shows the login page without redeeming it. Like Google's «Continue as», this asks
once per browser (and instance: each has its own origin) and again only for another account.

With `profileUrl`, the request asks for `scope=openid email pilot-profile:read`. The login then answers, next to the
ID token (which carries the verified address in that case), an access token for the pilot app's profile (5 minutes),
and the function reads the profile at `profileUrl` with it: where the pilot has first and last name in the pilot app,
it writes them, the phone, the pilot's aircraft (the app's favourites, up to 20) and the verified address to
`profiles/<uid>`, replacing what was there (no phone or aircraft in the app: none here), drops the single-aircraft
fields of old profiles and sets `centralProfileSyncedAt` (ISO time; only the functions write it; `/profiles` is
locked for clients and `PATCH /api/users/me/profile` does not accept it). A pilot without a profile in the app gets
one first (below) or keeps theirs. Reading or writing the profile never fails the sign-in: the function logs a warning
(`Central profile not taken over`, without token or profile) and signs the pilot in. LSZE, LSZM, LSPL, LSZO and LSZT
have it on test (`https://app.dev.flightbox.aero/flightbox/profile`), LSPL in production too
(`https://app.flightbox.aero/flightbox/profile`).

The app's profile comes into being by itself: asked for the profile of a pilot who has none there, or none with first
and last name, the pilot app makes it of what the pilot saved at the aerodromes (`GET /api/app/profile` of every
instance it knows) and sends it to those where the pilot saved something (`PUT /api/app/profile`, below), to no other.
So a pilot who saved name, phone and aircraft at one aerodrome has them at the next one they open, without doing
anything, and from then on one profile for all. This first time takes some seconds longer; the function waits up to
20 s for the app. The app makes none where no aerodrome has a name for the pilot or one of them does not answer; the
next sign-in tries again.

After that the pilot app keeps the profile the same: when the pilot completes its welcome step with a new profile or
changes name, phone or aircraft in the app, it sends the profile here (`PUT /api/app/profile`, see «Pilot app» in the
README) to each instance whose `GET /api/app/config` answers `centralLogin.profileSync: true` (the instances with
`profileUrl`; only they have the route, elsewhere the web app edits the profile itself and a `PUT` gets the HTML
`404` of an unknown route, not a JSON error). The profile of the app user with the login's verified address follows
(Firebase mode: the user with that address, if it is verified and the user neither disabled nor the guest or kiosk
user; session mode: the address's key), also one the sign-in did not take over (kept here alone: entered after a
sign-in with an e-mail code, or before the pilot had a profile in the pilot app): once the pilot has first and last
name in the pilot app, the app's profile is the original, and the first request replaces name, phone and aircraft
here with the app's and the e-mail address with the login's verified one, and sets `centralProfileSyncedAt`, as the
sign-in does, without asking. A pilot without a profile here gets none. Where that fails, the next silent sign-in or
link of the pilot app (below) takes the profile over again. The login must allow the scope `profile:write` for this
instance (`EXCHANGE_TARGETS` in `odch/flightbox-app`).

A pilot the pilot app's link signs in (sign-in token, above) or finds signed in here has not passed the silent
sign-in, so the link carries a profile token next to the sign-in token (`#signInToken=<jwt>&profileToken=<jwt>`)
where `GET /api/app/config` answers `centralLogin.profileToken: true` (the instances with `profileUrl`). The pilot
app gets it from the login by token exchange with its own sign-in: an access token for its profile endpoint
(`profileUrl`) with the scope `pilot-profile:read` alone, for 2 minutes, never for an MCP client. The page takes it
from the URL with the sign-in token and keeps it in memory only. At the first personal session (signed in by the
link or before), it sends it with the session's Firebase ID token to the api function (`POST
/api/auth/central/profile`, `Authorization: Bearer <ID token>`, `{token}`) where the session's address is the token's
(read without checking the token), and drops it otherwise. The function accepts it only as for a
sign-in token, with `aud` exactly `profileUrl` and `scope` exactly `pilot-profile:read`, and only for a session with
a verified address equal to the token's (`403` otherwise, logged with the reason, never the token; no guest or
kiosk session). It then reads the profile at `profileUrl` with the token and takes it over as the silent sign-in
does (`{applied: true}`; `{applied: false}` where the pilot has no profile in the app, keeping theirs); the page
loads the profile only after that. A link of one pilot thus never changes another's profile. The token is not redeemed once:
within its 2 minutes it reads the same pilot's profile again, no more.

A pilot who is signed in here already and comes without such a link passes neither. Where their profile here is empty
(no name, phone or aircraft) and not the pilot app's, `GET /api/users/me/session` answers
`centralProfileWanted: true` (only on an instance with `profileUrl`, never for guest and kiosk), and the web app asks
for the pilot app's profile when it opens, before it shows anything. It checks that the login answers (its discovery
document, at most 10 s), goes there as the silent sign-in does (`prompt=none`, the same client and scopes) and comes
back to the same page with a code, which it sends with the session's token to `POST /api/auth/central/profile`
(`{code, codeVerifier, nonce}`). The function redeems the code as at the sign-in but signs no one in: it takes the
profile over, as with the profile token, only where the address of the account signed in at the login is the
session's verified one (`403` otherwise), and only while the profile here is still empty (`{applied: false}`
otherwise), so it never replaces what the pilot saved here. The page starts once that is done; it waits for the
function at most 15 s, and starts as before when anything fails. A browser asks at most once a minute and three times
a day, the silent sign-in's requests included, and not after the pilot signed out here. «Profil» asks in the same way
before it shows the form, at most once a minute, for a pilot who saved their data at another aerodrome meanwhile.

On an instance with `profileUrl` the e-mail address of a profile is the one the pilot signs in with, also of a profile
kept here alone: the profile page shows it read-only, as the pilot app does. A pilot who wants another one for a
movement or a message enters it there; the profile does not keep it. Only in a session without an address (sign-in
with user name and password) it stays the pilot's to change.

In the web app, for such a profile (`centralProfileSyncedAt` set, on an instance with `profileUrl`) «Profil» opens
the pilot app's profile page (`/profile` on the origin of `profileUrl`) in place of the one here. After a departure
or arrival with an aircraft the profile lacks, it asks as for any profile («HBXYZ im Profil speichern?») but saves
nothing here: «Speichern» opens the pilot app's aircraft page in a new tab, its add form filled with the movement's
aircraft, each value only when the movement has it
(`/profile/aircraft?immatriculation=HBXYZ&aircraftType=C172&mtow=1043&aircraftCategory=Flugzeug#add-aircraft`). The
pilot adds it there, and the pilot app sends the profile to every instance that takes it (above). The web app reads
the profile again each time the pilot comes back to its tab and says that the aircraft is saved once it is there. It
also takes the profile it reads at the start of each departure or arrival, so a page opened before a change in the
pilot app has it from then on. An aircraft the pilot app has but the profile here lacks (added through an MCP client,
which sends nothing, or after a send that failed) comes here in the same way, or with the next change in the pilot
app or the next sign-in here. Until the profile is loaded, the question is not asked at all, for any profile: the
page does not know yet what it holds. Nor does the web app ask, after the sign-in, whether to add a passkey
(`passkeysEnabled`): the pilot signs in with the pilot app's account, which has its passkeys. Passkeys added here
before keep working at the login page here.

Signing out here ends neither the session at the login nor the silent sign-in on other instances: a browser still
signed in there (e.g. a shared computer where a pilot left the pilot app without signing out) signs in as that pilot
here, admin rights included, on other instances and here through a link with `?signIn=central`. For the same reason, revoking a user's Firebase sessions does not lock them out while
they are signed in to the login: disable their Firebase user (or their login account) instead.

Accepted are JWTs (`typ` `at+jwt`) signed with ES256 that carry a verified e-mail address (`email`, `email_verified`)
and at least one of the scopes `movements:write` (needed to write), `movements:read` (needed to list), `profile:read`
(needed for the pilot's profile), `profile:write` (needed to send the pilot app's profile, only to the pilot app
itself), `ppr:read` and `ppr:write` (PPR requests, where `ppr` is on, only to the pilot app itself as well); a route answers `403` (`insufficient-scope`) to a token without the scope it needs, so a token with
`profile:read` alone reaches no movement route. The caller is the pilot with that address: for writes and reads the
movement API itself checks ownership exactly as for a pilot signed in to the app with the same address, so the pilot
sees and edits the same movements either way. The uid is `login:<account id>`; for writes such callers are never
admins, guests or kiosks.

Listing (`GET /api/app/movements?from=<ISO>&to=<ISO>[&type=departure|arrival]`, at most 31 days and 200 movements
per type, `truncated` when there are more): the caller gets what the app shows them. Pilots get their own movements;
admins (`/admins`; for a token of the login the app's Firebase user with the same verified e-mail) and the logins
with read access (a verified e-mail on the list of `/settings/readAccess`, see «Read access» in the README) all of
them. Movements of others come
without personal data, only their operational fields (`functions/movements/domain/readView.js`: aircraft, time,
location, route, runway, counts, fees, payment method and status; not the pilot's name, e-mail, phone, member
number, remarks, route description, customs form or invoice recipient). The server reads the movements (Admin SDK,
whoever created them) and the use cases decide exactly what the caller may read
(`functions/movements/application/listMovements.js`; the cases of `functions/movements/application/testing/apiReadCases.js`
run against every deployed project in `test/rules/movementApiReadCases.rules.js`): all for admins and the logins with read access (and everyone where
access is shared), else only the movements whose `createdBy` is exactly the caller's address (letter case counts;
where logins are personal only a verified address owns movements). The own list is queried by the
caller's order keys, and each row of it is checked, as other addresses can begin with the caller's.
One movement by its key (`GET /api/app/movements/<departures|arrivals>/<key>`, scope `movements:read`) follows the
same rules: `{movement}` as the list would give it, `404` when there is none by that key or the caller may not
read it: the same answer for both.

Each movement has `homeBase`: whether its aircraft is a club or home-base aircraft of the aerodrome
(`/settings/aircrafts/club`, `/homeBase`, which any signed-in user may read in the app; read once per list with
the Admin SDK), as the landing fee and the pairing below see it. A client that suggests the flight back after a
departure expects it only for an aircraft based there. Each arrival also has `landingFeePayable`: whether its pilot pays
the landing fee in Flightbox, as the arrival wizard and the payment API decide (not for a based aircraft unless
`homebasePayment`; Flightbox still computes the fee, which is billed otherwise). A client shows a fee without payment
method as open only where it is `true`.

Each movement has `associatedMovement`, a view of what Flightbox stores for it in `/movementAssociations`
(`functions/associatedMovements`: the movement of the same aircraft it paired it with, the arrival of a
departure or the reverse), filtered by whether the caller may read that movement
(`functions/movements/domain/associatedMovementView.js`): absent while not determined (nothing or something
malformed stored); `{"type": "none"}` when there is none; `{"type", "key"}` as stored when the associated
movement is readable by the caller as above (the caller's own, or any for admins and the logins with read access);
`{"type"}` without the key when it is another pilot's. Both with `"position"`: `"before"` or `"after"`, where the
associated movement lies in time (left out when a time is unknown or both are the same). Flightbox pairs a departure
with the next arrival for circuits and for an aircraft based at the aerodrome (its flight), but a visiting aircraft's
departure with the arrival before it and that arrival with the departure after it (its stay at the aerodrome, not a
flight): clients that show flights take a departure's associated arrival as its flight's only when it lies `after`.
The associations are read by the server (the node is locked for clients), per type one query of the key range of the
listed movements (the few it does not return one by one). For a pilot, an associated movement not in the list
itself is checked with one read of its `createdBy` by the server (at most 10 reads at once): its key is given only
where that is exactly the caller's address; a read that fails counts as not readable. The time of an associated
movement not in the list is read by the server (its `negativeTimestamp`, at most 10 reads at once), also for another
pilot's: only `position` reaches the caller.

Paying the landing fee (`GET`/`POST /api/app/movements/arrivals/<key>/payment`, scope `movements:write`; on
every project): the server decides what the caller may
choose (`functions/movements/domain/paymentOptions.js`, checked per project in
`functions/movements/domain/paymentOptions.projects.spec.js`), and the app's arrival wizard shows exactly that:
payment only when a fee is due and the aircraft is not a club or home-base aircraft unless `homebasePayment`; the
`paymentMethods` whose `authCondition` holds (a caller of the central login is never a kiosk), the card terminal
(`card`) only for local sign-ins (guest and kiosk), invoice once per recipient whose `emails` list the caller's
verified address. `GET`
answers `{due, amount, currency, options, state}` (`state`: `open`, also for a terminal payment not completed,
`pending`, `paid`, `arranged`). `POST {method, invoiceRecipientName?, paymentMethodTypes?}` records the method on the
arrival in a transaction with the Admin SDK (ownership as for the movement writes: the owner, admins, guest and kiosk for arrivals
without owner, everyone where access is shared; the movement lock). For `card` and `checkout` the server then
writes the `/card-payments` entry itself with the Admin SDK (amount = the arrival's `feeTotalGross` in cents). The
terminal (`card`, kiosk sessions) answers `{method, paymentId}` at once; the web app polls
`GET .../payment/<paymentId>` for its status and may cancel it with `POST .../payment/<paymentId>/cancel` (both
Firebase ID tokens only). For `checkout` the server waits up to 10 seconds for the payment service's checkout URL
and answers `{method, checkoutUrl}` (`null` when the service did not answer in time; for Firebase ID tokens also
`paymentId`). `updateArrivalPaymentStatus` marks the arrival paid with the method that was paid. For a caller of
the central login (the pilot app and its MCP) the entry carries `returnTo: 'app'`: the payment service
(odch/flightbox-stripe) then sends the pilot back from the checkout to the pilot app's page of the arrival (its
`APP_RETURN_URL`) instead of this web app, where the pilot is mostly not signed in; without `APP_RETURN_URL` as
before. An online payment of the kiosk carries `kiosk: true`: the payment service first clears the card terminal, if the
aerodrome has one, and closes the checkout page after about 30 minutes. `/card-payments` is closed to clients; only the functions and the payment service write it.

Set it per environment. Only the functions read it (`functions/project-config.generated.json`, validated by
`tasks/generateServerConfig.js`); without it, tokens of the login are rejected like any other unknown token.
Set on:

* `test` of `lsze`, `lszm`, `lspl`, `lszo` and `lszt`, with the dev environment of the pilot app: issuer
  `https://app.dev.flightbox.aero`, keys `https://app.dev.flightbox.aero/oidc/jwks`, audiences
  `flightbox-<project>-test` (e.g. `flightbox-lspl-test`).

No production environment sets it yet. There it would be the pilot app's production: issuer
`https://app.flightbox.aero`, keys `https://app.flightbox.aero/oidc/jwks`, audience `flightbox-<project>-prod`.

The login gives each of these audiences the scopes `movements:write movements:read profile:read`. For landing fees on
arrivals recorded through the API, the instance also needs `/settings/landingFeesStrategy` (see
`landingFeesStrategy`).

### `centralLoginOnly`

The login page offers the central login alone (the Flightbox account of the pilot app, see `centralLogin`): a
text on the account, a button «Anmelden» and the hint that an account is created at the first sign-in, in place of
the e-mail code and the passkeys of this instance. The button sends the request of the silent sign-in without
`prompt=none` (as a link with `?signIn=central`, also after a sign-out here): a pilot signed in to the login is
signed in at once, anyone else signs in there with a passkey or a code by e-mail and comes back signed in. A
visitor signed in to the login still gets in without the page (the silent sign-in). Where the answer does not match
the request or the code cannot be redeemed, the page says the sign-in failed; a visitor who is not signed in there
or cancelled there sees the page as before.

The guest session of a link with the guest access token (`?t=`, also `guestOnly`) stays, below the button as
«Als Gast fortfahren»; on the login of a PPR request (`/ppr/new`) the page says what PPR is as before. Kiosk and
username/password logins are unchanged.

The page does not ask to accept the aerodrome's privacy policy, and the sign-in records no
`privacyPolicyAcceptedAt` in the profile: the login's own policy applies to the sign-in, the aerodrome's is linked in
the footer of the pages after it.

Set it per environment. Needs `centralLogin.webClientId` (the silent sign-in, so `loginForm` `email` too) and
`passkeysEnabled` off: the login keeps the pilots' passkeys. The functions deploy and the build of the app fail
otherwise (`tasks/generateServerConfig.js`). The functions keep answering the e-mail code and passkey sign-in of this
instance; only the page no longer offers them. Disabled by default. Enabled on `lspl`, in test and production.

Example: `true` (in `environments.test`)

### `firebaseAuth`

Whether the instance signs pilots in with Firebase Authentication. Firebase Authentication runs globally, not in
Europe; an instance with `false` is meant to run without it, with the central login alone (`centralLoginOnly`).

The functions get the switch as a boolean in their config (`tasks/generateServerConfig.js`), the app as a boolean in
`__CONF__` and as the build constant `__FIREBASE_AUTH__` (`webpack.config.js`). Each function decides the mode once,
when it loads (the API where its routes are put together, `functions/api/index.js`, and hands it to every route), and
`functions/index.js` exports the functions of the mode. Where the generated config says `false`, every function runs
without Firebase Authentication even when the file was generated for another project (it fails closed). With `false` the
functions issue, verify, end and clean up the instance's own sessions (`functions/sessions`, see its README) and nothing
they export calls Firebase Authentication.

The sign-ins issue sessions instead of Firebase custom tokens. Each answers
`{sessionToken, expiresAt, absoluteExpiresAt, kind}` (times in ms; no `token` key, so a client of Firebase
Authentication cannot take it for a custom token), never cached:

- The central login (`POST /auth/central`, `/auth/central/token`, also under `/api`): a personal session of the
  login's verified address (and its account id `sub`, for information); no Firebase user is created or looked up.
  The pilot app's profile is taken over into `/profiles/<e-mail key>`, after the session is issued.
- The guests and kiosks (the `auth` function, `guest_token`, `kiosk_token`): a guest or kiosk session after the same
  check of the access token, bound to that token (`/settings/guestAccessToken`, `/settings/kioskAccessToken`); a
  wrong token gets 401 and no session, a missing one 400. `static` (the operator logins of
  `AUTH_STATIC_CREDENTIALS`) is not available: it is refused with 400 before the credentials are looked at.
- The Cypress test sign-in (`createTestEmailToken`, Cypress projects only): a personal session of its test address,
  the pilot `cypress-pilot@example.com` without a body or with `{user: 'pilot'}`, the admin
  `cypress-admin@example.com` with `{user: 'admin'}` (only with `false`; it is admin only where `/admins` says so);
  anything else is refused with 400.
- `POST /auth/session/sign-out` (also under `/api`; only with `false`) ends the session of its bearer and no other:
  204, also for an unknown or expired one; 401 without a bearer or for a malformed one. A sign-out at the central login
  ends no instance session.
- Rotating (or removing) the guest or kiosk access token ends every session of that kind at once: such a session is
  valid only while the token it was issued with is the current one, which every request checks (one database read).
  The rotation trigger also removes the old sessions (with `true` it revokes the refresh tokens of the uid `guest` or
  `kiosk`); whatever it does not remove is refused all the same and removed by the cleanup within 7 days.
- The scheduled `cleanupExpiredSessions` (hourly) removes the expired sessions and prunes the limits of the pilot
  app's counterpart check. The e-mail code and passkey functions (`generateSignInCode`, `verifySignInCode`,
  `cleanupExpiredSignInCodes`, `generateWebauthnRegistrationOptions`, `verifyWebauthnRegistration`,
  `generateWebauthnAuthenticationOptions`, `verifyWebauthnAuthentication`, `removeWebauthnCredential`,
  `cleanupExpiredWebauthnChallenges`) are not exported: they sign in with Firebase Authentication.

The API (`functions/api`, the routes of `appAuth` and the older ones of `fbAuth`: customs, API keys, reports, movement
detections, PPR) authenticates with these sessions:

- A bearer that is a session token of this instance is verified against `/sessions`; tokens of the central login
  (`centralLogin`, e.g. the Open Digital MCP hub, the pilot app) keep working as with `true`. Anything else, also a
  valid Firebase ID token, is refused (401). A database that cannot be read is answered 500, not 401.
- A personal session is the pilot of its verified e-mail address: the uid is the address as a database key (as in
  `/settings/readAccess`: `pilot@example.com` is `pilot@example%2Ecom`). `/admins/<key>`, `/logins/<key>`,
  `/profiles/<key>` and the owners of card payments are keyed by it; movements and PPR requests stay owned by the
  address itself (`createdBy`), as with `true`. The PPR limit of submissions per login keeps such a uid only as a
  hash. The guest and kiosk sessions keep the uids `guest` and `kiosk`. The app user of a central login token is the
  key of its address too, without a Firebase user.
- The logs never name the address: the uid of a personal session is logged as a pseudonym (`email:` and the first 12
  hex digits of the SHA-256 of its key, the same for every request of the address). Other uids are logged as with
  `true`.
- The service token of the movement detection job works as with `true`; a wrong one is answered 401
  `invalid_token` as with `true`. Only a bearer of the shape of a session token goes to the admin check instead.
- Admins are set by address: `/admins/pilot@example%2Ecom` `true`.

`GET /users/me/session` (also under `/api`) tells a session who it is: with `false` it answers
`{session, identity: {uid, email|null, emailVerified, kind, expiresAt, absoluteExpiresAt}}`, the identity of the
verified session (times in ms, after this use), never from query or body; with `true` it answers `{session}` as
before. Central login tokens are refused there in both modes.

The app (`src/util/firebase.ts`, the one facade of the sign-in) picks its implementation by `__FIREBASE_AUTH__` at
build time: with `false` the build holds no code of `firebase/app` and `firebase/auth` at all (no Identity Toolkit, no
Secure Token API; `test/sessionBundle.spec.js` compiles the whole app to check it), with `true` it is the Firebase
Authentication of before (`src/util/firebaseAuthClient.ts`). With `false` (`src/util/sessionAuthClient.ts`):

- The guest, kiosk and central sign-ins (`src/util/auth.ts`, `src/util/centralSignIn.ts`; which field of the answer
  carries the token is known in `src/util/authMode.ts` alone) and Cypress' test e-mail sign-in take the
  `sessionToken` of the answer. The app asks `GET /users/me/session` who it is and keeps it with that identity (uid,
  address, kind; no secret): a personal session in `localStorage`, a guest or kiosk session in `sessionStorage` (it
  ends with the browser session, as their Firebase sessions). A new sign-in replaces the session kept before and ends
  that one at the server (`POST /auth/session/sign-out`, best effort), as it does with a new session it could not
  take because the server failed. The token is never in the URL, never logged and never in a Redux action that the
  DevTools record (`src/util/devToolsSanitizer.ts`).
- At every start the app shows the kept identity at once (as Firebase its persisted user) and asks the server in the
  background who the kept session is; the flags of the same answer serve the start (one request). A sign-in or
  sign-out of a personal session in another tab is followed.
- The token is the bearer of every request to the API. A 401 to any of them (session expired, revoked, its guest or
  kiosk token rotated) signs the app out: the token is forgotten and the login page shows. `src/util/appApi.ts`
  reports it for its own requests, and every module that sends the token with a `fetch` of its own calls its
  `noteRefusal`. A 5xx, a timeout, a network error or an answer without `identity` is an outage, no sign-out: the
  token stays, the app runs with the kept identity (its requests fail as long as the outage lasts) and asks again
  (after 5, 10, 20 s, then every 30 s, at once when the browser is back online).
- Signing out sends `POST /auth/session/sign-out` and forgets the token, also when that request fails.
- The e-mail code and the passkeys are not available (hidden by `centralLoginOnly` and `passkeysEnabled: false`, which
  `firebaseAuth: false` requires; they reject if called).

The Cypress specs run in this mode as well (FA6): `npm run cy:test:sessions` builds the app from
`projects/cypress-sessions.json` (`firebaseAuth: false`) and runs them on the functions and database emulators, hermetic,
in a CI job of its own (`cypress/CYPRESS_TESTING_SETUP.md`, «The session run»). There `createTestEmailToken` also
signs in the admin test address (`{user: 'admin'}`, only with `false`), as the static logins are refused.

`lspl` sets it in both environments (lspl test since FA7, production before its go-live with the central login
alone); production needs its clients at the central login of `app.flightbox.aero` deployed first. The data of the Firebase uids is moved to the e-mail keys by
`tasks/migrateToSessionKeys` (see its README and the runbook below).

**Switching a project**, in this order: the CI's `firebase deploy --only functions` runs without `--force` and
non-interactive, so it **aborts** (and changes no function) when it would have to delete functions that are no
longer exported.
1. Before the deploy that switches a project to `false`, delete the nine e-mail code and passkey functions listed
   above: `firebase functions:delete generateSignInCode verifySignInCode cleanupExpiredSignInCodes
   generateWebauthnRegistrationOptions verifyWebauthnRegistration generateWebauthnAuthenticationOptions
   verifyWebauthnAuthentication removeWebauthnCredential cleanupExpiredWebauthnChallenges --region europe-west1
   --project <firebase project> --force`.
2. Then deploy the switch.

Switching back to `true`: first `firebase functions:delete cleanupExpiredSessions --region europe-west1 --project
<firebase project> --force`, then deploy.

**The data of the Firebase uids** (`tasks/migrateToSessionKeys`, README there): in session mode `/admins/<key>`,
`/logins/<key>`, `/profiles/<key>` and the owners of card payments are keyed by the e-mail key, so the entries of a
Firebase uid are re-keyed to the key of the user's verified address (`copy`, before the deploy, additive and unseen by
Firebase mode: it creates an e-mail-key entry only where there is none and marks what it copied; run again before the
switch, it brings an entry still as copied up to date with its uid entry, `refresh`) and removed afterwards (`prune`,
which also rewrites the card payment owners and removes a uid entry only while it is still what `copy` marked). Admin
`true` wins only where it overrides nothing (a `true` under the uid next to a `false` under the key is a conflict);
logins and profiles are never merged (a differing entry is a conflict, left as it is). `prune` drops the nodes of
Firebase Authentication alone: the passkeys (`webauthnCredentials`, `webauthnCredentialOwners`, `webauthnChallenges`),
the e-mail codes (`signInCodes`, `signInRateLimits`) and the static login's limits (`staticAuthRateLimits`). Kept as
they are: `guest`, `kiosk`, the central login callers (`login:<sub>`), entries keyed by an address already, movements
and PPR requests (owned by the address) and every other node. Disabled users (blocked in Firebase mode; session mode has
no such flag, block them at the central login), unverified users, users without (valid) address, uids not in the export
(static operator logins such as `admin`), two users of one address and conflicting entries are never guessed: they are
reported and left untouched (a user disabled after a copy wrote their e-mail-key entries as `disabledAfterCopy`, naming
those entries). The script runs only against the `firebaseDatabaseUrl` of a project environment with `firebaseAuth`
`false` named on its command line, refuses `production` without `--allow-production`, is a dry run unless `--write` is
given, refuses `copy` once the database holds instance sessions (except for users new since the first export,
`--only-uids-not-in`) and `prune` before it holds a personal one (the switch deployed and verified).

**Switching lspl test** (`lspl-test`), in this order. Steps 1 to 3 run in a checkout of the FA7 pull request's branch,
at the commit that step 4 merges (as does the copy at the start of step 4; `tasks/migrateToSessionKeys` and the
`firebaseAuth: false` of lspl test are not on `develop` before that merge, and the script refuses a configuration that
does not say `false`; never edit `projects/lspl.json` locally to get past it); keep that pull request unmerged until
step 3 is done. Steps 5 to 8 run in a checkout of `develop` after the merge. In each checkout first install its
packages: `npm ci && (cd functions && npm ci)`. Run the commands at the root of the checkout, signed in with `firebase
login` and `gcloud auth application-default login` (see the script's README for the scopes) as an account that may read
the users and the database of `lspl-test`. The exports, the reports and the backups go to a directory of their own
**outside** the repository (the script refuses paths inside it): they are personal data (addresses, uids; the exports
also password hashes) and are deleted at the end. Every command below uses it:
`MIG="$HOME/lspl-migration"; mkdir -m 700 -p "$MIG"`.

1. Export the users: `firebase auth:export "$MIG/users-1.json" --format=json --project lspl-test`
2. Export the database as a backup (Firebase console, Realtime Database, Export JSON, saved to `$MIG`; personal data as
   well). Then copy, first as a dry run, then with `--write`:
   `node tasks/migrateToSessionKeys/cli.js copy --project lspl --env test --database-url https://lspl-test-default-rtdb.europe-west1.firebasedatabase.app --users "$MIG/users-1.json" --report "$MIG/copy-report.json"`
   prints the counts (exit 1 if there are problems: look at them in `copy-report.json` and resolve what should be
   resolved, see the README), then
   `node tasks/migrateToSessionKeys/cli.js copy --project lspl --env test --database-url https://lspl-test-default-rtdb.europe-west1.firebasedatabase.app --users "$MIG/users-1.json" --report "$MIG/copy-report.json" --write --accept-problems`
   (leave out `--accept-problems` where there are none). Firebase mode keeps reading the uid entries: what pilots
   change there after the copy (a central sign-in rewrites the profile) is brought over by the copy again just before
   the merge (step 4); only what they change after that last copy stays under their uid (`prune` reports it as
   `changedAfterCopy`). Its `pendingOwner` count is the number of pending card payments of pilots: between the deploy
   and `prune` only an admin can read or cancel them (their owner is rewritten by `prune`); switch when it is 0 or
   those pilots can wait.
3. Delete the nine functions of Firebase Authentication (else the deploy aborts):
   `firebase functions:delete generateSignInCode verifySignInCode cleanupExpiredSignInCodes generateWebauthnRegistrationOptions verifyWebauthnRegistration generateWebauthnAuthenticationOptions verifyWebauthnAuthentication removeWebauthnCredential cleanupExpiredWebauthnChallenges --region europe-west1 --project lspl-test --force`
   (lspl test offers neither the e-mail code nor passkeys, so nobody misses them until the deploy).
4. Just before merging, export the users again, over the first export (step 6 needs the export of the last copy
   before the switch): `firebase auth:export "$MIG/users-1.json" --format=json --project lspl-test`, and run the copy
   of step 2 again, the dry run and then with `--write`. It copies the users new since, brings the e-mail-key entries
   that are still as copied up to date with what pilots changed under their uid since (`refresh`), and reports the
   users disabled since a copy wrote their e-mail-key entries as `disabledAfterCopy`. Resolve every
   `disabledAfterCopy` before merging: remove the entries its `target`s name in `copy-report.json` (`/admins/<key>`,
   `/logins/<key>`, `/profiles/<key>`) and that user's marks (`/sessionKeyMigration/<node>/<uid>`) in the Firebase
   console, block the address at the central login, and run the dry run again until it reports none (the user is
   then a plain `disabled`). If the merge is delayed, repeat this step right before it.
   Then deploy the switch: merge the FA7 pull request (with the change of `projects/lspl.json`, `firebaseAuth: false` in
   `environments.test`) into `develop`. The push to `develop` runs `.github/workflows/firebase-hosting-dev.yml` (job
   `lspl_test` among the other test projects): the functions first (`firebase deploy --only functions`, with the
   config of `tasks/generateServerConfig.js` that says `firebaseAuth: false`), then the build of the app, the hosting
   and the database rules. Check that the job succeeded. Between the functions and the hosting the old app's Firebase
   sessions are refused; every pilot signs in once again after the switch.
5. Verify on https://lspl-test.web.app: the central sign-in of a migrated pilot (their profile, login flags and
   aircraft are there), an admin (the admin area shows for an address with `/admins/<key>` `true`), the kiosk (the
   kiosk link reopened on the kiosk device signs in; its old session is gone; a card payment there) and a guest (the
   guest link, a movement recorded). The function logs show no errors. The central sign-in leaves the personal
   session that `prune` requires.
6. Prune, after the switch is verified. First export the users again:
   `firebase auth:export "$MIG/users-2.json" --format=json --project lspl-test`
   (it adds those who signed up between step 1 and the switch) and copy only those, first as a dry run:
   `node tasks/migrateToSessionKeys/cli.js copy --project lspl --env test --database-url https://lspl-test-default-rtdb.europe-west1.firebasedatabase.app --users "$MIG/users-2.json" --only-uids-not-in "$MIG/users-1.json" --report "$MIG/copy-2-report.json"`
   and, if it plans operations, the same with `--write` (and `--accept-problems` where needed). Never copy the users of
   the first export again after the switch: their e-mail-key entries are session mode's now (the script refuses it).
   A `disabledAfterCopy` here or in `prune` (a user disabled since step 4) gets its address's rights back in session
   mode: remove the entries its `target`s name at once and block the address at the central login; its uid entries
   and marks stay, remove them by hand once no longer needed.
   Export the database as a backup again (as in step 2). Then the dry run
   `node tasks/migrateToSessionKeys/cli.js prune --project lspl --env test --database-url https://lspl-test-default-rtdb.europe-west1.firebasedatabase.app --users "$MIG/users-2.json" --report "$MIG/prune-report.json"`
   and, when its counts and `prune-report.json` are as expected,
   `node tasks/migrateToSessionKeys/cli.js prune --project lspl --env test --database-url https://lspl-test-default-rtdb.europe-west1.firebasedatabase.app --users "$MIG/users-2.json" --report "$MIG/prune-report.json" --write --accept-problems`.
   A second run plans no operation.
7. Delete the Firebase users of `lspl-test` (Firebase console, Authentication, Users: select all, delete; repeat
   until none is left; `firebase auth:export "$MIG/check.json" --format=json --project lspl-test` then gives
   `{"users": []}`).
8. Disable Firebase Authentication's APIs:
   `gcloud services disable identitytoolkit.googleapis.com securetoken.googleapis.com --project lspl-test`
   (if gcloud names services that depend on them, stop and check before anything else; never add `--force` blindly).
   Then delete the directory (`rm -r "$MIG"`: the exports, the reports, `check.json` and the backups) once the backups
   are no longer needed: they are personal data.

**The way back** for lspl test:

- Before `prune` (step 6): switch back as documented above: `firebase functions:delete cleanupExpiredSessions
  --region europe-west1 --project lspl-test --force`, remove `firebaseAuth: false` from `environments.test` of
  `projects/lspl.json` and push that to `develop`. The uid entries are still there and Firebase mode reads them; the
  e-mail-key entries and the marks stay unseen (what pilots changed in session mode is not carried back). The pilots
  sign in again. Once that deploy has succeeded, remove `/sessions` in the Firebase console (session mode's records:
  nothing reads them in Firebase mode, and `cleanupExpiredSessions` is gone, so they would stay for ever). The script
  tells the phases by them: left there, a `prune` from the FA7 checkout would pass its check while Firebase mode reads
  the uid entries again, and a new `copy` would be refused. A later switch starts again at step 1; its copy refreshes
  the e-mail-key entries still as copied and reports those changed in session mode as `conflict` (to start clean,
  first remove `/sessionKeyMigration` and the e-mail-key entries the copies wrote, the `target`s of the `copy` and
  `refresh` decisions in the copy reports).
- After `prune`: the uid entries, the passkeys and the sign-in codes are gone; there is no reverse migration. Restore
  `/admins`, `/logins`, `/profiles` and the card payment owners from the backup of step 6 (the old uids only match
  while their Firebase users exist, i.e. before step 7), then switch back as above (with the removal of `/sessions`).
- After step 8: first `gcloud services enable identitytoolkit.googleapis.com securetoken.googleapis.com --project
  lspl-test`. After step 7 the pilots get new Firebase users (new uids) when they sign in again: their data under
  the e-mail keys is not theirs in Firebase mode any more and would have to be re-keyed by hand.

Absent means `true` (today's behaviour); only the boolean `false` turns it off, any other value (also `null` or
`"false"`) is a config error. Set it per environment (a top-level value applies to every environment that does not set
its own, and each of them then needs `centralLoginOnly`). `false` needs `centralLoginOnly` `true` and therefore what
that needs (`centralLogin.webClientId`, so `loginForm` `email`, and `passkeysEnabled` off): the e-mail code, the
passkeys of this instance and the username/password login all sign in with Firebase Authentication. Guests (`?t=`, `guestOnly`,
PPR requests without login) and kiosks stay possible. The functions deploy and the build of the app fail otherwise.
Set in lspl test (`projects/lspl.json`, `environments.test`) and in `cypress-sessions` (the session run of Cypress,
emulators only).

Example: `false` (in `environments.test`, with `centralLoginOnly`)

### `customsSelfDeclarationEnabled`

Enables the "Zoll-Selbstdeklaration" tab in the admin area, where admins list the logins (e-mail addresses) whose
declarations the customs declaration app forwards to the authorities without review by the aerodrome (only for
aeroplanes below 2250 kg MTOW; heavier aircraft and helicopters are always reviewed). The tab is only shown when
the customs integration is configured (`/settings/customsDeclarationApp`). Disabled by default.

Example: `true`

### `ppr`

Enables PPR (prior permission required) requests: pilots ask for permission to fly in and see the status of
their requests in the app, the aerodrome gets an e-mail for each new request, admins approve or reject requests
in the "PPR-Anfragen" tab, and pilots get an e-mail with the decision. Disabled by default. Needs `appUrl` in the
same environment (see `environments`): the deploy fails without it. Guests can request PPR without login where the
guest access token is set (see «Requests without login» below).

The pilot gets a receipt for a request that waits for an answer, and the answer by e-mail (a request answered on
submission gets the answer only). Each of these e-mails links to the status of the request
(`<appUrl>/#/ppr/status/<key>/<token>`), which needs no login and shows no personal data, only the flight, the
status and the aerodrome's answer; there a pending request can be withdrawn (it is deleted, as when the pilot
deletes it in the app, and the aerodrome gets no e-mail). Every e-mail has a token of its own; the request stores
only their SHA-256 hashes, so they go with it when it is deleted.

In the Cloud Functions the flag decides at deploy time whether the PPR endpoints (`/api/ppr/...`) and the daily
cleanup job (`scheduledPprCleanup`) exist: the deploy workflows write it with
`node tasks/generatePprConfig.js <project> <test|production> <file> <Firebase project>`, together with the Firebase
project it is for, the aerodrome's name, the theme colour and `appUrl` for the e-mails, and the runways a request
lets the pilot choose from (see below), to `functions/ppr-config.generated.js`, and the functions ignore it in any
other project. Without that file (locally, in unit tests) PPR is off in the functions; for local work on PPR, create
it for the project you run the emulator with:
`echo "module.exports = { enabled: true, firebaseProjectId: '<project>' };" > functions/ppr-config.generated.js`.
Where the request form asks for the runway (e.g. `lspl`), write it with the task instead, e.g.
`node tasks/generatePprConfig.js lspl test functions/ppr-config.generated.js <project>`: the functions refuse a
runway the file does not offer.

Where the aerodrome's runways have more than one type (see `runways`), the request form asks for the runway, as the
movement wizards do, except for helicopters where `noRunwayIfHelicopter` is set. The request stores its type
(`runwayType`, e.g. `G`); the request lists, the status page and the e-mails show it with the names of its runways,
e.g. «Gras (05R/23L)». The functions get the choices with the generated file (`runwayChoices`,
`noRunwayIfHelicopter`) and refuse a request without runway or with one it does not offer, as the form does.

The PPR e-mails have the header of the sign-in e-mail: the aerodrome's name on the theme colour. The subjects of the
pilot's e-mails end with the aerodrome's name. When `appUrl` is set, the aerodrome's e-mail about an open request
links to it in the admin area (`<appUrl>/#/admin?tab=ppr&request=<key>`). The link only opens the request: admins
answer it after their normal login. The admin area keeps the open tab in the URL, so tabs can be linked and survive a
reload.

Admins set the address new requests are sent to in the "PPR-Anfragen" tab (stored at `/settings/ppr/adminEmail`);
while none is set, requests are accepted but not sent to anyone, and the tab shows a warning when requests are
answered manually.

In the same tab admins choose how requests are answered (`/settings/ppr/answerMode`): manually by an admin (the
default) or automatically, i.e. approved right away with the information for pilots set there under "Hinweise bei
Genehmigung" (`/settings/ppr/pilotInfo`, e.g. runway, circuit, radio frequency, landing fee, phone number). An admin
approving a request by hand starts from the same text and sends it as it is or changed. With automatic answers, "Immer
von der Flugplatzleitung beantworten" (`/settings/ppr/manualAnswers`, `{ helicopters, mtowFrom, runwayTypes }`) leaves
the requests for helicopters, for aircraft from an MTOW (kg, the limit included) and, where the request form asks for
the runway, for a runway type to an admin, e.g. all helicopters and other aircraft from 2250 kg, or all helicopters
and the grass runway. The category and the MTOW the pilot declares in the request decide; like the aircraft type, they
are required, as when recording a movement. The aerodrome's e-mail and the request list say why such a request waits.
The receipt of a request that waits for an admin (every request with manual answers) carries the text set under
"Hinweise in der Eingangsbestätigung" (`/settings/ppr/receiptInfo`), e.g. whom to call; the request form shows it too
after sending. With manual and automatic answers alike, new requests for a blocked
day ("Gesperrte Tage" in the tab, stored at `/settings/ppr/closures`: days without PPR visitors, e.g. events, camps,
runway works or nobody on site, often while the aerodrome is open, so blocking days does not change the aerodrome
status) are rejected with its reason, and requests for today are rejected while the aerodrome status is "closed"; the
"Flugplatz-Status" tab says so. Blocking a day leaves the requests made before as they are. The request form shows
the blocked days that have not ended (from the public route `GET /ppr/closures`): red in the calendar, with the reason
on hover and listed below the month, and it refuses them with the reason instead of sending a request that would be
rejected. Admins can revoke an approval with a reason; the pilot gets it by e-mail. The tab shows the settings in short (answer mode, the next
blocked days, the address) until an admin clicks "Bearbeiten".
In the privacy tab ("Datenschutz"), which is shown when `privacySettings` or `ppr` is on, admins set how many days
after the planned date requests are deleted (a whole number from 1 to 3650, stored at `/settings/ppr/retentionDays`).
As for movements and messages, nothing is deleted while no value is set. Where `privacySettings` is on, the form
is saved only with a value for each of them.

Example: `true` in `environments.test`, next to `appUrl`

#### Requests in the pilot app

Where `centralLogin` is set too, pilots also request PPR in the pilot app (`GET /api/app/config` then answers `ppr`,
see «Pilot app» in the README) and see and withdraw their requests there. The login must allow the scopes `ppr:read`
and `ppr:write` for this instance (`EXCHANGE_TARGETS` in `odch/flightbox-app`, services/login and its deploy
workflows): add them there when switching `ppr` on for an aerodrome with `centralLogin`.

#### Requests without login

Guest sessions and logins without an e-mail address (username/password) send PPR requests without login, wherever
`ppr` is on. Guest sessions are only started with the guest access token, so the aerodrome decides with the token
whether guests can request PPR: with no token set, nobody gets a guest session.

Pilots follow a link on the aerodrome's website (see below) to the login page of the PPR request, which names the
aerodrome and offers the e-mail code login and passkeys as usual (the profile fills in the form, and the requests
are listed under «Meine PPR-Anfragen»). The link with the guest access token also offers «Als Gast fortfahren»: it
starts a guest session, the same as the guest access link for recording movements, and the pilot enters the
details and an e-mail address, which nobody confirms, and follows the request with the link in its e-mails (see
`ppr`). Requests without login are answered automatically as configured, are marked in the "PPR-Anfragen" tab and in
the aerodrome's e-mail ("Ohne Anmeldung gestellt – E-Mail-Adresse nicht bestätigt"), and belong to no login: they
never appear under «Meine PPR-Anfragen», also not after a later login with that address. Kiosk sessions never get PPR.

The e-mail code login and the guest session are offered where `loginForm` is `email`. On username/password projects
the login page offers that login: its logins have no e-mail address and request without login, and pilots without
such a login cannot request PPR there.

A client (IP address; IPv6 by its /64 network) can send 10 requests without login per hour, and at most 5 per hour
and 10 per day go to the same mailbox (`+tags` and the dots of Gmail addresses count as one mailbox). The limits are
counted in the database under hashes of the addresses (`/pprGuestRateLimits`), and the daily cleanup prunes them.

Before setting the guest access token where `ppr` is on:

* Set the SMTP settings (`/settings/emailSmtp`), as for the e-mail code login.
* Publish the privacy policy or set the link to an own one in the privacy tab (shown with `privacySettings`): the
  login page links it, also for the guest session.
* Set up the guest access (the guest access token) for the link with «Als Gast fortfahren». Renewing the token ends
  all guest sessions; links with the old token still show «Als Gast fortfahren», which then fails, so update the
  published links and QR codes right away.

In the Cloud Functions the endpoint for requests without login (`POST /ppr/guest-requests`) exists wherever `ppr` is
on; it takes the ID token of a guest session or a login without an e-mail address, so renewing or removing the guest
access token stops it for guests. The status endpoints need no login, since every pilot's e-mails link to the status
page. These endpoints are served only on the function's own URL, not through Firebase Hosting (`/api/ppr`); they accept JSON
only, and browsers let only the app's pages call them (CORS): `appUrl`, `https://<Firebase project>.web.app`,
`https://<Firebase project>.firebaseapp.com` and the dev server (`http://localhost:<port>`,
`http://127.0.0.1:<port>`, `http://0.0.0.0:<port>`).

#### Links for the aerodrome's website

The «PPR-Link» button of the PPR settings in the "PPR-Anfragen" tab shows the links with a copy button and a QR code
each; the aerodrome chooses where to use which:

* With the login: `<appUrl>/ppr`, e.g. `https://lspl-test.web.app/ppr`; the app turns it into `<appUrl>/#/ppr/new`,
  which can be linked as well. On the dev server, `http://0.0.0.0:8080/ppr` works the same way.
* With the guest access too, where the guest access token is set and `loginForm` is `email`: `<appUrl>/#/ppr/new?t=<guest access token>`. The token is in the fragment, like in the guest access link,
  so browsers send it to no server, and the app removes it from the address once the guest session has started.
  Whoever has this link can also record movements as guest, as with the guest access link.

An admin who opens a link is logged in and gets the form of logged-in pilots; a private window shows what visitors
see. Use a plain link or button, e.g. "PPR-Anfrage stellen": the app cannot be shown in an iframe on another site
(`X-Frame-Options: DENY` and `frame-ancestors 'none'` in `firebase.json`).

### `movementDetectionEnabled`

Enables the operator check ("Abgleich"): movements detected from public tracking data (ADS-B from adsb.lol, FLARM
from the Open Glider Network) are compared with the movements recorded in Flightbox, and admins follow up on detected
but unrecorded movements in the "Abgleich" tab of the admin area. With the flag on, the Cloud Functions get
- `PUT /api/v1/movement-detections/<date>/<adsb|ogn>` (upload of the detection job with its service token, or an
  admin),
- `POST /api/v1/movement-detections/<date>/actions` (operator actions, admins with `movementDetectionVisible`),
- the reads of the operator check `GET /api/app/movement-detections/days/<date>`, `.../days/<date>/version`,
  `.../days/<date>/rows/<rowId>`, `.../days/<date>/link-candidates` and `/api/app/movement-detections/pilot-hints`
  (see README, «Operator check»),
- the triggers `movementDetectionsOnDepartureWrite` and `movementDetectionsOnArrivalWrite`, which recompute the
  matching of a day when a movement of that day is created, changed or deleted,
- the daily cleanup `scheduledCleanupMovementDetections` (03:45 Zurich time),

and the database rules get the node `/movementDetections`, locked for clients (indexes for the functions only).
Requires `movementDetection`. Disabled by default. With the flag off nothing of the above exists: no functions, no
routes, no rules node, no admin tab.

The "Abgleich" tab and the node are not for every admin: only admins whose login has
`/logins/<uid>/movementDetectionVisible` set to `true` see the tab, and the API serves the operator check and its
actions only to them (they must also be admins in `/admins`). Set it by hand in the Firebase console of the database
(`<uid>` is the user's UID in Authentication); remove it to hide the tab again. The app reads it through
`GET /api/users/me/session`. Other admins notice nothing of the feature.

Set it, together with `movementDetection`, at the top level for test and production, or in `environments.test` to
try it on test first. Currently enabled on LSZE and LSZT (top level: test and production; LSZT from its circuit,
ADS-B only).

Example: `true`

### `movementDetection`

Geometry and matching rules of the movement detection. Validated by `tasks/generateServerConfig.js` whenever it is
present (also with the flag off); unknown keys are an error. All fields are required unless marked optional.

| Field | Meaning |
|---|---|
| `timeZone` | `"Europe/Zurich"` (the only supported value). |
| `referencePoint.lat`, `referencePoint.lon` | Aerodrome reference point (runway middle). |
| `fieldElevationGeomFt` | WGS84 geometric height of the field (ft). |
| `fieldElevationBaroFt` | Barometric elevation of the field (ft). |
| `nearRadiusM` | Radius (m) around the reference point that counts as "near". |
| `lowAglFt` | Height above ground (ft) below which a point counts as "low". |
| `segmentGapS` | A gap in a trace above this (s) splits it into segments. |
| `stoppedMaxGsKt` | Ground speed (kt) below which the aircraft counts as stopped. |
| `touchAndGoMaxAglFt` | Touch-and-go if the lowest height is below this, else a low pass (ignored); `0 < x <= lowAglFt`. |
| `runwayTrack.windowS`, `.minGsKt`, `.maxDistM`, `.maxAglFt`, `.points` | Points used to estimate the runway heading: within `windowS` of the event, faster than `minGsKt`, closer than `maxDistM`, lower than `maxAglFt`; the first `points` (takeoff) or last `points` (landing). |
| `runways` | Non-empty list of `{name, headingDeg}`; `name` is a name of `aerodrome.runways`, `headingDeg` the true heading in `[0, 360)`. The nearest heading wins. |
| `sectorRingM` | Ring (m, beyond `nearRadiusM`) where the bearing of the sector is taken: after a take-off, before a landing. |
| `departureSectors` | Sectors of take-offs: list of `{name, fromDeg, toDeg}`, integer degrees `[fromDeg, toDeg)`, wrapping through 0 when `fromDeg > toDeg`; `name` must be a name of `departureRoutes`; sectors must not overlap (gaps are allowed, a take-off in a gap has no sector). The sector prefills the route of "Erfassen" and is compared with the recorded route. |
| `arrivalSectors` | Sectors of landings, the same way; `name` must be a name of `arrivalRoutes`. |
| `adsb.enabled` | Whether ADS-B detections are accepted. |
| `adsb.box` | `{minLat, maxLat, minLon, maxLon}` extraction box; must contain the reference point. |
| `adsb.maxAltBaroFt` | Points above this barometric altitude (ft) are dropped. |
| `ogn.enabled` | Whether OGN detections are accepted. |
| `ogn.airfieldCode` | Airfield code of the OGN flight book (`/^[A-Z0-9]{3,8}$/`). |
| `ogn.maxAgeH` | OGN data older than this (hours, at most 24) is never fetched or stored. |
| `matching.timeToleranceMin` | Time tolerance (min) of the 1:1 matching. |
| `matching.absorbBeforeMin`, `matching.absorbAfterMin` | Window `[t - before, t + after]` (min) in which an arrival with several landings (circuits, landing count > 1, go-arounds) takes the detections of its aircraft. |
| `matching.duplicateWindowS` | Window (s) in which ADS-B and OGN detections of the same movement are merged. |
| `gliders.aerotowed` | `"expected"` or `"not_expected"`: towed glider flights. |
| `gliders.untowed` | `"expected"` or `"not_expected"`: glider flights without tow. With `not_expected` a glider is still expected when its registration is in `selfLaunchRegistrations` or has a Flightbox movement that day. |
| `gliders.selfLaunchRegistrations` | Optional list of registrations (`/^[A-Z0-9]{1,20}$/`) of known self-launchers. |
| `gliders.towPlanes` | `"daily_count"` (tow planes are compared per aircraft and day by landing count) or `"per_event"`. |
| `gliders.towCountTolerance` | A tow plane is flagged when fewer than `detected - tolerance` landings are recorded. |
| `gliders.towPlaneRegistrations` | Optional list of registrations that are always tow planes (in addition to OGN `towing`). |
| `notExpectedCategories` | Categories (`powered`, `glider`, `helicopter`, `other`, `unknown`) that are never reported as missing. |
| `retentionDays` | Days the detections are kept (1 to 400); shortened to `/settings/movementRetentionDays` when that is shorter. |
| `ognRetentionDays` | Days OGN detections are kept (1 to `retentionDays`); detections in clarification are kept until it is closed. |
| `circuit` | Optional: the fixed traffic circuit of the aerodrome (see below). |

Example (LSZE, top level):

```json
"movementDetectionEnabled": true,
"movementDetection": {
  "timeZone": "Europe/Zurich",
  "referencePoint": { "lat": 47.0137, "lon": 9.4845 },
  "fieldElevationGeomFt": 1830,
  "fieldElevationBaroFt": 1620,
  "nearRadiusM": 1500,
  "lowAglFt": 350,
  "segmentGapS": 600,
  "stoppedMaxGsKt": 8,
  "touchAndGoMaxAglFt": 120,
  "runwayTrack": { "windowS": 240, "minGsKt": 35, "maxDistM": 900, "maxAglFt": 200, "points": 8 },
  "runways": [
    { "name": "12", "headingDeg": 120 },
    { "name": "30", "headingDeg": 300 }
  ],
  "sectorRingM": 4000,
  "departureSectors": [
    { "name": "W", "fromDeg": 270, "toDeg": 330 },
    { "name": "N", "fromDeg": 330, "toDeg": 45 },
    { "name": "O", "fromDeg": 45, "toDeg": 200 }
  ],
  "arrivalSectors": [
    { "name": "W", "fromDeg": 270, "toDeg": 330 },
    { "name": "N", "fromDeg": 330, "toDeg": 45 },
    { "name": "O", "fromDeg": 45, "toDeg": 200 }
  ],
  "adsb": {
    "enabled": true,
    "box": { "minLat": 46.95, "maxLat": 47.06, "minLon": 9.38, "maxLon": 9.58 },
    "maxAltBaroFt": 5000
  },
  "ogn": { "enabled": true, "airfieldCode": "LSZE", "maxAgeH": 24 },
  "matching": { "timeToleranceMin": 30, "absorbBeforeMin": 120, "absorbAfterMin": 30, "duplicateWindowS": 300 },
  "gliders": {
    "aerotowed": "not_expected",
    "untowed": "not_expected",
    "selfLaunchRegistrations": [],
    "towPlanes": "daily_count",
    "towCountTolerance": 1,
    "towPlaneRegistrations": []
  },
  "notExpectedCategories": ["other"],
  "retentionDays": 90,
  "ognRetentionDays": 7
}
```

#### `movementDetection.circuit`

Where ADS-B reception ends a few hundred feet above the field, the generic detection (low and near the field) misses
most movements. With a `circuit` block, the ADS-B detections come from the legs of the aerodrome's fixed circuit
instead (`tasks/movementDetection/circuit.js`):
- take-off: the aircraft appears near the field low and climbing, or climbs out of a low pass over the field; the
  runway follows from the climb-out track (or the side of the crosswind turn);
- landing: a descending base (heading for the centreline) or final at one end of the runway, or a downwind leg after
  which the aircraft is lost near the field; the runway follows from the approach end or the downwind direction. A
  descent from the overhead join to the downwind is not taken for a base;
- touch-and-go: a landing after which the aircraft flies again within 5 minutes.

It suits aerodromes with one runway, a circuit on one side only and joining via the overhead (no straight-in).
Heights come from the geometric altitude; baro-only traces are ignored, since the ADS-B baro altitude is not
corrected for the QNH. OGN detections are not affected.

| Field | Meaning |
|---|---|
| `axisDeg` | True heading of the runway axis in one direction (`[0, 360)`); both directions need a runway in `runways` within 30 degrees. |
| `side` | `"left"` or `"right"`: the side of the circuit, seen in the direction of `axisDeg`. |
| `runwayHalfLengthM` | Half the runway length (m); `referencePoint` is the runway middle. |
| `downwind.minOffsetM`, `downwind.maxOffsetM` | Distance band (m) of the downwind from the runway axis. |
| `downwind.maxAlongM` | Downwind points at most this far (m) along the axis from the runway middle. |
| `downwind.minAglFt`, `downwind.maxAglFt` | Height band (ft above the field) of the downwind. |

Example (LSZT: runway 06/24, circuit south of the field, downwind 2300 ft AMSL for fixed gear and 2600 ft for
retractable gear, i.e. about 760 and 1060 ft above the field; joining via the overhead):

```json
"circuit": {
  "axisDeg": 63,
  "side": "right",
  "runwayHalfLengthM": 275,
  "downwind": { "minOffsetM": 350, "maxOffsetM": 2300, "maxAlongM": 3000, "minAglFt": 450, "maxAglFt": 1400 }
}
```

Do not use `null` values in the block (the build cannot packinize them).

The detections are uploaded by the GitHub workflow `Movement detection` (`.github/workflows/movement-detection.yml`).
The job reads only this block and never sees Flightbox personal data. GitHub starts scheduled runs late (hours,
not minutes) or not at all, so the workflow runs every 6 hours (01:41, 07:41, 13:41 and 19:41 UTC) and each run
works out what is due when it starts:
- The job `plan` (`tasks/movementDetection/plan.js`) lists the project/envs that have the flag and the source on;
  they are the matrix of the upload jobs, one Firebase project each. For ADS-B it takes the last 3 UTC days whose
  adsb.lol archive is published and that are not marked done (artifact `movement-detection-adsb-done-<date>`,
  kept 7 days).
- The job `adsb` downloads the archive of each due day **once** (`run.js --all --source adsb --date <days>
  --out-dir payloads`) and writes the payloads of every project/env to `payloads/<project>_<env>.json`.
  `upload-adsb` uploads them per project/env (`run.js --project <p> --env <e> --source adsb --in
  payloads/<p>_<e>.json`), then `adsb-done` marks the days done. A day that failed stays due while it is among the
  last 3; an older day can still be uploaded by hand.
- `upload-ogn` fetches and uploads the OGN flight book of yesterday and today per project/env on every run
  (`run.js --project <p> --env <e> --source ogn`). The API replaces only the detections inside the time a fetch
  covers (the 24 hours before it), so the fetches add up: a day is complete once a run fetched it within 24 hours
  after its end. Only when GitHub starts no run for more than 24 hours do OGN flights of that gap go missing.
- "Run workflow" takes the source (`both`, `adsb` or `ogn`) and optionally a date or (ADS-B) a range of up to 5
  days, which is processed whether it is done or not.

**Service token.** The upload authenticates with a service token, not with an API key or a user:
- each project/env has its own token, the secret `MOVEMENT_DETECTION_TOKEN_<PROJECT>_<TEST|PROD>` (e.g.
  `MOVEMENT_DETECTION_TOKEN_LSZE_TEST`, at least 32 characters) of the GitHub environment `movement-detection`;
- the database of that project/env holds only the token's SHA-256 at `/serviceTokens/movementDetection`
  (`{"sha256": "<hex>"}`), set by hand; the API compares it in constant time. The database rules give no client
  access to `/serviceTokens`;
- the token can do nothing but upload detections, and the job has no Firebase credentials. So the environment
  `movement-detection` needs no required reviewers, unlike the deploy environments, and the scheduled runs do not
  wait for an approval. A project/env without its secret is skipped with a notice.

Attribution: the operator check contains data from adsb.lol (ODbL) and the Open Glider Network (ODbL). OGN data is
never older than 24 hours when fetched or stored, and devices that are not tracked or not identified are dropped.

**Maintainer TODO (setup)**, once: create the GitHub environment `movement-detection` without required reviewers,
with `develop` (the default branch, where the schedule runs) as its only deployment branch, so that workflows of
other branches cannot read its secrets. Then per project/env with the flag (currently `LSZE_TEST`, `LSZE_PROD`,
`LSZT_TEST` and `LSZT_PROD`):
1. Generate a token, e.g. `openssl rand -base64 32`, and store it as secret
   `MOVEMENT_DETECTION_TOKEN_<PROJECT>_<TEST|PROD>` of the environment `movement-detection`.
2. Store its SHA-256 in the database of that project/env: get the hash with
   `read -rs TOKEN && printf '%s' "$TOKEN" | sha256sum` (paste the token, then Enter; it stays out of the shell
   history) and set `/serviceTokens/movementDetection/sha256` to the 64 hex characters, in the Firebase console or
   with `firebase database:set /serviceTokens/movementDetection --data '{"sha256":"<hex>"}' --project <firebase
   project>`. To rotate the token, change the secret and the hash; until both are changed, the uploads fail with
   401.
3. Set `/logins/<uid>/movementDetectionVisible` to `true` for each admin who follows up on the detections, and
   check that each of them is an admin (`/admins/<uid>`).
4. Start the workflow once by hand ("Run workflow", source `both`) and check the "Abgleich" tab.

**Teardown** (turning the flag off again), in this order:
1. Delete the secret `MOVEMENT_DETECTION_TOKEN_<PROJECT>_<TEST|PROD>` (the workflow then skips the project/env)
   and remove `/serviceTokens/movementDetection` from the database.
2. `firebase functions:delete movementDetectionsOnDepartureWrite movementDetectionsOnArrivalWrite
   scheduledCleanupMovementDetections --region europe-west1 --project <firebase project> --force` (the
   non-interactive `firebase deploy --only functions` aborts when it would have to delete functions).
3. Remove `/movementDetections` from the database.
4. Set the flag to false or remove it together with the block, and deploy; the workflow no longer lists the
   project/env.

## Full example


```json
{
  "aerodrome": {
    "name": "Lommis",
    "ICAO": "LSZT",
    "runways": [
      {
        "name": "06",
        "type": "G"
      },
      {
        "name": "24",
        "type": "G"
      }
    ],
    "departureRoutes": [
      {
        "name": "south",
        "label": "Sektor Süd"
      },
      {
        "name": "matzingen",
        "label": "Matzingen"
      }
    ],
    "arrivalRoutes": [
      {
        "name": "north",
        "label": "Sektor Nord"
      },
      {
        "name": "south",
        "label": "Sektor Süd"
      }
    ]
  },
  "environments": {
    "test": {
      "firebaseProjectId": "lszt-test",
      "firebaseDatabaseUrl": "https://lszt-test-default-rtdb.europe-west1.firebasedatabase.app",
      "firebaseApiKey": "<API key>"
    },
    "production": {
      "firebaseProjectId": "lszt-prod",
      "firebaseDatabaseUrl": "https://lszt-prod-default-rtdb.europe-west1.firebasedatabase.app",
      "firebaseApiKey": "<API key>"
    }
  },
  "theme": "lszt",
  "title": "MFGT Bewegungen",
  "enabledFlightTypes": [
      "private",
      "commercial",
      "instruction",
      "aerotow",
      "paradrop"
    ]
}
```
