/** @jest-environment node */
'use strict';

const fs = require('fs');
const path = require('path');
const { buildListViewPolicy } = require('./listViewPolicy');
const domain = require('./index');
const projects = require('../../../projects');
const { buildServerConfigFor } = require('../../../tasks/generateServerConfig');
const { loadVariant, VARIANT_NAMES } = require('./testing/projectPolicies');

const PROJECTS_DIR = path.resolve(__dirname, '../../../projects');

// Every tenant project file, enumerated so a new tenant is covered as well.
const PROJECT_NAMES = fs.readdirSync(PROJECTS_DIR)
  .filter(file => file.endsWith('.json') && file !== 'default.json')
  .map(file => file.replace(/\.json$/, ''))
  .sort();

// Written out from projects/*.json: what the list of each project must do.
const EXPECTED = {
  // The session run of Cypress: personal logins (loginForm "email"), no
  // masking, as the instances of session mode (lspl)
  'cypress-sessions': { maskContactInformation: false, memberManagement: false, sharedAccess: false },
  'cypress-testing': { maskContactInformation: true, memberManagement: false, sharedAccess: true },
  'cypress-testing-api': { maskContactInformation: true, memberManagement: false, sharedAccess: true },
  lspl: { maskContactInformation: false, memberManagement: false, sharedAccess: false },
  lspv: { maskContactInformation: true, memberManagement: true, sharedAccess: true },
  lsze: { maskContactInformation: false, memberManagement: false, sharedAccess: false },
  lszi: { maskContactInformation: false, memberManagement: false, sharedAccess: false },
  lszm: { maskContactInformation: false, memberManagement: false, sharedAccess: false },
  lszo: { maskContactInformation: false, memberManagement: false, sharedAccess: false },
  lszt: { maskContactInformation: false, memberManagement: false, sharedAccess: false },
};

const config = (overrides = {}) => ({
  maskContactInformation: false,
  memberManagement: false,
  loginForm: 'email',
  ...overrides,
});

describe('functions', () => {
  describe('movements/domain/listViewPolicy', () => {
    it('takes the flags over', () => {
      const policy = buildListViewPolicy(config({ maskContactInformation: true, memberManagement: true }));

      expect(policy).toEqual({ maskContactInformation: true, memberManagement: true, sharedAccess: false });
    });

    it('has shared access unless the login form is e-mail', () => {
      expect(buildListViewPolicy(config({ loginForm: 'usernamePassword' })).sharedAccess).toBe(true);
      expect(buildListViewPolicy(config({ loginForm: 'email' })).sharedAccess).toBe(false);
      expect(buildListViewPolicy(config({ loginForm: '' })).sharedAccess).toBe(true);
    });

    it.each([
      ['maskContactInformation', undefined],
      ['maskContactInformation', 'true'],
      ['maskContactInformation', 1],
      ['maskContactInformation', null],
      ['memberManagement', undefined],
      ['memberManagement', 'false'],
      ['memberManagement', 0],
    ])('throws a TypeError for %s %j', (field, value) => {
      const broken = config();
      if (value === undefined) {
        delete broken[field];
      } else {
        broken[field] = value;
      }

      expect(() => buildListViewPolicy(broken)).toThrow(TypeError);
    });

    it('throws a TypeError without a login form', () => {
      const broken = config();
      delete broken.loginForm;

      expect(() => buildListViewPolicy(broken)).toThrow(TypeError);
      expect(() => buildListViewPolicy(config({ loginForm: 5 }))).toThrow(TypeError);
      expect(() => buildListViewPolicy(config({ loginForm: null }))).toThrow(TypeError);
    });

    it('throws a TypeError without a config', () => {
      expect(() => buildListViewPolicy(null)).toThrow(TypeError);
      expect(() => buildListViewPolicy(undefined)).toThrow(TypeError);
      expect(() => buildListViewPolicy('config')).toThrow(TypeError);
    });

    describe('every deployed project', () => {
      it('is in the table', () => {
        expect(PROJECT_NAMES).toEqual(Object.keys(EXPECTED).sort());
      });

      const cases = PROJECT_NAMES.flatMap(project =>
        Object.keys(projects.load(project).environments).map(env => [project, env]));

      it.each(cases)('%s (%s) builds the policy of the table from its generated config', (project, env) => {
        expect(EXPECTED).toHaveProperty([project]);
        expect(buildListViewPolicy(buildServerConfigFor(project, env))).toEqual(EXPECTED[project]);
      });
    });

    describe('the policy variants of the specs', () => {
      it.each(VARIANT_NAMES)('%s carries its list view policy', name => {
        const variant = loadVariant(name);

        expect(variant.listViewPolicy).toEqual(buildListViewPolicy(variant.serverConfig));
      });

      it('masks on lspv and not on lsze', () => {
        expect(loadVariant('lspv').listViewPolicy)
          .toEqual({ maskContactInformation: true, memberManagement: true, sharedAccess: true });
        expect(loadVariant('lsze').listViewPolicy)
          .toEqual({ maskContactInformation: false, memberManagement: false, sharedAccess: false });
      });
    });

    it('is re-exported by the domain', () => {
      expect(domain.buildListViewPolicy).toBe(buildListViewPolicy);
    });
  });
});
