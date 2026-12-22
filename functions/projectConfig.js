'use strict';

const fs = require('fs');
const path = require('path');
const logger = require('firebase-functions/logger');

// Tenant config written at deploy time by tasks/generateServerConfig.js (see
// .github/workflows). Without it, or when it was generated for another
// Firebase project (e.g. a stale file on a manual deploy), the features that
// need it stay disabled. Never throws: every function loads this.
//
// It is used whenever it was generated for the running project, also
// without any feature flag: the movement API is on every project, and
// every instance tells the pilot app its configuration (GET /app/config).
// Each feature checks its own flag (`=== true`).

const CONFIG_FILE = path.join(__dirname, 'project-config.generated.json');
const DISABLED = Object.freeze({
  reportApiEnabled: false,
  movementDetectionEnabled: false,
  // Firebase Authentication stays on (api/http/authMode.js): only a
  // generated config with firebaseAuth: false switches it off.
  firebaseAuth: true,
});

function runtimeProjectId(env) {
  if (env.GCLOUD_PROJECT) {
    return env.GCLOUD_PROJECT;
  }
  try {
    return JSON.parse(env.FIREBASE_CONFIG).projectId;
  } catch (e) {
    return undefined;
  }
}

function loadProjectConfig({ file = CONFIG_FILE, env = process.env } = {}) {
  let config;
  try {
    config = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    // Expected locally, in the emulator and in specs; in a deployed function
    // it means the deploy did not generate the file.
    if (e.code !== 'ENOENT' || (env.K_SERVICE && env.FUNCTIONS_EMULATOR !== 'true')) {
      logger.error(`Project config not loaded, tenant features disabled: ${e.message}`);
    }
    return DISABLED;
  }

  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    logger.error('Project config is not an object, tenant features disabled');
    return DISABLED;
  }
  const projectId = runtimeProjectId(env);
  if (config.firebaseProjectId !== projectId) {
    logger.error(`Project config is not for project ${projectId}, tenant features disabled`);
    return DISABLED;
  }
  return config;
}

// The features of the generated file, read WITHOUT the project check, for
// functions/index.js at module load (deploy discovery may run without
// GCLOUD_PROJECT). It decides which functions are exported; every
// handler still checks loadProjectConfig() at runtime, except that the
// auth mode follows a false here too (api/http/authMode.js
// configuredAuthMode). Never throws.
function readDeployedFeatures({ file = CONFIG_FILE } = {}) {
  try {
    const config = JSON.parse(fs.readFileSync(file, 'utf8'));
    const isObject = config !== null && typeof config === 'object';
    const enabled = isObject && config.movementDetectionEnabled === true;
    // Only the boolean false switches Firebase Authentication off
    // (api/http/authMode.js); the key is absent otherwise.
    return isObject && config.firebaseAuth === false
      ? { movementDetectionEnabled: enabled, firebaseAuth: false }
      : { movementDetectionEnabled: enabled };
  } catch (e) {
    return { movementDetectionEnabled: false };
  }
}

module.exports = { loadProjectConfig, runtimeProjectId, readDeployedFeatures };
