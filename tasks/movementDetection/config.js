'use strict';

const fs = require('fs');
const path = require('path');
const projects = require('../../projects');
const { buildServerConfigFor, mergeEnvironment } = require('../generateServerConfig');

const ENVS = ['test', 'production'];
const PROJECTS_DIR = path.resolve(__dirname, '../../projects');

// Reads the job's view of a project/env through the validated server config
// (spec §1.6). Throws on an invalid config or a Firebase project mismatch.
function loadJobConfig({ project, env, expectFirebaseProject, build = buildServerConfigFor }) {
  const cfg = build(project, env);
  if (expectFirebaseProject !== undefined && cfg.firebaseProjectId !== expectFirebaseProject) {
    throw new Error(`Config of project "${project}" (env "${env}") is for Firebase project `
      + `"${cfg.firebaseProjectId}", not "${expectFirebaseProject}"`);
  }
  return {
    enabled: cfg.movementDetectionEnabled === true,
    icao: cfg.aerodrome.ICAO,
    firebaseProjectId: cfg.firebaseProjectId,
    detection: cfg.movementDetection,
  };
}

const projectNames = () => fs.readdirSync(PROJECTS_DIR)
  .filter(name => name.endsWith('.json') && name !== 'default.json')
  .map(name => name.slice(0, -'.json'.length))
  .sort();

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * All project/env pairs with movement detection and `source` enabled, in
 * project then env order: [{key: '<project>_<env>', project, env, cfg}]
 * with cfg as loadJobConfig returns it. A project/env without the flag is
 * not validated here, so an unrelated broken config cannot stop the job;
 * an enabled one that does not validate throws.
 */
function listJobTargets(source, { names = projectNames, load = projects.load, build = buildServerConfigFor } = {}) {
  const targets = [];
  names().forEach(project => {
    const conf = load(project);
    ENVS.forEach(env => {
      if (!isPlainObject(conf.environments) || !isPlainObject(conf.environments[env])) {
        return;
      }
      if (mergeEnvironment(project, conf, env).movementDetectionEnabled !== true) {
        return;
      }
      const cfg = loadJobConfig({ project, env, build });
      const sourceCfg = cfg.detection && cfg.detection[source];
      if (cfg.enabled && sourceCfg && sourceCfg.enabled === true) {
        targets.push({ key: `${project}_${env}`, project, env, cfg });
      }
    });
  });
  return targets;
}

module.exports = { loadJobConfig, listJobTargets };
