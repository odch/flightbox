'use strict';

// How the API authenticates, by the project config's firebaseAuth
// (tasks/generateServerConfig.js buildFirebaseAuth writes it as a
// boolean; see projects/Configuration.md):
//  - 'firebase' (the default): Firebase ID tokens, as always;
//  - 'session': the instance's own sessions (functions/sessions) where
//    Firebase Authentication is off. It runs globally, not in Europe, so
//    such an instance must never call it (Identity Toolkit is disabled
//    there).
// Only `false` switches it off: a missing, unreadable or mocked config, or
// any other value, keeps Firebase.
//
// A module of its own, apart from projectConfig.js, because many specs
// mock that one with loadProjectConfig alone.

const AUTH_MODES = Object.freeze({ FIREBASE: 'firebase', SESSION: 'session' });

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The mode of a project config (loadProjectConfig()). */
function authModeOf(config) {
  return isPlainObject(config) && config.firebaseAuth === false ? AUTH_MODES.SESSION : AUTH_MODES.FIREBASE;
}

/**
 * `authMode` when it is one of AUTH_MODES; throws otherwise, naming
 * `owner`. The middlewares and ports that differ by mode take it from the
 * composition (functions/api/index.js decides it once from the project
 * config) and never guess it: a missing mode fails loudly.
 */
function requireAuthMode(authMode, owner) {
  if (!Object.values(AUTH_MODES).includes(authMode)) {
    throw new Error(`${owner} needs authMode ('firebase' or 'session')`);
  }
  return authMode;
}

/**
 * The mode of the deployed instance, for the composition roots that
 * decide it once (api/index.js, auth/index.js, the rotation triggers,
 * auth/createTestEmailToken.js) and the module-level middlewares of
 * fbAuth.js. 'session' when either the generated file says firebaseAuth:
 * false (readDeployedFeatures, without the project check, which also
 * decides the exports of functions/index.js) or the project's config
 * does (loadProjectConfig): so the handlers never run in Firebase mode
 * where index.js exported the functions of session mode (a file
 * generated for another project), and an instance deployed without
 * Firebase Authentication never calls it (fail closed). `config`: the
 * project config where the caller loaded it already. Loaded on call, so
 * a spec's mock of the config counts.
 */
function configuredAuthMode({ config } = {}) {
  const { loadProjectConfig, readDeployedFeatures } = require('../../projectConfig');
  const deployed = typeof readDeployedFeatures === 'function' ? readDeployedFeatures() : undefined;
  if (isPlainObject(deployed) && deployed.firebaseAuth === false) {
    return AUTH_MODES.SESSION;
  }
  if (config !== undefined) {
    return authModeOf(config);
  }
  return authModeOf(typeof loadProjectConfig === 'function' ? loadProjectConfig() : undefined);
}

module.exports = { AUTH_MODES, authModeOf, requireAuthMode, configuredAuthMode };
