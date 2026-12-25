'use strict';

// What the pilot app (odch/flightbox-app) needs to know about this instance
// (GET /app/config), built from the generated project config
// (functions/project-config.generated.json, tasks/generateServerConfig.js):
// the aerodrome, its runways and routes, what a movement may hold, how the
// landing fee can be paid, what a pilot confirms before a departure, which
// audience the central login issues tokens for and whether the pilot app
// sends the pilot's profile changes here, whether pilots request PPR in the
// pilot app; and what the aerodrome's admins
// set in the settings: the link to its privacy policy
// (/settings/privacyPolicyUrl) and whether pilots see the aerodrome status
// (/settings/aerodromeStatusBannerEnabled). Public: nothing secret,
// nothing personal.

// Of the answer's shape; the pilot app checks it.
const VERSION = 1;

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const SHORT_HEX_COLOR = /^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$/;

function configError(field, problem) {
  return new TypeError(`Invalid app config: ${field} ${problem}`);
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function string(value, field) {
  if (typeof value !== 'string' || value === '') {
    throw configError(field, 'must be a non-empty string');
  }
  return value;
}

function list(value, field, map) {
  if (!Array.isArray(value)) {
    throw configError(field, 'must be an array');
  }
  return value.map((entry, i) => {
    if (typeof entry !== 'string' && !isObject(entry)) {
      throw configError(`${field}[${i}]`, 'must be a string or an object');
    }
    return map(entry, `${field}[${i}]`);
  });
}

// The theme colour as #rrggbb (#rgb written out); null when not configured
// or in a form without an equivalent (a colour name, #rrggbbaa).
function hexColor(value) {
  if (typeof value !== 'string') {
    return null;
  }
  if (HEX_COLOR.test(value)) {
    return value;
  }
  const short = SHORT_HEX_COLOR.exec(value);
  return short ? `#${short.slice(1).map(digit => digit + digit).join('')}` : null;
}

function location(referencePoint) {
  if (referencePoint === null) {
    return null;
  }
  if (!isObject(referencePoint) || typeof referencePoint.lat !== 'number' || typeof referencePoint.lon !== 'number') {
    throw configError('aerodrome.referencePoint', 'must be null or {lat, lon}');
  }
  return { lat: referencePoint.lat, lon: referencePoint.lon };
}

// Longer is no link an admin entered.
const MAX_URL_LENGTH = 2000;

/**
 * Pure. The privacy policy's address as stored (trimmed) when it is an
 * http(s) URL without credentials, the rule the app's own footer link
 * follows (src/components/MarketingLink); else null, also when none is set.
 */
function privacyPolicyUrlOf(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length > MAX_URL_LENGTH || !/^https?:\/\//i.test(trimmed)) {
    return null;
  }
  let url;
  try {
    url = new URL(trimmed);
  } catch (e) {
    return null;
  }
  return url.username === '' && url.password === '' ? trimmed : null;
}

const route = (entry, field) => ({ name: string(entry.name, `${field}.name`), label: string(entry.label, `${field}.label`) });

/**
 * Pure. Whether this instance keeps the pilot's profile the same as the
 * pilot app's: its web app's sign-in takes the profile over from the pilot
 * app (centralSignIn.profileUrl) and hands its editing to the pilot app
 * (src/util/centralSignIn.ts centralProfileEditUrl), which then sends its
 * changes here. GET /app/config answers it as centralLogin.profileSync,
 * and only then is PUT /app/profile there
 * (functions/pilotApp/http/pilotAppRoutes.js): elsewhere the web app edits
 * the profile itself, and the pilot app's profile would overwrite those
 * edits.
 */
const profileSyncOf = config =>
  isObject(config) && isObject(config.centralSignIn)
  && typeof config.centralSignIn.profileUrl === 'string' && config.centralSignIn.profileUrl !== '';

/**
 * Pure. What a PPR request asks for besides the flight, where the pilot app
 * can send them (`runwayChoices` of functions/ppr/deployConfig.js
 * pprRunwayChoice): {runwayChoices: [{surface, runways}]}, one per type
 * where the aerodrome has runways of more than one type, else []; the
 * request names the surface as runwayType. null: no PPR in the pilot app.
 */
const pprOf = ppr => (isObject(ppr)
  ? {
    runwayChoices: list(ppr.runwayChoices, 'ppr.runwayChoices', ({ type, runways }, field) => ({
      surface: string(type, `${field}.type`),
      runways: list(runways, `${field}.runways`, string),
    })),
  }
  : null);

/**
 * Pure. The answer of GET /app/config for the generated project config and
 * the aerodrome's settings ({privacyPolicyUrl, aerodromeStatus}: the
 * stored values, any) and its PPR (`ppr`: see pprOf, null without). Throws a TypeError when the config lacks a field
 * (e.g. one generated before these fields existed).
 */
function appConfigOf(config, { privacyPolicyUrl = null, aerodromeStatus = null, ppr = null } = {}) {
  if (!isObject(config) || !isObject(config.aerodrome)) {
    throw configError('aerodrome', 'must be an object');
  }
  const { aerodrome } = config;
  const centralLogin = isObject(config.centralLogin)
    ? {
      audience: string(config.centralLogin.audience, 'centralLogin.audience'),
      // The web app's sign-in takes the pilot's profile over from the pilot
      // app (centralSignIn.profileUrl), which then sends its changes here
      // (PUT /app/profile).
      profileSync: profileSyncOf(config),
      // The web app signs a pilot in with a sign-in token of the pilot app
      // (POST /auth/central/token, functions/centralSignIn): the pilot app
      // puts one into its link to the web app.
      signIn: isObject(config.centralSignIn),
      // The web app takes the pilot's profile over with a profile token of
      // the pilot app in the same link (POST /auth/central/profile).
      profileToken: profileSyncOf(config),
    }
    : null;
  return {
    version: VERSION,
    icao: string(aerodrome.ICAO, 'aerodrome.ICAO'),
    name: string(aerodrome.name, 'aerodrome.name'),
    timeZone: string(aerodrome.timeZone, 'aerodrome.timeZone'),
    location: location(aerodrome.referencePoint),
    themeColor: hexColor(config.themeColor),
    appUrl: string(config.appUrl, 'appUrl'),
    runways: list(aerodrome.runways, 'aerodrome.runways', (runway, field) => ({
      name: string(runway.name, `${field}.name`),
      surface: string(runway.type, `${field}.type`),
    })),
    noRunwayIfHelicopter: aerodrome.noRunwayIfHelicopter === true,
    departureRoutes: list(aerodrome.departureRoutes, 'aerodrome.departureRoutes', route),
    arrivalRoutes: list(aerodrome.arrivalRoutes, 'aerodrome.arrivalRoutes', route),
    flightTypes: list(config.enabledFlightTypes, 'enabledFlightTypes', string),
    aircraftCategories: list(config.aircraftCategories, 'aircraftCategories', string),
    // A name, or {name, authCondition} where the method has a condition. An
    // online payment limited to some payment methods is left out: what a
    // pilot may choose for an arrival is up to its payment API.
    paymentMethods: list(config.paymentMethods, 'paymentMethods', (method, field) => {
      const name = string(method.name, `${field}.name`);
      if (method.paymentMethodTypes !== undefined) {
        return null;
      }
      return method.authCondition === undefined
        ? name
        : { name, authCondition: string(method.authCondition, `${field}.authCondition`) };
    }).filter(method => method !== null),
    departureCommitRequirements: list(config.departureCommitRequirements, 'departureCommitRequirements',
      (requirement, field) => (requirement.en === undefined
        ? { de: string(requirement.de, `${field}.de`) }
        : { de: string(requirement.de, `${field}.de`), en: string(requirement.en, `${field}.en`) })),
    centralLogin,
    privacyPolicyUrl: privacyPolicyUrlOf(privacyPolicyUrl),
    // Whether pilots see the aerodrome status (GET /v1/aerodrome/status):
    // only where the admins switched it on, as for the banner on the start
    // page here. Off, the pilot app shows none, not even an old one.
    aerodromeStatus: aerodromeStatus === true,
    ppr: pprOf(ppr),
  };
}

module.exports = { appConfigOf, privacyPolicyUrlOf, profileSyncOf, VERSION };
