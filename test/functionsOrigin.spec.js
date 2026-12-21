/** @jest-environment node */
// FA6: where the app finds the Cloud Functions. The project config may set
// `functionsOrigin` (projects/Configuration.md); buildFunctionsOrigin of
// tasks/generateServerConfig.js decides it, webpack.config.js hands it to
// the app as __FUNCTIONS_ORIGIN__ (src/util/functionsUrl.ts) and
// buildServerConfig checks it, so that a deploy of such a config fails too.
//
// - Absent: exactly today's https://europe-west1-<firebaseProjectId>.cloudfunctions.net,
//   for every existing project and environment, byte for byte.
// - Set: only for a demo-* project (emulator only: such a project has no
//   resources in Google Cloud) and only the functions emulator on this
//   machine, http://127.0.0.1:<port>/<firebaseProjectId>/europe-west1 or
//   the same on localhost. Anything else fails the build loudly, naming
//   project, environment and field: a production config can never point
//   the app elsewhere.
// - No file of the app or of the Cypress support builds a functions URL
//   of its own.
const fs = require('fs');
const path = require('path');
const projects = require('../projects');
const defaultConf = require('../projects/default.json');
const {
  buildFunctionsOrigin,
  buildServerConfig,
} = require('../tasks/generateServerConfig');

const ROOT = path.join(__dirname, '..');
const PROJECTS_DIR = path.join(ROOT, 'projects');

// Every project file but the defaults, also ones added later
const PROJECT_NAMES = fs.readdirSync(PROJECTS_DIR)
  .filter(file => file.endsWith('.json') && file !== 'default.json')
  .map(file => file.replace(/\.json$/, ''))
  .sort();

// The projects that may set functionsOrigin: the emulator run of Cypress
const EMULATOR_PROJECTS = ['cypress-sessions'];

const CASES = PROJECT_NAMES.flatMap(project =>
  Object.keys(projects.load(project).environments).map(env => [project, env]));

const mergedOf = (project, env) => {
  const { environments, ...conf } = projects.load(project);
  return { ...conf, ...environments[env] };
};

const defaultOrigin = projectId => `https://europe-west1-${projectId}.cloudfunctions.net`;

const DEMO = 'demo-cypress-sessions';
const EMULATOR = `http://127.0.0.1:5001/${DEMO}/europe-west1`;
const demoConf = functionsOrigin => ({
  firebaseProjectId: DEMO,
  ...(functionsOrigin === undefined ? {} : { functionsOrigin }),
});

// The DefinePlugin definitions of webpack.config.js for `project` (test
// environment), the project's file replaced by `conf` where given
function definitionsOf(project, conf) {
  const saved = { project: process.env.npm_config_project, env: process.env.ENV };
  process.env.npm_config_project = project;
  delete process.env.ENV;
  try {
    let config;
    jest.isolateModules(() => {
      if (conf) {
        jest.doMock('../projects', () => {
          const actual = jest.requireActual('../projects');
          return { ...actual, load: () => ({ ...defaultConf, ...conf }) };
        });
      }
      config = require('../webpack.config.js');
    });
    return config.plugins.find(plugin => plugin.definitions && plugin.definitions.__CONF__).definitions;
  } finally {
    jest.dontMock('../projects');
    if (saved.project === undefined) {
      delete process.env.npm_config_project;
    } else {
      process.env.npm_config_project = saved.project;
    }
    if (saved.env !== undefined) {
      process.env.ENV = saved.env;
    }
  }
}

// A project of Firebase mode with test settings only, for webpack
const syntheticProject = (environment) => ({
  ...projects.load('cypress-testing'),
  environments: { test: { ...projects.load('cypress-testing').environments.test, ...environment } },
});

describe('the origin of the Cloud Functions (FA6)', () => {
  describe('buildFunctionsOrigin', () => {
    it.each(CASES.filter(([project]) => !EMULATOR_PROJECTS.includes(project)))(
      '%s / %s keeps today\'s origin', (project, env) => {
        const merged = mergedOf(project, env);

        expect(merged).not.toHaveProperty('functionsOrigin');
        expect(buildFunctionsOrigin(project, env, merged)).toBe(defaultOrigin(merged.firebaseProjectId));
      });

    it('is today\'s origin without functionsOrigin, also for a demo project', () => {
      expect(buildFunctionsOrigin('x', 'test', { firebaseProjectId: 'lszt-test' }))
        .toBe('https://europe-west1-lszt-test.cloudfunctions.net');
      expect(buildFunctionsOrigin('x', 'test', demoConf())).toBe(defaultOrigin(DEMO));
    });

    it.each([
      [EMULATOR],
      [`http://localhost:5001/${DEMO}/europe-west1`],
      [`http://127.0.0.1:5101/${DEMO}/europe-west1`],
    ])('takes the functions emulator %s for a demo project', (origin) => {
      expect(buildFunctionsOrigin('x', 'test', demoConf(origin))).toBe(origin);
    });

    it.each([
      ['lszt-test'],
      ['lspl-prod'],
      ['cypress-testing'],
      ['notdemo-x'],
      ['my-demo-x'],
    ])('refuses any functionsOrigin for the project %s, which is no demo project', (projectId) => {
      [
        `http://127.0.0.1:5001/${projectId}/europe-west1`,
        `https://europe-west1-${projectId}.cloudfunctions.net`,
        'https://functions.example.com',
      ].forEach(origin => {
        expect(() => buildFunctionsOrigin('lsxy', 'production', { firebaseProjectId: projectId, functionsOrigin: origin }))
          .toThrow(/"lsxy".*"production".*functionsOrigin/);
      });
    });

    it.each([
      ['another host', `http://example.com:5001/${DEMO}/europe-west1`],
      ['https elsewhere', `https://europe-west1-${DEMO}.cloudfunctions.net`],
      ['https on this machine', `https://127.0.0.1:5001/${DEMO}/europe-west1`],
      ['all interfaces', `http://0.0.0.0:5001/${DEMO}/europe-west1`],
      ['a host that only starts like localhost', `http://localhost.example.com:5001/${DEMO}/europe-west1`],
      ['a host that only starts like 127.0.0.1', `http://127.0.0.1.example.com:5001/${DEMO}/europe-west1`],
      ['credentials', `http://user:pass@127.0.0.1:5001/${DEMO}/europe-west1`],
      ['another project', 'http://127.0.0.1:5001/demo-other/europe-west1'],
      ['another region', `http://127.0.0.1:5001/${DEMO}/us-central1`],
      ['no port', `http://127.0.0.1/${DEMO}/europe-west1`],
      ['a port out of range', `http://127.0.0.1:70000/${DEMO}/europe-west1`],
      ['no path', 'http://127.0.0.1:5001'],
      ['a trailing slash', `${EMULATOR}/`],
      ['a longer path', `${EMULATOR}/api`],
      ['a query', `${EMULATOR}?x=1`],
      ['a fragment', `${EMULATOR}#x`],
      ['spaces', ` ${EMULATOR}`],
      ['an empty string', ''],
      ['a number', 5001],
      ['an object', { host: '127.0.0.1' }],
      ['true', true],
    ])('refuses %s for a demo project', (what, origin) => {
      expect(() => buildFunctionsOrigin('cypress-sessions', 'test', demoConf(origin)))
        .toThrow(/"cypress-sessions".*"test".*functionsOrigin/);
    });

    it('fails the functions deploy as well (buildServerConfig)', () => {
      const conf = {
        ...projects.load('cypress-testing'),
        environments: {
          test: { ...projects.load('cypress-testing').environments.test, functionsOrigin: 'https://functions.example.com' },
        },
      };

      expect(() => buildServerConfig('cypress-testing', conf, 'test')).toThrow(/functionsOrigin/);
    });
  });

  describe('webpack.config.js', () => {
    const valueOf = definition => JSON.parse(String(definition));

    it.each(['lszt', 'lspl', 'cypress-testing'])('defines __FUNCTIONS_ORIGIN__ of %s as today', (project) => {
      const definitions = definitionsOf(project);

      expect(Object.keys(definitions)).toContain('__FUNCTIONS_ORIGIN__');
      expect(valueOf(definitions.__FUNCTIONS_ORIGIN__))
        .toBe(defaultOrigin(projects.load(project).environments.test.firebaseProjectId));
    });

    it('defines the functions emulator for the session run of Cypress', () => {
      expect(valueOf(definitionsOf('cypress-sessions').__FUNCTIONS_ORIGIN__))
        .toBe(EMULATOR);
    });

    it('fails the build of a project that is no demo project but sets functionsOrigin', () => {
      expect(() => definitionsOf('cypress-testing', syntheticProject({ functionsOrigin: 'https://functions.example.com' })))
        .toThrow(/functionsOrigin/);
      expect(() => definitionsOf('cypress-testing', syntheticProject({
        functionsOrigin: 'http://127.0.0.1:5001/cypress-testing/europe-west1',
      }))).toThrow(/functionsOrigin/);
    });

    it('fails the build of a demo project with an origin off this machine', () => {
      expect(() => definitionsOf('cypress-testing', syntheticProject({
        firebaseProjectId: DEMO,
        functionsOrigin: `https://evil.example.com/${DEMO}/europe-west1`,
      }))).toThrow(/functionsOrigin/);
    });

    it('is declared as a string in global.d.ts', () => {
      expect(fs.readFileSync(path.join(ROOT, 'global.d.ts'), 'utf8'))
        .toMatch(/declare var __FUNCTIONS_ORIGIN__: string;/);
    });
  });

  describe('the sources', () => {
    const filesUnder = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        return ['downloads', 'screenshots', 'videos'].includes(entry.name) ? [] : filesUnder(full);
      }
      return /\.(js|jsx|ts|tsx)$/.test(entry.name) ? [full] : [];
    });
    const isSpec = file => /\.spec\.(js|jsx|ts|tsx)$/.test(file);

    const APP_SOURCES = filesUnder(path.join(ROOT, 'src'))
      .filter(file => !isSpec(file))
      .map(file => path.relative(ROOT, file));
    const CYPRESS_SOURCES = filesUnder(path.join(ROOT, 'cypress'))
      .map(file => path.relative(ROOT, file));

    it('looks at the app and at Cypress', () => {
      expect(APP_SOURCES).toEqual(expect.arrayContaining([
        path.join('src', 'util', 'appApi.ts'),
        path.join('src', 'util', 'functionsUrl.ts'),
      ]));
      expect(CYPRESS_SOURCES).toEqual(expect.arrayContaining([path.join('cypress', 'support', 'commands.js')]));
    });

    it.each(APP_SOURCES.filter(file => file !== path.join('src', 'util', 'functionsUrl.ts')))(
      '%s builds no functions URL of its own', (file) => {
        const source = fs.readFileSync(path.join(ROOT, file), 'utf8');

        expect(source).not.toMatch(/cloudfunctions\.net/);
        expect(source).not.toMatch(/europe-west1-\$\{/);
      });

    // One helper for every call site: functionsUrl(path) of
    // src/util/functionsUrl.ts, which keeps functionsOrigin() to itself
    it.each(APP_SOURCES.filter(file => file !== path.join('src', 'util', 'functionsUrl.ts')))(
      '%s takes its functions URLs from functionsUrl', (file) => {
        const source = fs.readFileSync(path.join(ROOT, file), 'utf8');

        expect(source).not.toMatch(/\bfunctionsOrigin\b/);
      });

    it.each(CYPRESS_SOURCES)('%s names no deployed functions host', (file) => {
      const source = fs.readFileSync(path.join(ROOT, file), 'utf8');

      expect(source).not.toMatch(/cloudfunctions\.net/);
    });
  });
});
