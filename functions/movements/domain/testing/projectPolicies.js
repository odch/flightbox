'use strict';

// Test helper (specs and test/rules only, never required by deployed code):
// the movement policy and the database-rules config of real projects, both
// built from projects/<name>.json the way the deploy builds them. Since PR
// I3c the rules lock every client out and differ only in the indexes of
// the movement detections, so a variant is one movement policy.

const projects = require('../../../../projects');
const { buildServerConfig } = require('../../../../tasks/generateServerConfig');
const { buildMovementPolicy } = require('../policy');
const { DEPLOYED_PROJECTS } = require('./deployedProjects');

// lsze and lszt: personal access (loginForm 'email'); lspv: shared access.
// The lockOnDateTime variant is lsze with the ISO lock switched on, as lspl
// has it in production.
const NAMED_VARIANTS = Object.freeze({
  lsze: { project: 'lsze', env: 'test', overrides: {} },
  lszt: { project: 'lszt', env: 'test', overrides: {} },
  lspv: { project: 'lspv', env: 'test', overrides: {} },
  'lsze-lockOnDateTime': { project: 'lsze', env: 'test', overrides: { lockOnDateTime: true } },
});

// The variants most specs and the list runs of test/rules take.
const VARIANT_NAMES = Object.freeze(Object.keys(NAMED_VARIANTS));

function buildVariant(name, { project, env, overrides }) {
  // gulpfile.js builds the rules from projects.load(); the functions config
  // is the env-merged view of the same file.
  const rulesConfig = { ...projects.load(project), ...overrides };
  const serverConfig = buildServerConfig(project, rulesConfig, env);
  const result = {
    name,
    project,
    env,
    rulesConfig,
    serverConfig,
    policy: buildMovementPolicy(serverConfig),
  };
  // The view policy of the movement list, built when first read.
  Object.defineProperty(result, 'listViewPolicy', {
    enumerable: true,
    get() {
      const { buildListViewPolicy } = require('../listViewPolicy');
      return buildListViewPolicy(serverConfig);
    },
  });
  return result;
}

// JSON with the keys of every object sorted: equal values give equal text.
function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort()
      .map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

// The whole movement policy of a variant: two variants with the same
// signature decide every movement read and write alike (the domain is the
// only gate; the rules decide nothing).
function variantSignature({ policy }) {
  return stableStringify({ policy });
}

const deployedName = (project, env) => (env === 'test' ? project : `${project}-${env}`);

// Every distinct policy the deploy builds (deployedProjects.js), named after
// the first project/env that has it; one equal to a named variant maps to
// that one. The named variants come first, so the
// lsze-lockOnDateTime variant stays even where a project has the same.
function buildDeployedVariants() {
  const definitions = { ...NAMED_VARIANTS };
  const bySignature = new Map();
  Object.entries(NAMED_VARIANTS).forEach(([name, definition]) => {
    const signature = variantSignature(buildVariant(name, definition));
    if (!bySignature.has(signature)) {
      bySignature.set(signature, name);
    }
  });
  const ofDeployed = {};
  DEPLOYED_PROJECTS.forEach(([project, env]) => {
    const definition = { project, env, overrides: {} };
    const signature = variantSignature(buildVariant(deployedName(project, env), definition));
    if (!bySignature.has(signature)) {
      const name = deployedName(project, env);
      definitions[name] = definition;
      bySignature.set(signature, name);
    }
    ofDeployed[`${project}/${env}`] = bySignature.get(signature);
  });
  return { definitions, ofDeployed };
}

let deployed = null;
const deployedVariants = () => {
  deployed = deployed || buildDeployedVariants();
  return deployed;
};

/**
 * The variants the case runs of test/rules take: one per distinct movement
 * policy of the deployed projects, plus the named ones.
 */
function deployedVariantNames() {
  return Object.freeze(Object.keys(deployedVariants().definitions));
}

/** The variant that decides like the deployed project/env. */
function variantOfDeployed(project, env) {
  const name = deployedVariants().ofDeployed[`${project}/${env}`];
  if (!name) {
    throw new Error(`Not a deployed project: ${project} (${env})`);
  }
  return name;
}

function loadVariant(name) {
  const definition = Object.prototype.hasOwnProperty.call(NAMED_VARIANTS, name)
    ? NAMED_VARIANTS[name]
    : deployedVariants().definitions[name];
  if (!definition) {
    throw new Error(`Unknown policy variant: ${name}`);
  }
  return buildVariant(name, definition);
}

module.exports = {
  VARIANTS: NAMED_VARIANTS,
  VARIANT_NAMES,
  deployedVariantNames,
  variantOfDeployed,
  variantSignature,
  stableStringify,
  loadVariant,
};
