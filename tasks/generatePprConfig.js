'use strict';

const fs = require('fs');
const projects = require('../projects');
// The checks the functions apply at runtime, so a value accepted here is used
// as it is in the PPR emails.
const { SAFE_COLOR_REGEX } = require('../functions/email/themeColor');
const { httpsOrigin } = require('../functions/ppr/httpsOrigin');
// What the app's request form offers, so the functions accept the same
const getRunwayChoices = require('../src/util/runwayChoices');

// Builds functions/ppr-config.generated.js, which the Cloud Functions read at
// deploy and at run time (functions/ppr/deployConfig.js): whether PPR and
// requests without login are on, the Firebase project the file is for, the
// aerodrome's name, theme colour and app URL for the PPR emails, and the
// runways a request lets the pilot choose from. The values are resolved
// exactly like the client's `__CONF__` in webpack.config.js, so the PPR
// routes and cleanup job are deployed where the PPR pages are built.

const ENVS = ['test', 'production'];

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

const isPlainObject = value =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

// The optional values are not set when absent or null (an environment can
// set null to drop a top-level value).
const isSet = value => value !== undefined && value !== null;

function configError(project, env, field, problem) {
  return new Error(
    `Invalid PPR config for project "${project}" (env "${env}"): ${field} ${problem}`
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
  return { ...rest, ...environments[env] };
}

function readAerodromeName(project, env, { aerodrome }) {
  if (!isSet(aerodrome)) {
    return undefined;
  }
  if (!isPlainObject(aerodrome)) {
    throw configError(project, env, 'aerodrome', 'must be an object');
  }
  const { name } = aerodrome;
  if (!isSet(name)) {
    return undefined;
  }
  if (typeof name !== 'string' || name.trim() === '') {
    throw configError(project, env, 'aerodrome.name', `must be a non-empty string: ${JSON.stringify(name)}`);
  }
  return name;
}

function readThemeColor(project, env, { themeColor }) {
  if (!isSet(themeColor)) {
    return undefined;
  }
  if (typeof themeColor !== 'string' || !SAFE_COLOR_REGEX.test(themeColor)) {
    throw configError(project, env, 'themeColor',
      `must be a hex colour or a colour name (${SAFE_COLOR_REGEX}): ${JSON.stringify(themeColor)}`);
  }
  return themeColor;
}

// Requests without login (`pprGuestRequests`) are part of PPR, so they are off
// wherever PPR is off. Absent or null is off, like the client's `=== true`;
// any other value than a boolean fails, so a typo cannot leave the flag off
// unnoticed.
function readGuestRequests(project, env, { pprGuestRequests }, pprEnabled) {
  if (!isSet(pprGuestRequests)) {
    return false;
  }
  if (typeof pprGuestRequests !== 'boolean') {
    throw configError(project, env, 'pprGuestRequests', `must be a boolean: ${JSON.stringify(pprGuestRequests)}`);
  }
  return pprEnabled && pprGuestRequests;
}

const isNonEmptyString = value => typeof value === 'string' && value !== '';

// The client reads runways as `objectToArray(packinize(runways))`: by their
// indexes sorted as strings ("10" before "2"), as
// tasks/generateServerConfig.js does too.
const clientOrder = array => Object.keys(array).sort().map(key => array[key]);

// Where the aerodrome has runways of more than one type, the request lets
// the pilot choose the runway (src/util/runwayChoices.js): `runwayChoices`,
// and `noRunwayIfHelicopter` when helicopters choose none, as when recording
// a movement. Elsewhere neither is set. Runways the functions could not
// tell apart fail, as their types and names go to the validation and the
// emails.
function readRunwayChoices(project, env, { aerodrome }) {
  if (!isPlainObject(aerodrome) || !isSet(aerodrome.runways)) {
    return {};
  }
  const { runways, noRunwayIfHelicopter } = aerodrome;
  if (!Array.isArray(runways)) {
    throw configError(project, env, 'aerodrome.runways', `must be an array: ${JSON.stringify(runways)}`);
  }
  runways.forEach(runway => {
    if (!isPlainObject(runway) || !isNonEmptyString(runway.name) || !isNonEmptyString(runway.type)) {
      throw configError(project, env, 'aerodrome.runways',
        `must hold runways with a name and a type: ${JSON.stringify(runway)}`);
    }
  });
  const runwayChoices = getRunwayChoices(clientOrder(runways));
  if (runwayChoices.length === 0) {
    return {};
  }
  if (isSet(noRunwayIfHelicopter) && typeof noRunwayIfHelicopter !== 'boolean') {
    throw configError(project, env, 'aerodrome.noRunwayIfHelicopter',
      `must be a boolean: ${JSON.stringify(noRunwayIfHelicopter)}`);
  }
  return noRunwayIfHelicopter === true ? { runwayChoices, noRunwayIfHelicopter } : { runwayChoices };
}

// The app's address, the base of links in the PPR emails
function readAppUrl(project, env, { appUrl }) {
  if (!isSet(appUrl)) {
    return undefined;
  }
  const origin = httpsOrigin(appUrl);
  if (origin === null) {
    throw configError(project, env, 'appUrl', 'must be an https origin like "https://example.web.app"'
      + ` (no credentials, path, query or fragment): ${JSON.stringify(appUrl)}`);
  }
  return origin;
}

/**
 * Pure. `conf` is what `projects.load(project)` returns, `env` is 'test' or
 * 'production', `firebaseProjectId` the Firebase project of the deploy (the
 * functions only honour the file there). Throws for a value the functions
 * could not use; the message names the project, env and field. Values the
 * project does not set are undefined.
 */
function buildPprConfig(project, conf, env, firebaseProjectId) {
  if (!isPlainObject(conf)) {
    throw configError(project, env, 'conf', 'must be an object');
  }
  const merged = mergeEnvironment(project, conf, env);
  if (typeof firebaseProjectId !== 'string' || firebaseProjectId === '') {
    throw configError(project, env, 'Firebase project', `must be a non-empty string: ${JSON.stringify(firebaseProjectId)}`);
  }

  const enabled = merged.ppr === true;
  const guestRequests = readGuestRequests(project, env, merged, enabled);
  const appUrl = readAppUrl(project, env, merged);
  // A pilot without login follows the request by the receipt's link only
  if (guestRequests && appUrl === undefined) {
    throw configError(project, env, 'pprGuestRequests',
      'needs appUrl: the receipt links to the status of the request');
  }

  return {
    enabled,
    guestRequests,
    firebaseProjectId,
    aerodromeName: readAerodromeName(project, env, merged),
    themeColor: readThemeColor(project, env, merged),
    appUrl,
    ...readRunwayChoices(project, env, merged)
  };
}

function buildPprConfigFor(project, env, firebaseProjectId) {
  return buildPprConfig(project, projects.load(project), env, firebaseProjectId);
}

/**
 * Pure. What the deploy log should point out about a valid config: values
 * that are optional, but whose absence changes the emails unnoticed.
 */
function pprConfigWarnings(project, env, config) {
  if (config.enabled && config.appUrl === undefined) {
    return [`PPR is on for project "${project}" (env "${env}"), but appUrl is not set:`
      + ' the aerodrome\'s emails have no link to the requests, the pilots\' none to their status'];
  }
  return [];
}

// JSON.stringify leaves out the undefined values, so the file of a project
// without them has only { enabled, guestRequests, firebaseProjectId }.
function formatPprConfig(config) {
  return `module.exports = ${JSON.stringify(config)};\n`;
}

const USAGE = 'Usage: node tasks/generatePprConfig.js <project> <test|production> <output file>'
  + ' <Firebase project>';

// Writes the PPR config of a project/env for the functions deploy (see
// .github/workflows). Returns the exit code; an invalid config fails the
// deploy instead of shipping emails with a broken header or links.
function main(args) {
  if (args.length !== 4) {
    console.error(USAGE);
    return 1;
  }
  const [project, env, outFile, firebaseProjectId] = args;
  try {
    const config = buildPprConfigFor(project, env, firebaseProjectId);
    fs.writeFileSync(outFile, formatPprConfig(config));
    pprConfigWarnings(project, env, config).forEach(warning => console.warn(warning));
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
  buildPprConfig,
  buildPprConfigFor,
  formatPprConfig,
  pprConfigWarnings,
  main
};
