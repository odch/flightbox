'use strict';

const fs = require('fs');
const path = require('path');
const {
  VARIANT_NAMES,
  deployedVariantNames,
  variantOfDeployed,
  variantSignature,
  stableStringify,
  loadVariant,
} = require('./testing/projectPolicies');
const { DEPLOYED_PROJECTS } = require('./testing/deployedProjects');
const { buildServerConfigFor } = require('../../../tasks/generateServerConfig');
const { buildMovementPolicy } = require('./policy');
const projects = require('../../../projects');

// The write parity runs and the API read parity (test/rules) take one
// variant per distinct pair of built movement rules and movement policy
// among the deployed projects. Guard that no deployed project/env is left
// out and that each maps to a variant deciding exactly like it.
const RULES_SCRIPTS = [
  'movementDomainParity.rules.js',
  'movementRulesMutation.js',
  'movementFuzzParity.rules.js',
  'movementApiReadParity.rules.js',
  'movementApiWriteParity.rules.js',
].map(name => path.join(__dirname, '../../../test/rules', name));

const ownSignature = (project, env) => {
  const rulesConfig = projects.load(project);
  return variantSignature({
    project,
    env,
    rulesConfig,
    policy: buildMovementPolicy(buildServerConfigFor(project, env)),
  });
};

describe('movement domain', () => {
  describe('deployed variants', () => {
    const names = deployedVariantNames();

    it.each(DEPLOYED_PROJECTS)('runs a variant deciding like %s (%s)', (project, env) => {
      const name = variantOfDeployed(project, env);
      expect(names).toContain(name);
      expect(variantSignature(loadVariant(name))).toBe(ownSignature(project, env));
    });

    it('keeps the named variants, lsze-lockOnDateTime included', () => {
      expect(names.slice(0, VARIANT_NAMES.length)).toEqual(VARIANT_NAMES);
      expect(loadVariant('lsze-lockOnDateTime').policy.lockOnDateTime).toBe(true);
    });

    it('runs no two variants that decide alike', () => {
      const signatures = names.map(name => variantSignature(loadVariant(name)));
      expect(new Set(signatures).size).toBe(names.length);
    });

    it('runs only variants some deployed project has, besides the named ones', () => {
      const used = new Set(DEPLOYED_PROJECTS.map(([project, env]) => variantOfDeployed(project, env)));
      names.filter(name => !VARIANT_NAMES.includes(name))
        .forEach(name => expect([name, used.has(name)]).toEqual([name, true]));
    });

    it('builds the rules of a variant for its own env', () => {
      expect(loadVariant('lszm')).toMatchObject({ project: 'lszm', env: 'test' });
    });

    it('refuses an unknown project or variant', () => {
      expect(() => variantOfDeployed('lsxx', 'test')).toThrow('Not a deployed project');
      expect(() => loadVariant('lsxx')).toThrow('Unknown policy variant');
    });

    it.each(RULES_SCRIPTS)('%s runs every deployed variant', file => {
      expect(fs.readFileSync(file, 'utf8')).toContain('deployedVariantNames()');
    });
  });

  describe('stableStringify', () => {
    it('ignores the order of keys, not of list entries', () => {
      expect(stableStringify({ b: [2, 1], a: { d: null, c: 'x' } }))
        .toBe(stableStringify({ a: { c: 'x', d: null }, b: [2, 1] }));
      expect(stableStringify([1, 2])).not.toBe(stableStringify([2, 1]));
    });
  });
});
