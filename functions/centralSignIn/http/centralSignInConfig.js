'use strict';

const { validateCentralLogin } = require('../../api/http/centralLoginConfig');

// What of the central sign-in the generated project config enables
// (tasks/generateServerConfig.js). The deploy checked the config; a broken
// file disables routes instead of breaking the api function. Without
// dependencies, as other modules of the api function ask too, also where
// there is no central sign-in (functions/account).

const isObject = value => value !== null && typeof value === 'object';

/**
 * Returns `config` (the generated config's centralSignIn, see
 * tasks/generateServerConfig.js buildCentralSignIn) when it has the four
 * fields (and profileUrl, if any, is a string), else null.
 */
function centralSignInConfigOf(config) {
  const fields = ['issuer', 'jwksUri', 'clientId', 'redirectUri'];
  if (!isObject(config)
    || !fields.every(field => typeof config[field] === 'string' && config[field] !== '')
    || (config.profileUrl !== undefined && (typeof config.profileUrl !== 'string' || config.profileUrl === ''))) {
    return null;
  }
  return config;
}

function isCentralLogin(config) {
  try {
    validateCentralLogin(config);
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * Whether the pilot app's profile is taken over here for a pilot signed in
 * already (POST /auth/central/profile): centralSignIn has a profileUrl, and
 * centralLogin is valid.
 */
function takesAppProfile(projectConfig) {
  const config = isObject(projectConfig) ? centralSignInConfigOf(projectConfig.centralSignIn) : null;
  return config !== null && config.profileUrl !== undefined && isCentralLogin(projectConfig.centralLogin);
}

module.exports = { centralSignInConfigOf, takesAppProfile };
