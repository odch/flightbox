'use strict';

const fs = require('fs');
const projects = require('../projects');
const defaultConf = require('../projects/default.json');
const aircraftCategoriesData = require('../src/util/aircraftCategoriesData');
const { validateCentralLogin } = require('../functions/api/http/centralLoginConfig');
// The checks of the PPR config (tasks/generatePprConfig.js), so both accept
// the same values
const { SAFE_COLOR_REGEX } = require('../functions/email/themeColor');
const { httpsOrigin } = require('../functions/ppr/httpsOrigin');

// Builds the tenant config the Cloud Functions need (airstat report,
// movement writes, movement detection, the pilot app's GET /app/config) and
// the movement detection job read from a project file, resolved exactly
// like the client's `__CONF__` in webpack.config.js. Only whitelisted fields
// are returned, so secrets and unrelated settings (API keys, fees, theme,
// ...) never reach functions/.

const ENVS = ['test', 'production'];

const ICAO_RE = /^[A-Z0-9]{4}$/;

// Who may read and write which movement (functions/movements/domain) is
// decided by these fields, one value per project for every environment.
// Until PR I3c the database rules read them from the top level only; the
// restriction is kept as it was (no project sets them per environment),
// lifting it is a decision of its own.
const TOP_LEVEL_ONLY = ['enabledFlightTypes', 'loginForm', 'lockOnDateTime'];

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

const isPlainObject = value =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

// Optional values are not set when absent or null (an environment can set
// null to drop a top-level value).
const isSet = value => value !== undefined && value !== null;

const isNonEmptyString = value => typeof value === 'string' && value.trim() !== '';

function configError(project, env, field, problem) {
  return new Error(
    `Invalid server config for project "${project}" (env "${env}"): ${field} ${problem}`
  );
}

// Same shallow merge as webpack.config.js:11-16. An environment-level key
// replaces the whole top-level value (e.g. `aerodrome`), it is not merged.
function mergeEnvironment(project, conf, env) {
  if (!ENVS.includes(env)) {
    throw configError(project, env, 'env', `must be one of ${ENVS.join(', ')}`);
  }
  const { environments, ...rest } = conf;
  if (!isPlainObject(environments) || !hasOwn(environments, env) || !isPlainObject(environments[env])) {
    throw configError(project, env, `environments.${env}`, 'is not defined');
  }
  TOP_LEVEL_ONLY.forEach(key => {
    if (hasOwn(environments[env], key)) {
      throw configError(project, env, `environments.${env}.${key}`,
        'is not supported: set it at the top level of the project, for every environment');
    }
  });
  return { ...rest, ...environments[env] };
}

// The client reads runways as `objectToArray(packinize(runways))`:
// packinize turns the array into an index-keyed object and objectToArray
// sorts those keys as strings ("10" before "2"). Use the same order so a
// tenant with more than ten runways sees them identically on both sides.
function clientOrder(array) {
  return Object.keys(array).sort().map(key => array[key]);
}

function buildRunways(project, env, runways) {
  if (!Array.isArray(runways) || runways.length === 0) {
    throw configError(project, env, 'aerodrome.runways', 'must be a non-empty array');
  }
  const seen = new Set();
  return clientOrder(runways).map(runway => {
    if (!isPlainObject(runway)) {
      throw configError(project, env, 'aerodrome.runways', `contains a non-object entry: ${JSON.stringify(runway)}`);
    }
    if (typeof runway.name !== 'string' || runway.name === '') {
      throw configError(project, env, 'aerodrome.runways[].name', `must be a non-empty string: ${JSON.stringify(runway.name)}`);
    }
    if (typeof runway.type !== 'string') {
      throw configError(project, env, `aerodrome.runways[${runway.name}].type`, `must be a string: ${JSON.stringify(runway.type)}`);
    }
    if (seen.has(runway.name)) {
      throw configError(project, env, 'aerodrome.runways', `contains duplicate name "${runway.name}"`);
    }
    seen.add(runway.name);
    return { name: runway.name, type: runway.type };
  });
}

// Departure/arrival routes: the name (what the movements store and the
// movement API checks) and the label (display text, for the pilot app). Same order
// as the client reads them; an empty list is allowed (only 'circuits'
// remains, see validateMovement.js).
function buildRoutes(project, env, routes, field) {
  if (!Array.isArray(routes)) {
    throw configError(project, env, field, 'must be an array');
  }
  const seen = new Set();
  return clientOrder(routes).map(route => {
    if (!isPlainObject(route) || typeof route.name !== 'string' || route.name === '') {
      throw configError(project, env, `${field}[].name`, `must be a non-empty string: ${JSON.stringify(route)}`);
    }
    if (!isNonEmptyString(route.label)) {
      throw configError(project, env, `${field}[${route.name}].label`, `must be a non-empty string: ${JSON.stringify(route.label)}`);
    }
    if (seen.has(route.name)) {
      throw configError(project, env, field, `contains duplicate name "${route.name}"`);
    }
    seen.add(route.name);
    return { name: route.name, label: route.label };
  });
}

// projects.load() merges projects/default.json, so the default only applies
// to a conf passed in directly; it is the client's default either way. In
// the configured order, which the pilot app shows (GET /app/config): the
// movement domain treats the list as a set, and the web app
// shows its own order (src/util/flightTypes.ts).
function buildFlightTypes(project, env, merged) {
  const flightTypes = hasOwn(merged, 'enabledFlightTypes')
    ? merged.enabledFlightTypes
    : defaultConf.enabledFlightTypes;
  if (!Array.isArray(flightTypes) || flightTypes.length === 0) {
    throw configError(project, env, 'enabledFlightTypes', 'must be a non-empty array');
  }
  return flightTypes.map(flightType => {
    if (typeof flightType !== 'string' || flightType === '') {
      throw configError(project, env, 'enabledFlightTypes', `contains a non-string entry: ${JSON.stringify(flightType)}`);
    }
    return flightType;
  });
}

// The client's PAYMENT_METHODS (src/util/paymentMethods.ts) and the
// conditions of getEnabledPaymentMethods.
const PAYMENT_METHOD_NAMES = ['card', 'checkout', 'cash', 'card_external', 'twint_external', 'invoice'];
const PAYMENT_AUTH_CONDITIONS = ['kiosk', 'notKiosk'];
// A payment method type of Stripe (twint, paypal, ...). Also a key in the
// database and in the locales.
const PAYMENT_METHOD_TYPE = /^[a-z0-9_]+$/;

// paymentMethods as the client reads them (objectToArray of the packinized
// list): a name, or {name, authCondition, paymentMethodTypes}. The movement
// API offers a pilot the same methods as the app's arrival wizard. An online
// payment (checkout) may be limited to payment method types, and there may
// be several; no caller may get the same one twice.
function buildPaymentMethods(project, env, merged) {
  const methods = hasOwn(merged, 'paymentMethods') ? merged.paymentMethods : defaultConf.paymentMethods;
  if (!Array.isArray(methods)) {
    throw configError(project, env, 'paymentMethods', 'must be an array');
  }
  const entries = clientOrder(methods).map(method => {
    const entry = typeof method === 'string' ? { name: method } : method;
    if (!isPlainObject(entry) || !PAYMENT_METHOD_NAMES.includes(entry.name)) {
      throw configError(project, env, 'paymentMethods', `contains an unknown method: ${JSON.stringify(method)}`);
    }
    if (hasOwn(entry, 'authCondition') && !PAYMENT_AUTH_CONDITIONS.includes(entry.authCondition)) {
      throw configError(project, env, 'paymentMethods', `contains an unknown authCondition: ${JSON.stringify(method)}`);
    }
    if (hasOwn(entry, 'paymentMethodTypes')) {
      const types = entry.paymentMethodTypes;
      if (entry.name !== 'checkout' || !Array.isArray(types) || types.length === 0 || new Set(types).size !== types.length
        || !types.every(type => typeof type === 'string' && PAYMENT_METHOD_TYPE.test(type))) {
        throw configError(project, env, 'paymentMethods', `contains invalid paymentMethodTypes: ${JSON.stringify(method)}`);
      }
    }
    return {
      name: entry.name,
      ...(hasOwn(entry, 'authCondition') ? { authCondition: entry.authCondition } : {}),
      ...(hasOwn(entry, 'paymentMethodTypes') ? { paymentMethodTypes: entry.paymentMethodTypes } : {})
    };
  });
  PAYMENT_AUTH_CONDITIONS.forEach(condition => {
    const offered = entries
      .filter(entry => entry.authCondition === undefined || entry.authCondition === condition)
      .map(entry => [entry.name, ...(entry.paymentMethodTypes || []).slice().sort()].join(' '));
    if (new Set(offered).size !== offered.length) {
      throw configError(project, env, 'paymentMethods', `offers a method twice (${condition}): ${JSON.stringify(methods)}`);
    }
  });
  return entries;
}

function buildLoginForm(project, env, merged) {
  const loginForm = hasOwn(merged, 'loginForm') ? merged.loginForm : defaultConf.loginForm;
  if (typeof loginForm !== 'string' || loginForm === '') {
    throw configError(project, env, 'loginForm', `must be a non-empty string: ${JSON.stringify(loginForm)}`);
  }
  return loginForm;
}

function buildAerodrome(project, env, aerodrome, field = 'aerodrome') {
  if (!isPlainObject(aerodrome)) {
    throw configError(project, env, field, 'must be an object');
  }
  if (typeof aerodrome.ICAO !== 'string' || !ICAO_RE.test(aerodrome.ICAO)) {
    throw configError(project, env, `${field}.ICAO`, `must match ${ICAO_RE}: ${JSON.stringify(aerodrome.ICAO)}`);
  }
  if (!isNonEmptyString(aerodrome.name)) {
    throw configError(project, env, `${field}.name`, `must be a non-empty string: ${JSON.stringify(aerodrome.name)}`);
  }
  const noRunwayIfHelicopter = hasOwn(aerodrome, 'noRunwayIfHelicopter') ? aerodrome.noRunwayIfHelicopter : false;
  if (typeof noRunwayIfHelicopter !== 'boolean') {
    throw configError(project, env, `${field}.noRunwayIfHelicopter`, `must be a boolean: ${JSON.stringify(noRunwayIfHelicopter)}`);
  }
  return {
    ICAO: aerodrome.ICAO,
    name: aerodrome.name,
    runways: buildRunways(project, env, aerodrome.runways),
    departureRoutes: buildRoutes(project, env, aerodrome.departureRoutes, `${field}.departureRoutes`),
    arrivalRoutes: buildRoutes(project, env, aerodrome.arrivalRoutes, `${field}.arrivalRoutes`),
    // The app's wizard asks for no runway for helicopters, and the movement
    // API checks the same (checkAppRules.js).
    noRunwayIfHelicopter
  };
}

// What the movement API checks of the aerodrome: ICAO (circuits), runway
// and route names (as sets, order does not matter to the checks).
const movementCheckView = aerodrome => JSON.stringify({
  ICAO: aerodrome.ICAO,
  runways: aerodrome.runways.map(({ name }) => name).sort(),
  departureRoutes: aerodrome.departureRoutes.map(({ name }) => name).sort(),
  arrivalRoutes: aerodrome.arrivalRoutes.map(({ name }) => name).sort()
});

// An environment-level aerodrome must not change what the movement API
// checks: until PR I3c the database rules read it from the top level only,
// and the restriction is kept as it was (see TOP_LEVEL_ONLY).
function assertMovementAerodromeIsTopLevel(project, env, conf, aerodrome) {
  if (!hasOwn(conf.environments[env], 'aerodrome')) {
    return;
  }
  const topLevel = buildAerodrome(project, env, conf.aerodrome);
  if (movementCheckView(topLevel) !== movementCheckView(aerodrome)) {
    throw configError(project, env, `environments.${env}.aerodrome`,
      'must not change ICAO, runway or route names: the movement API checks them, '
      + 'set them at the top level of the project, for every environment');
  }
}

// Optional: access tokens of the central login for the app API
// (functions/api/http/loginTokens.js). Only in the output when configured.
function buildCentralLogin(project, env, merged) {
  if (!hasOwn(merged, 'centralLogin')) {
    return {};
  }
  try {
    const { issuer, jwksUri, audience } = validateCentralLogin(merged.centralLogin);
    return { centralLogin: { issuer, jwksUri, audience } };
  } catch (e) {
    throw configError(project, env, 'centralLogin', e.message);
  }
}

// The path of the web app the login sends a pilot back to after the silent
// sign-in (src/util/centralSignIn.ts, CALLBACK_PATH). One segment only: the
// page loads its scripts and icons relative to the path (index.html), so
// under a deeper path they would not load.
const CENTRAL_SIGN_IN_PATH = '/central-sign-in';

/**
 * The silent sign-in through the central login, where the environment's
 * centralLogin names the web app's client there (`webClientId`): a pilot
 * signed in to the login (e.g. through the pilot app) is signed in to this
 * instance's web app without a page. {issuer, jwksUri, clientId,
 * redirectUri}, the redirect URI being <appUrl>/central-sign-in, as the
 * login's FLIGHTBOX_WEB_CLIENTS registers it, and profileUrl when
 * centralLogin has it (the sign-in then takes over the pilot's profile
 * from the pilot app); null without webClientId.
 * Only for personal logins (loginForm "email"): the sign-in is a pilot's
 * own session. Pure; the web app's build (webpack.config.js) takes the same.
 */
function buildCentralSignIn(project, env, merged) {
  const config = merged.centralLogin;
  if (!isPlainObject(config) || !hasOwn(config, 'webClientId')) {
    return null;
  }
  try {
    validateCentralLogin(config);
  } catch (e) {
    throw configError(project, env, 'centralLogin', e.message);
  }
  if (buildLoginForm(project, env, merged) !== 'email') {
    throw configError(project, env, 'centralLogin.webClientId', 'needs loginForm "email" (personal logins)');
  }
  const appUrl = buildAppUrl(project, env, merged, merged.firebaseProjectId);
  return {
    issuer: config.issuer,
    jwksUri: config.jwksUri,
    clientId: config.webClientId,
    redirectUri: `${appUrl}${CENTRAL_SIGN_IN_PATH}`,
    ...(config.profileUrl ? { profileUrl: config.profileUrl } : {})
  };
}

/**
 * Whether the web app's login page offers the central login alone
 * (`centralLoginOnly`): a button to the login in place of the e-mail code
 * and this instance's passkeys, which sends the request of the silent
 * sign-in without prompt=none. Needs that sign-in (centralLogin.webClientId)
 * and passkeysEnabled off: the login keeps the pilots' passkeys, the login
 * page here offers none. Pure; the web app's build (webpack.config.js)
 * checks the same, the app reads the flag from its configuration.
 */
function buildCentralLoginOnly(project, env, merged) {
  if (!readFlag(project, env, merged, 'centralLoginOnly')) {
    return false;
  }
  if (buildCentralSignIn(project, env, merged) === null) {
    throw configError(project, env, 'centralLoginOnly', 'needs centralLogin.webClientId (the silent sign-in)');
  }
  if (merged.passkeysEnabled === true) {
    throw configError(project, env, 'centralLoginOnly', 'needs passkeysEnabled off: the login keeps the passkeys');
  }
  return true;
}

/**
 * Whether the instance signs pilots in with Firebase Authentication
 * (`firebaseAuth`). Firebase Authentication runs globally, not in Europe;
 * instances that turn it off (`false`) sign pilots in with the central
 * login alone. Absent means true (today's behaviour); only the boolean
 * false turns it off, any other value is refused (null too: a switch that
 * turns off the authentication must be explicit). False needs the central
 * login alone (`centralLoginOnly` and what it needs): the e-mail code, this
 * instance's passkeys and the username/password login all end in a Firebase
 * custom token. Pure; the web app's build (webpack.config.js) checks the
 * same. Nothing reads the switch yet but the validation and the built
 * configs: later steps switch the functions and the app to the instance's
 * own sessions.
 */
function buildFirebaseAuth(project, env, merged) {
  if (!hasOwn(merged, 'firebaseAuth')) {
    return true;
  }
  const value = merged.firebaseAuth;
  if (typeof value !== 'boolean') {
    throw configError(project, env, 'firebaseAuth', `must be a boolean: ${JSON.stringify(value)}`);
  }
  if (value) {
    return true;
  }
  if (!buildCentralLoginOnly(project, env, merged)) {
    throw configError(project, env, 'firebaseAuth',
      'false needs centralLoginOnly true: only the central login signs in without Firebase Authentication');
  }
  return false;
}

const FUNCTIONS_REGION = 'europe-west1';
const DEMO_PROJECT_RE = /^demo-[a-z0-9-]+$/;
const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The origin of the Cloud Functions the web app calls (`functionsOrigin`,
 * __FUNCTIONS_ORIGIN__ of webpack.config.js, src/util/functionsUrl.ts).
 * Absent means exactly today's https://europe-west1-<firebaseProjectId>.cloudfunctions.net.
 * Set, it is allowed only for an emulator-only demo-* project and only as
 * the functions emulator on this machine:
 * http://(127.0.0.1|localhost):<port>/<firebaseProjectId>/europe-west1.
 * Anything else fails loudly, so a config of a deployed project can never
 * point the app elsewhere. Pure; the functions deploy checks it as well
 * (buildServerConfig).
 */
function buildFunctionsOrigin(project, env, merged) {
  const { firebaseProjectId } = merged;
  if (!isNonEmptyString(firebaseProjectId)) {
    throw configError(project, env, 'firebaseProjectId', `must be a non-empty string: ${JSON.stringify(firebaseProjectId)}`);
  }
  if (!hasOwn(merged, 'functionsOrigin')) {
    return `https://${FUNCTIONS_REGION}-${firebaseProjectId}.cloudfunctions.net`;
  }
  const value = merged.functionsOrigin;
  if (!DEMO_PROJECT_RE.test(firebaseProjectId)) {
    throw configError(project, env, 'functionsOrigin',
      `is allowed only for an emulator-only demo-* project, not "${firebaseProjectId}"`);
  }
  const emulator = new RegExp(
    `^http://(?:127\\.0\\.0\\.1|localhost):([0-9]{1,5})/${escapeRegExp(firebaseProjectId)}/${FUNCTIONS_REGION}$`);
  const match = typeof value === 'string' ? emulator.exec(value) : null;
  const port = match ? Number(match[1]) : 0;
  if (!match || port < 1 || port > 65535) {
    throw configError(project, env, 'functionsOrigin',
      `must be the functions emulator, http://127.0.0.1:<port>/${firebaseProjectId}/${FUNCTIONS_REGION} `
      + `(or localhost): ${JSON.stringify(value)}`);
  }
  return value;
}

// --- the pilot app (GET /app/config, functions/pilotApp) --------------------

const DEFAULT_TIME_ZONE = 'Europe/Zurich';

function isTimeZone(value) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch (e) {
    return false;
  }
}

function readReferencePoint(project, env, value) {
  const field = 'aerodrome.referencePoint';
  if (!isPlainObject(value) || Object.keys(value).sort().join() !== 'lat,lon') {
    throw configError(project, env, field, `must be an object with exactly lat and lon: ${JSON.stringify(value)}`);
  }
  const inRange = (coordinate, max) => typeof coordinate === 'number' && Number.isFinite(coordinate)
    && coordinate >= -max && coordinate <= max;
  if (!inRange(value.lat, 90) || !inRange(value.lon, 180)) {
    throw configError(project, env, field, `must have lat in [-90, 90] and lon in [-180, 180]: ${JSON.stringify(value)}`);
  }
  return { lat: value.lat, lon: value.lon };
}

/**
 * The aerodrome's time zone and reference point (WGS 84 degrees): those of
 * the aerodrome if set (`aerodrome.timeZone`, `aerodrome.referencePoint`),
 * else those of the movement detection block (also with its flag off),
 * else Europe/Zurich and null. `movementDetection` is the validated block
 * or undefined.
 */
function buildAerodromeLocation(project, env, aerodrome, movementDetection) {
  let timeZone = movementDetection ? movementDetection.timeZone : DEFAULT_TIME_ZONE;
  if (isSet(aerodrome.timeZone)) {
    if (typeof aerodrome.timeZone !== 'string' || !isTimeZone(aerodrome.timeZone)) {
      throw configError(project, env, 'aerodrome.timeZone', `must be an IANA time zone: ${JSON.stringify(aerodrome.timeZone)}`);
    }
    timeZone = aerodrome.timeZone;
  }
  let referencePoint = movementDetection ? { ...movementDetection.referencePoint } : null;
  if (isSet(aerodrome.referencePoint)) {
    referencePoint = readReferencePoint(project, env, aerodrome.referencePoint);
  }
  return { timeZone, referencePoint };
}

const FEE_TABLE_ENTRY_KEYS = ['billingProduct', 'fee', 'mtowMax', 'mtowMin'];
const isFeeAmount = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;

// One fee table of the default tariff (src/util/landingFeeStrategies/
// default.ts): {<flight type>|default: {<aircraft origin>|default:
// [{mtowMin?, mtowMax?, fee, billingProduct?}, ...]}}.
function readFeeTable(project, env, field, table) {
  const fail = (path, problem) => configError(project, env, path, problem);
  if (!isPlainObject(table) || Object.keys(table).length === 0) {
    throw fail(field, 'must be a non-empty object by flight type');
  }
  for (const [flightType, byOrigin] of Object.entries(table)) {
    if (!isPlainObject(byOrigin) || Object.keys(byOrigin).length === 0) {
      throw fail(`${field}.${flightType}`, 'must be a non-empty object by aircraft origin');
    }
    for (const [origin, ranges] of Object.entries(byOrigin)) {
      const path = `${field}.${flightType}.${origin}`;
      if (!Array.isArray(ranges) || ranges.length === 0) {
        throw fail(path, 'must be a non-empty list of weight bands');
      }
      ranges.forEach((range, i) => {
        const ok = isPlainObject(range)
          && Object.keys(range).every(key => FEE_TABLE_ENTRY_KEYS.includes(key))
          && isFeeAmount(range.fee)
          && (!hasOwn(range, 'mtowMin') || isFeeAmount(range.mtowMin))
          && (!hasOwn(range, 'mtowMax') || isFeeAmount(range.mtowMax))
          && (!hasOwn(range, 'billingProduct') || isNonEmptyString(range.billingProduct));
        if (!ok) {
          throw fail(`${path}[${i}]`,
            `must be {fee, mtowMin?, mtowMax?, billingProduct?} with amounts of at least 0: ${JSON.stringify(range)}`);
        }
      });
    }
  }
  return table;
}

/**
 * The fee tables of the default tariff, for the server's fees
 * (functions/fees, strategy `default`): `aerodrome.landingFees` and
 * `aerodrome.goAroundFees` of the top level, which the app's wizard uses
 * too (webpack.config.js). Only in the output when one is set.
 */
function buildFeeTables(project, env, aerodrome) {
  const tables = {};
  for (const name of ['landingFees', 'goAroundFees']) {
    if (isPlainObject(aerodrome) && isSet(aerodrome[name])) {
      tables[name] = readFeeTable(project, env, `aerodrome.${name}`, aerodrome[name]);
    }
  }
  return Object.keys(tables).length > 0 ? { feeTables: tables } : {};
}

// The main colour of the theme as configured (null if not), with the check
// of the PPR config: a hex colour or a colour name.
function buildThemeColor(project, env, { themeColor }) {
  if (!isSet(themeColor)) {
    return null;
  }
  if (typeof themeColor !== 'string' || !SAFE_COLOR_REGEX.test(themeColor)) {
    throw configError(project, env, 'themeColor',
      `must be a hex colour or a colour name (${SAFE_COLOR_REGEX}): ${JSON.stringify(themeColor)}`);
  }
  return themeColor;
}

// The https origin the app is served from: `appUrl` if set, else the
// Firebase Hosting default of the project.
function buildAppUrl(project, env, { appUrl }, firebaseProjectId) {
  const value = isSet(appUrl) ? appUrl : `https://${firebaseProjectId}.web.app`;
  const origin = httpsOrigin(value);
  if (origin === null) {
    throw configError(project, env, isSet(appUrl) ? 'appUrl' : 'firebaseProjectId',
      `must give an https origin like "https://example.web.app" (no credentials, path, query or fragment): ${JSON.stringify(value)}`);
  }
  return origin;
}

/**
 * What a pilot confirms before a departure (the departure wizard's
 * CommitRequirementsDialog), in the client's order, as {de, en?} without
 * the styles. Like the dialog: a plain string, or the `text` of an entry
 * without `de`, is the text in every language. [] when there are none.
 */
function buildCommitRequirements(project, env, merged) {
  const field = 'departureCommitRequirements';
  const list = hasOwn(merged, field) ? merged[field] : defaultConf[field];
  if (!isSet(list)) {
    return [];
  }
  if (!Array.isArray(list)) {
    throw configError(project, env, field, `must be an array: ${JSON.stringify(list)}`);
  }
  return clientOrder(list).map((entry, i) => {
    const invalid = () => configError(project, env, `${field}[${i}]`,
      `must be a non-empty string or an object with a non-empty "de": ${JSON.stringify(entry)}`);
    if (typeof entry === 'string') {
      if (!isNonEmptyString(entry)) {
        throw invalid();
      }
      return { de: entry };
    }
    if (!isPlainObject(entry)) {
      throw invalid();
    }
    const de = hasOwn(entry, 'de') ? entry.de : entry.text;
    if (!isNonEmptyString(de)) {
      throw invalid();
    }
    if (!isSet(entry.en)) {
      return { de };
    }
    if (!isNonEmptyString(entry.en)) {
      throw configError(project, env, `${field}[${i}].en`, `must be a non-empty string: ${JSON.stringify(entry.en)}`);
    }
    return { de, en: entry.en };
  });
}

// --- movementDetection (see projects/Configuration.md) ---------------------

const MD = 'movementDetection';
const REGISTRATION_RE = /^[A-Z0-9]{1,20}$/;
const AIRFIELD_CODE_RE = /^[A-Z0-9]{3,8}$/;
const CATEGORIES = ['powered', 'glider', 'helicopter', 'other', 'unknown'];
const EXPECTATIONS = ['expected', 'not_expected'];
const TOW_PLANE_MODES = ['daily_count', 'per_event'];

const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value);

// The integer degrees of the sector [fromDeg, toDeg), wrapping through 0
// when fromDeg > toDeg.
function sectorDegrees(fromDeg, toDeg) {
  const length = ((toDeg - fromDeg + 360) % 360) || 360;
  return Array.from({ length }, (_, i) => (fromDeg + i) % 360);
}

// Validates one movementDetection block. Every check throws a configError
// naming `movementDetection.<path>`; the result has exactly the input shape
// with arrays in clientOrder (no defaults are filled in).
function createMovementDetectionValidator(project, env) {
  const fail = (path, problem, value) => {
    throw configError(project, env, `${MD}${path}`, `${problem}: ${JSON.stringify(value)}`);
  };

  // Strict whitelist: unknown keys are typos.
  const object = (path, value, required, optional = []) => {
    if (!isPlainObject(value)) {
      fail(path, 'must be an object', value);
    }
    Object.keys(value).forEach(key => {
      if (!required.includes(key) && !optional.includes(key)) {
        fail(`${path}.${key}`, 'is not a known key', value[key]);
      }
    });
    required.forEach(key => {
      if (!hasOwn(value, key)) {
        fail(`${path}.${key}`, 'is required', null);
      }
    });
    return value;
  };

  const number = (path, value, options = {}) => {
    const { min = -Infinity, max = Infinity, minExclusive = false, maxExclusive = false, integer = false } = options;
    if (!isFiniteNumber(value) || (integer && !Number.isInteger(value))) {
      fail(path, integer ? 'must be an integer' : 'must be a number', value);
    }
    if (value < min || (minExclusive && value === min) || value > max || (maxExclusive && value === max)) {
      const lower = min === -Infinity ? '' : `${minExclusive ? '>' : '>='} ${min}`;
      const upper = max === Infinity ? '' : `${maxExclusive ? '<' : '<='} ${max}`;
      fail(path, `must be ${[lower, upper].filter(Boolean).join(' and ')}`, value);
    }
    return value;
  };

  const positive = (path, value) => number(path, value, { min: 0, minExclusive: true });
  const count = (path, value) => number(path, value, { min: 0, integer: true });

  const oneOf = (path, value, allowed) => {
    if (!allowed.includes(value)) {
      fail(path, `must be one of ${allowed.join(', ')}`, value);
    }
    return value;
  };

  const boolean = (path, value) => {
    if (typeof value !== 'boolean') {
      fail(path, 'must be a boolean', value);
    }
    return value;
  };

  // The packinized client copy of an empty array is {}; it is accepted
  // where allowEmptyObject is set and emitted as [].
  const array = (path, value, { nonEmpty = false, allowEmptyObject = false } = {}) => {
    if (allowEmptyObject && isPlainObject(value) && Object.keys(value).length === 0) {
      return [];
    }
    if (!Array.isArray(value)) {
      fail(path, 'must be an array', value);
    }
    if (nonEmpty && value.length === 0) {
      fail(path, 'must be a non-empty array', value);
    }
    return clientOrder(value);
  };

  const registrations = (path, value, { unique }) => {
    const list = array(path, value, { allowEmptyObject: true });
    const seen = new Set();
    list.forEach((registration, i) => {
      if (typeof registration !== 'string' || !REGISTRATION_RE.test(registration)) {
        fail(`${path}[${i}]`, `must match ${REGISTRATION_RE}`, registration);
      }
      if (unique && seen.has(registration)) {
        fail(`${path}[${i}]`, 'is a duplicate', registration);
      }
      seen.add(registration);
    });
    return list;
  };

  const names = list => (Array.isArray(list) ? list.filter(isPlainObject).map(item => item.name) : []);

  return function validate(block, aerodrome) {
    object('', block, [
      'timeZone', 'referencePoint', 'fieldElevationGeomFt', 'fieldElevationBaroFt', 'nearRadiusM', 'lowAglFt',
      'segmentGapS', 'stoppedMaxGsKt', 'touchAndGoMaxAglFt', 'runwayTrack', 'runways', 'sectorRingM',
      'departureSectors', 'arrivalSectors', 'adsb', 'ogn', 'matching', 'gliders', 'notExpectedCategories', 'retentionDays', 'ognRetentionDays'
    ], ['circuit']);

    oneOf('.timeZone', block.timeZone, ['Europe/Zurich']);

    object('.referencePoint', block.referencePoint, ['lat', 'lon']);
    const referencePoint = {
      lat: number('.referencePoint.lat', block.referencePoint.lat, { min: -90, max: 90 }),
      lon: number('.referencePoint.lon', block.referencePoint.lon, { min: -180, max: 180 })
    };
    const fieldElevationGeomFt = number('.fieldElevationGeomFt', block.fieldElevationGeomFt);
    const fieldElevationBaroFt = number('.fieldElevationBaroFt', block.fieldElevationBaroFt);
    const nearRadiusM = positive('.nearRadiusM', block.nearRadiusM);
    const lowAglFt = positive('.lowAglFt', block.lowAglFt);
    const segmentGapS = positive('.segmentGapS', block.segmentGapS);
    const stoppedMaxGsKt = positive('.stoppedMaxGsKt', block.stoppedMaxGsKt);
    const touchAndGoMaxAglFt = number('.touchAndGoMaxAglFt', block.touchAndGoMaxAglFt,
      { min: 0, minExclusive: true, max: lowAglFt });

    const track = object('.runwayTrack', block.runwayTrack, ['windowS', 'minGsKt', 'maxDistM', 'maxAglFt', 'points']);
    const runwayTrack = {
      windowS: positive('.runwayTrack.windowS', track.windowS),
      minGsKt: positive('.runwayTrack.minGsKt', track.minGsKt),
      maxDistM: positive('.runwayTrack.maxDistM', track.maxDistM),
      maxAglFt: positive('.runwayTrack.maxAglFt', track.maxAglFt),
      points: number('.runwayTrack.points', track.points, { min: 1, integer: true })
    };

    const aerodromeRunways = new Set(names(aerodrome.runways));
    const runwayNames = new Set();
    const runways = array('.runways', block.runways, { nonEmpty: true }).map((runway, i) => {
      const path = `.runways[${i}]`;
      object(path, runway, ['name', 'headingDeg']);
      if (typeof runway.name !== 'string' || !aerodromeRunways.has(runway.name)) {
        fail(`${path}.name`, 'must be a runway name of aerodrome.runways', runway.name);
      }
      if (runwayNames.has(runway.name)) {
        fail(`${path}.name`, 'is a duplicate', runway.name);
      }
      runwayNames.add(runway.name);
      return {
        name: runway.name,
        headingDeg: number(`${path}.headingDeg`, runway.headingDeg, { min: 0, max: 360, maxExclusive: true })
      };
    });

    const sectorRingM = number('.sectorRingM', block.sectorRingM, { min: nearRadiusM, minExclusive: true });

    // Departures take their sector from the bearing after the take-off,
    // arrivals from the bearing before the landing; each list names routes
    // of its own kind.
    const sectorList = (key, routesKey) => {
      const routeNames = new Set(names(aerodrome[routesKey]));
      const sectorNames = new Set();
      const degreeOwner = new Map();
      return array(`.${key}`, block[key]).map((sector, i) => {
        const path = `.${key}[${i}]`;
        object(path, sector, ['name', 'fromDeg', 'toDeg']);
        if (typeof sector.name !== 'string' || !routeNames.has(sector.name)) {
          fail(`${path}.name`, `must be a route name of aerodrome.${routesKey}`, sector.name);
        }
        if (sectorNames.has(sector.name)) {
          fail(`${path}.name`, 'is a duplicate', sector.name);
        }
        sectorNames.add(sector.name);
        const fromDeg = number(`${path}.fromDeg`, sector.fromDeg, { min: 0, max: 360, maxExclusive: true, integer: true });
        const toDeg = number(`${path}.toDeg`, sector.toDeg, { min: 0, minExclusive: true, max: 360, integer: true });
        if (fromDeg === toDeg) {
          fail(`${path}.toDeg`, 'must differ from fromDeg', toDeg);
        }
        sectorDegrees(fromDeg, toDeg).forEach(degree => {
          if (degreeOwner.has(degree)) {
            fail(path, `overlaps sector "${degreeOwner.get(degree)}" at ${degree} degrees`, sector.name);
          }
          degreeOwner.set(degree, sector.name);
        });
        return { name: sector.name, fromDeg, toDeg };
      });
    };
    const departureSectors = sectorList('departureSectors', 'departureRoutes');
    const arrivalSectors = sectorList('arrivalSectors', 'arrivalRoutes');

    const adsb = object('.adsb', block.adsb, ['enabled', 'box', 'maxAltBaroFt']);
    const box = object('.adsb.box', adsb.box, ['minLat', 'maxLat', 'minLon', 'maxLon']);
    const adsbBox = {
      minLat: number('.adsb.box.minLat', box.minLat, { min: -90, max: 90 }),
      maxLat: number('.adsb.box.maxLat', box.maxLat, { min: -90, max: 90 }),
      minLon: number('.adsb.box.minLon', box.minLon, { min: -180, max: 180 }),
      maxLon: number('.adsb.box.maxLon', box.maxLon, { min: -180, max: 180 })
    };
    if (adsbBox.minLat >= adsbBox.maxLat) {
      fail('.adsb.box.maxLat', 'must be greater than minLat', adsbBox.maxLat);
    }
    if (adsbBox.minLon >= adsbBox.maxLon) {
      fail('.adsb.box.maxLon', 'must be greater than minLon', adsbBox.maxLon);
    }
    if (referencePoint.lat < adsbBox.minLat || referencePoint.lat > adsbBox.maxLat
      || referencePoint.lon < adsbBox.minLon || referencePoint.lon > adsbBox.maxLon) {
      fail('.adsb.box', 'must contain the referencePoint', adsbBox);
    }
    const adsbOut = {
      enabled: boolean('.adsb.enabled', adsb.enabled),
      box: adsbBox,
      maxAltBaroFt: positive('.adsb.maxAltBaroFt', adsb.maxAltBaroFt)
    };

    const ogn = object('.ogn', block.ogn, ['enabled', 'airfieldCode', 'maxAgeH']);
    const ognOut = { enabled: boolean('.ogn.enabled', ogn.enabled) };
    if (typeof ogn.airfieldCode !== 'string' || !AIRFIELD_CODE_RE.test(ogn.airfieldCode)) {
      fail('.ogn.airfieldCode', `must match ${AIRFIELD_CODE_RE}`, ogn.airfieldCode);
    }
    ognOut.airfieldCode = ogn.airfieldCode;
    ognOut.maxAgeH = number('.ogn.maxAgeH', ogn.maxAgeH, { min: 0, minExclusive: true, max: 24 });

    const matching = object('.matching', block.matching,
      ['timeToleranceMin', 'absorbBeforeMin', 'absorbAfterMin', 'duplicateWindowS']);
    const matchingOut = {
      timeToleranceMin: count('.matching.timeToleranceMin', matching.timeToleranceMin),
      absorbBeforeMin: count('.matching.absorbBeforeMin', matching.absorbBeforeMin),
      absorbAfterMin: count('.matching.absorbAfterMin', matching.absorbAfterMin),
      duplicateWindowS: count('.matching.duplicateWindowS', matching.duplicateWindowS)
    };

    const gl = object('.gliders', block.gliders,
      ['aerotowed', 'untowed', 'towPlanes', 'towCountTolerance'],
      ['selfLaunchRegistrations', 'towPlaneRegistrations']);
    const gliders = {
      aerotowed: oneOf('.gliders.aerotowed', gl.aerotowed, EXPECTATIONS),
      untowed: oneOf('.gliders.untowed', gl.untowed, EXPECTATIONS)
    };
    if (hasOwn(gl, 'selfLaunchRegistrations')) {
      gliders.selfLaunchRegistrations = registrations('.gliders.selfLaunchRegistrations',
        gl.selfLaunchRegistrations, { unique: true });
    }
    gliders.towPlanes = oneOf('.gliders.towPlanes', gl.towPlanes, TOW_PLANE_MODES);
    gliders.towCountTolerance = count('.gliders.towCountTolerance', gl.towCountTolerance);
    if (hasOwn(gl, 'towPlaneRegistrations')) {
      gliders.towPlaneRegistrations = registrations('.gliders.towPlaneRegistrations',
        gl.towPlaneRegistrations, { unique: false });
    }

    const categories = new Set();
    const notExpectedCategories = array('.notExpectedCategories', block.notExpectedCategories).map((category, i) => {
      oneOf(`.notExpectedCategories[${i}]`, category, CATEGORIES);
      if (categories.has(category)) {
        fail(`.notExpectedCategories[${i}]`, 'is a duplicate', category);
      }
      categories.add(category);
      return category;
    });

    // Optional: the fixed traffic circuit of the aerodrome; detections then
    // come from the circuit legs (tasks/movementDetection/circuit.js).
    let circuit;
    if (hasOwn(block, 'circuit')) {
      const c = object('.circuit', block.circuit, ['axisDeg', 'side', 'runwayHalfLengthM', 'downwind']);
      const axisDeg = number('.circuit.axisDeg', c.axisDeg, { min: 0, max: 360, maxExclusive: true });
      // Both directions of the axis need their own runway (heading within
      // 30 degrees): the circuit names the runway by the approach end.
      [axisDeg, (axisDeg + 180) % 360].forEach(direction => {
        const ok = runways.some(runway => {
          const diff = Math.abs(((runway.headingDeg - direction) % 360 + 540) % 360 - 180);
          return diff <= 30;
        });
        if (!ok) {
          fail('.circuit.axisDeg', `needs a runway heading within 30 degrees of ${direction}`, axisDeg);
        }
      });
      const dw = object('.circuit.downwind', c.downwind,
        ['minOffsetM', 'maxOffsetM', 'maxAlongM', 'minAglFt', 'maxAglFt']);
      const minOffsetM = positive('.circuit.downwind.minOffsetM', dw.minOffsetM);
      const minAglFt = positive('.circuit.downwind.minAglFt', dw.minAglFt);
      circuit = {
        axisDeg,
        side: oneOf('.circuit.side', c.side, ['left', 'right']),
        runwayHalfLengthM: positive('.circuit.runwayHalfLengthM', c.runwayHalfLengthM),
        downwind: {
          minOffsetM,
          maxOffsetM: number('.circuit.downwind.maxOffsetM', dw.maxOffsetM, { min: minOffsetM, minExclusive: true }),
          maxAlongM: positive('.circuit.downwind.maxAlongM', dw.maxAlongM),
          minAglFt,
          maxAglFt: number('.circuit.downwind.maxAglFt', dw.maxAglFt, { min: minAglFt, minExclusive: true })
        }
      };
    }

    const retentionDays = number('.retentionDays', block.retentionDays, { min: 1, max: 400, integer: true });
    const ognRetentionDays = number('.ognRetentionDays', block.ognRetentionDays,
      { min: 1, max: retentionDays, integer: true });

    const result = {
      timeZone: block.timeZone,
      referencePoint,
      fieldElevationGeomFt,
      fieldElevationBaroFt,
      nearRadiusM,
      lowAglFt,
      segmentGapS,
      stoppedMaxGsKt,
      touchAndGoMaxAglFt,
      runwayTrack,
      runways,
      sectorRingM,
      departureSectors,
      arrivalSectors,
      adsb: adsbOut,
      ogn: ognOut,
      matching: matchingOut,
      gliders,
      notExpectedCategories,
      retentionDays,
      ognRetentionDays
    };
    if (circuit) {
      result.circuit = circuit;
    }
    return result;
  };
}

/**
 * Pure. Returns the validated movementDetection block of the merged config,
 * or undefined when it has none. A present block is always validated, also
 * with the flag off, so a broken block cannot wait for the day it is enabled.
 */
function buildMovementDetection(project, env, merged) {
  if (!hasOwn(merged, MD)) {
    return undefined;
  }
  const aerodrome = isPlainObject(merged.aerodrome) ? merged.aerodrome : {};
  return createMovementDetectionValidator(project, env)(merged[MD], aerodrome);
}

// Optional flags: absent means false, like the client's `=== true` checks.
function readFlag(project, env, merged, key) {
  if (hasOwn(merged, key) && typeof merged[key] !== 'boolean') {
    throw configError(project, env, key, `must be a boolean: ${JSON.stringify(merged[key])}`);
  }
  return merged[key] === true;
}

/**
 * Pure. `conf` is what `projects.load(project)` returns, `env` is 'test' or
 * 'production'. Throws when the config is not usable by the functions; the
 * message names the project, env and field.
 */
function buildServerConfig(project, conf, env) {
  if (!isPlainObject(conf)) {
    throw configError(project, env, 'conf', 'must be an object');
  }
  const merged = mergeEnvironment(project, conf, env);

  const { firebaseProjectId } = merged;
  if (typeof firebaseProjectId !== 'string' || firebaseProjectId === '') {
    throw configError(project, env, 'firebaseProjectId', `must be a non-empty string: ${JSON.stringify(firebaseProjectId)}`);
  }
  // The app writes movements through the API on every project; a leftover
  // switch would suggest it still turns something on or off.
  if (hasOwn(merged, 'movementWritesViaApi')) {
    throw configError(project, env, 'movementWritesViaApi',
      'was removed: the app writes movements through the API on every project');
  }
  const { ICAO, name, ...aerodromeRest } = buildAerodrome(project, env, merged.aerodrome);
  const centralLogin = buildCentralLogin(project, env, merged);
  const centralSignIn = buildCentralSignIn(project, env, merged);
  // Validated only: the functions do not need it.
  buildCentralLoginOnly(project, env, merged);
  const firebaseAuth = buildFirebaseAuth(project, env, merged);
  // Validated only: the app calls the functions there (webpack.config.js)
  buildFunctionsOrigin(project, env, merged);
  assertMovementAerodromeIsTopLevel(project, env, conf, { ICAO, ...aerodromeRest });

  const movementDetectionEnabled = readFlag(project, env, merged, 'movementDetectionEnabled');
  const movementDetection = buildMovementDetection(project, env, merged);
  if (movementDetectionEnabled && movementDetection === undefined) {
    throw configError(project, env, MD, 'is required when movementDetectionEnabled is true');
  }

  const aerodrome = {
    ICAO,
    name,
    ...buildAerodromeLocation(project, env, merged.aerodrome, movementDetection),
    ...aerodromeRest
  };

  const config = {
    project,
    env,
    firebaseProjectId,
    reportApiEnabled: readFlag(project, env, merged, 'reportApiEnabled'),
    memberManagement: readFlag(project, env, merged, 'memberManagement'),
    movementDetectionEnabled,
    lockOnDateTime: readFlag(project, env, merged, 'lockOnDateTime'),
    loginForm: buildLoginForm(project, env, merged),
    // The movement list masks the contact data of others for non-admins
    // (as the app's list did).
    maskContactInformation: readFlag(project, env, merged, 'maskContactInformation'),
    enabledFlightTypes: buildFlightTypes(project, env, merged),
    // Not per project: the categories the movement API accepts
    // (aircraftCategory).
    aircraftCategories: aircraftCategoriesData.map(category => category.name),
    aerodrome,
    // What the arrival wizard offers for paying the landing fee.
    paymentMethods: buildPaymentMethods(project, env, merged),
    homebasePayment: readFlag(project, env, merged, 'homebasePayment'),
    // For the pilot app (GET /app/config), with the aerodrome's name, time
    // zone, reference point and route labels.
    themeColor: buildThemeColor(project, env, merged),
    appUrl: buildAppUrl(project, env, merged, firebaseProjectId),
    departureCommitRequirements: buildCommitRequirements(project, env, merged),
    // Whether the instance signs in with Firebase Authentication; always a
    // boolean here. The functions' fallback (functions/projectConfig.js,
    // DISABLED) lacks it, so readers treat only false as off. Not read by
    // the functions yet (later steps).
    firebaseAuth,
    ...buildFeeTables(project, env, conf.aerodrome),
    ...centralLogin,
    ...(centralSignIn ? { centralSignIn } : {})
  };
  if (movementDetectionEnabled) {
    config.movementDetection = movementDetection;
  }
  return config;
}

function buildServerConfigFor(project, env) {
  return buildServerConfig(project, projects.load(project), env);
}

const USAGE = 'Usage: node tasks/generateServerConfig.js <project> <test|production> <output file>'
  + ' [<expected Firebase project>]';

// Writes the config of a project/env as JSON for the functions deploy (see
// .github/workflows and functions/projectConfig.js). Returns the exit code;
// an invalid config, or one for another Firebase project than the deploy
// target, fails the deploy instead of shipping a config the functions ignore.
function main(args) {
  if (args.length < 3 || args.length > 4) {
    console.error(USAGE);
    return 1;
  }
  const [project, env, outFile, expectedProjectId] = args;
  try {
    const config = buildServerConfigFor(project, env);
    if (expectedProjectId !== undefined && config.firebaseProjectId !== expectedProjectId) {
      throw new Error(`Config of project "${project}" (env "${env}") is for Firebase project `
        + `"${config.firebaseProjectId}", not "${expectedProjectId}"`);
    }
    fs.writeFileSync(outFile, JSON.stringify(config, null, 2) + '\n');
  } catch (e) {
    console.error(e.message);
    return 1;
  }
  return 0;
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}

module.exports = {
  buildServerConfig,
  buildServerConfigFor,
  buildCentralSignIn,
  buildCentralLoginOnly,
  buildFirebaseAuth,
  buildFunctionsOrigin,
  CENTRAL_SIGN_IN_PATH,
  buildMovementDetection,
  mergeEnvironment,
  main
};
