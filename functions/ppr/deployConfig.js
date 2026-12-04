'use strict'

const { runtimeProjectId } = require('../projectConfig')
const { sanitizeThemeColor } = require('../email/themeColor')
const { httpsOrigin } = require('./httpsOrigin')

const loadGeneratedConfig = () => require('../ppr-config.generated.js')

// The deploy workflows write functions/ppr-config.generated.js with
// tasks/generatePprConfig.js: { enabled, guestRequests, firebaseProjectId }
// plus the aerodromeName, themeColor and appUrl the project sets, and the
// runwayChoices (with noRunwayIfHelicopter) of its runways. It is read
// at module load (enabled.js: during deploy source analysis, where
// firebase-tools sets GCLOUD_PROJECT, and at runtime) and for each PPR
// email. It only counts for the Firebase project it was written for, so a
// file left over from local work cannot enable PPR or change the emails in
// another project. Without the file (unit tests) there is no config: null,
// as for another project. Other errors (e.g. a broken file) are thrown.
function loadPprConfig(loadConfig = loadGeneratedConfig, env = process.env) {
  let config
  try {
    config = loadConfig()
  } catch (e) {
    if (e.code !== 'MODULE_NOT_FOUND') throw e
    return null
  }
  const isForThisProject = !!config &&
    typeof config === 'object' &&
    !!config.firebaseProjectId &&
    config.firebaseProjectId === runtimeProjectId(env)
  return isForThisProject ? config : null
}

// The header of the PPR emails, like the sign-in email's: the aerodrome's
// name ('' when not known) and theme colour (a safe default when not known
// or invalid).
function pprBranding(loadConfig, env) {
  const config = loadPprConfig(loadConfig, env)
  const name = config && typeof config.aerodromeName === 'string' ? config.aerodromeName.trim() : ''
  return {
    aerodromeName: name,
    themeColor: sanitizeThemeColor(config ? config.themeColor : undefined)
  }
}

let invalidAppUrlLogged = false

// The app's address, the base of the links in the PPR emails: checked again
// like the deploy does (an https origin only) and returned as the origin, or
// null without a usable value. An invalid value is logged once (without the
// value, which could hold credentials); a missing one is not.
function pprAppOrigin(loadConfig, env) {
  const config = loadPprConfig(loadConfig, env)
  if (!config || config.appUrl === undefined || config.appUrl === null) {
    return null
  }
  const origin = httpsOrigin(config.appUrl)
  if (origin === null && !invalidAppUrlLogged) {
    invalidAppUrlLogged = true
    console.error('The PPR app URL is not an https origin; the PPR emails are sent without links to the app')
  }
  return origin
}

const isNonEmptyString = value => typeof value === 'string' && value !== ''

// A choice as tasks/generatePprConfig.js writes it: a runway type and the
// names of its runways
function isRunwayChoice(choice) {
  return !!choice && typeof choice === 'object' && isNonEmptyString(choice.type) &&
    Array.isArray(choice.runways) && choice.runways.length > 0 && choice.runways.every(isNonEmptyString)
}

// The runways a request lets the pilot choose from where the aerodrome has
// runways of more than one type (choices: one per type with the names of
// its runways, as the request form offers them), and whether helicopters
// choose none (noRunwayIfHelicopter). None without a config, or with
// choices in another form: then requests take no runway.
function pprRunwayChoice(loadConfig, env) {
  const config = loadPprConfig(loadConfig, env)
  const choices = config && Array.isArray(config.runwayChoices) ? config.runwayChoices : []
  const valid = choices.length > 1 && choices.every(isRunwayChoice)
  return {
    choices: valid ? choices.map(({ type, runways }) => ({ type, runways: [...runways] })) : [],
    noRunwayIfHelicopter: valid && config.noRunwayIfHelicopter === true
  }
}

// The origins the app's pages are served from: its Firebase Hosting domains
// and appUrl, e.g. a domain of the aerodrome's own. None without a config.
function pprAppOrigins(loadConfig, env) {
  const config = loadPprConfig(loadConfig, env)
  if (!config) {
    return []
  }
  const projectId = config.firebaseProjectId
  const origins = [`https://${projectId}.web.app`, `https://${projectId}.firebaseapp.com`]
  const appOrigin = pprAppOrigin(loadConfig, env)
  return appOrigin && !origins.includes(appOrigin) ? [...origins, appOrigin] : origins
}

module.exports = {
  loadPprConfig,
  pprBranding,
  pprAppOrigin,
  pprAppOrigins,
  pprRunwayChoice
}
