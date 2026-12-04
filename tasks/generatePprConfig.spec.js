const fs = require('fs');
const os = require('os');
const path = require('path');
const projects = require('../projects');
const { sanitizeThemeColor } = require('../functions/email/themeColor');
const getRunwayChoices = require('../src/util/runwayChoices');
const {
  buildPprConfig,
  buildPprConfigFor,
  formatPprConfig,
  pprConfigWarnings,
  main
} = require('./generatePprConfig');

const PROJECTS_DIR = path.resolve(__dirname, '../projects');

// Every tenant project file, enumerated so a new tenant is covered as well.
const PROJECT_NAMES = fs.readdirSync(PROJECTS_DIR)
  .filter(file => file.endsWith('.json') && file !== 'default.json')
  .map(file => file.replace(/\.json$/, ''))
  .sort();

const CASES = PROJECT_NAMES.flatMap(project =>
  Object.keys(projects.load(project).environments).map(env => [project, env])
);

// What the client's __CONF__ holds (webpack.config.js:11-16)
function clientConf(project, env) {
  const { environments, ...rest } = projects.load(project);
  return { ...rest, ...environments[env] };
}

// The runways as the client reads them: objectToArray(packinize(runways))
// sorts their indexes as strings
function clientRunways({ aerodrome }) {
  const runways = (aerodrome && aerodrome.runways) || [];
  return Object.keys(runways).sort().map(key => runways[key]);
}

// Runs the generated file as the functions require it
function evaluate(source) {
  const module = { exports: undefined };
  new Function('module', source)(module);
  return module.exports;
}

function makeConf(overrides = {}, environments) {
  return {
    aerodrome: { ICAO: 'LSPL', name: 'Langenthal' },
    themeColor: '#027ABB',
    ppr: false,
    environments: environments || {
      test: { firebaseProjectId: 'lspl-test', ppr: true, pprGuestRequests: true, appUrl: 'https://lspl-test.web.app' },
      production: { firebaseProjectId: 'lspl-prod' }
    },
    ...overrides
  };
}

describe('tasks/generatePprConfig', () => {
  it('finds tenant projects, each with at least one environment', () => {
    expect(PROJECT_NAMES.length).toBeGreaterThan(0);
    expect(PROJECT_NAMES).not.toContain('default');
    PROJECT_NAMES.forEach(project => {
      expect(CASES.some(([name]) => name === project)).toBe(true);
    });
  });

  // Every project/env the deploy can be run for must build, with the values
  // the client reads from __CONF__, in a form the functions use as it is.
  it.each(CASES)('%s / %s builds from the client __CONF__ values', (project, env) => {
    const client = clientConf(project, env);
    const config = buildPprConfigFor(project, env, 'firebase-project');
    // What the request form offers (src/modules/ppr/runways.ts)
    const runwayChoices = getRunwayChoices(clientRunways(client));
    const offersRunways = runwayChoices.length > 0;

    expect(config).toEqual({
      enabled: client.ppr === true,
      guestRequests: client.ppr === true && client.pprGuestRequests === true,
      firebaseProjectId: 'firebase-project',
      aerodromeName: client.aerodrome && client.aerodrome.name,
      themeColor: client.themeColor,
      appUrl: client.appUrl && new URL(client.appUrl).origin,
      runwayChoices: offersRunways ? runwayChoices : undefined,
      noRunwayIfHelicopter: offersRunways && client.aerodrome.noRunwayIfHelicopter === true ? true : undefined
    });
    if (config.themeColor !== undefined) {
      expect(sanitizeThemeColor(config.themeColor)).toBe(config.themeColor);
    }
    expect(evaluate(formatPprConfig(config))).toEqual(config);
  });

  it('builds the file of lspl, where PPR and requests without login are on in test only', () => {
    // The asphalt runway 05/23 and the grass runway 05R/23L
    expect(formatPprConfig(buildPprConfigFor('lspl', 'test', 'lspl-test'))).toBe(
      'module.exports = {"enabled":true,"guestRequests":true,"firebaseProjectId":"lspl-test",'
      + '"aerodromeName":"Langenthal","themeColor":"#027ABB","appUrl":"https://lspl-test.web.app",'
      + '"runwayChoices":[{"type":"A","runways":["05","23"]},{"type":"G","runways":["05R","23L"]}],'
      + '"noRunwayIfHelicopter":true};\n'
    );
    expect(buildPprConfigFor('lspl', 'production', 'lspl-prod')).toEqual({
      enabled: false,
      guestRequests: false,
      firebaseProjectId: 'lspl-prod',
      aerodromeName: 'Langenthal',
      themeColor: '#027ABB',
      runwayChoices: [{ type: 'A', runways: ['05', '23'] }, { type: 'G', runways: ['05R', '23L'] }],
      noRunwayIfHelicopter: true
    });
  });

  it('offers no runway choice where all runways have the same type (lszt: grass only)', () => {
    expect(buildPprConfigFor('lszt', 'test', 'lszt-test')).not.toHaveProperty('runwayChoices');
    expect(buildPprConfigFor('lszt', 'test', 'lszt-test')).not.toHaveProperty('noRunwayIfHelicopter');
  });

  it('builds the file of a project without theme colour (cypress-testing)', () => {
    expect(formatPprConfig(buildPprConfigFor('cypress-testing', 'test', 'cypress-testing'))).toBe(
      'module.exports = {"enabled":false,"guestRequests":false,"firebaseProjectId":"cypress-testing",'
      + '"aerodromeName":"Cypress"};\n'
    );
  });

  describe('buildPprConfig', () => {
    it('has every field', () => {
      expect(buildPprConfig('lspl', makeConf(), 'test', 'lspl-test')).toStrictEqual({
        enabled: true,
        guestRequests: true,
        firebaseProjectId: 'lspl-test',
        aerodromeName: 'Langenthal',
        themeColor: '#027ABB',
        appUrl: 'https://lspl-test.web.app'
      });
    });

    it('takes the Firebase project from the deploy', () => {
      expect(buildPprConfig('lspl', makeConf(), 'production', 'other-project').firebaseProjectId)
        .toBe('other-project');
    });

    it('is enabled only for ppr === true', () => {
      const withPpr = ppr => makeConf({ ppr }, { test: { firebaseProjectId: 'x' } });
      expect(buildPprConfig('lspl', withPpr(true), 'test', 'x').enabled).toBe(true);
      expect(buildPprConfig('lspl', withPpr('true'), 'test', 'x').enabled).toBe(false);
      expect(buildPprConfig('lspl', withPpr(undefined), 'test', 'x').enabled).toBe(false);
    });

    it('allows requests without login only where PPR is on', () => {
      const withFlags = (ppr, pprGuestRequests) =>
        makeConf({ ppr, pprGuestRequests, appUrl: 'https://lspl-test.web.app' }, { test: { firebaseProjectId: 'x' } });
      expect(buildPprConfig('lspl', withFlags(true, true), 'test', 'x').guestRequests).toBe(true);
      expect(buildPprConfig('lspl', withFlags(false, true), 'test', 'x').guestRequests).toBe(false);
      expect(buildPprConfig('lspl', withFlags(undefined, true), 'test', 'x').guestRequests).toBe(false);
      expect(buildPprConfig('lspl', withFlags(true, false), 'test', 'x').guestRequests).toBe(false);
      expect(buildPprConfig('lspl', withFlags(true, undefined), 'test', 'x').guestRequests).toBe(false);
      expect(buildPprConfig('lspl', withFlags(true, null), 'test', 'x').guestRequests).toBe(false);
    });

    it('lets an environment turn requests without login off with false or null', () => {
      const conf = makeConf({ ppr: true, pprGuestRequests: true, appUrl: 'https://lspl-test.web.app' }, {
        test: { pprGuestRequests: false },
        production: { pprGuestRequests: null }
      });
      expect(buildPprConfig('lspl', conf, 'test', 'x').guestRequests).toBe(false);
      expect(buildPprConfig('lspl', conf, 'production', 'x').guestRequests).toBe(false);
    });

    it('lets an environment override every value', () => {
      const conf = makeConf({ appUrl: 'https://flightbox.example' }, {
        test: {
          ppr: true,
          pprGuestRequests: true,
          aerodrome: { ICAO: 'LSXX', name: 'Test' },
          themeColor: 'red',
          appUrl: 'https://test.example'
        },
        production: {}
      });
      expect(buildPprConfig('lspl', conf, 'test', 'x')).toEqual({
        enabled: true,
        guestRequests: true,
        firebaseProjectId: 'x',
        aerodromeName: 'Test',
        themeColor: 'red',
        appUrl: 'https://test.example'
      });
      expect(buildPprConfig('lspl', conf, 'production', 'x')).toEqual({
        enabled: false,
        guestRequests: false,
        firebaseProjectId: 'x',
        aerodromeName: 'Langenthal',
        themeColor: '#027ABB',
        appUrl: 'https://flightbox.example'
      });
    });

    it('lets an environment drop a value with null', () => {
      const conf = makeConf({ appUrl: 'https://flightbox.example' }, {
        test: { appUrl: null, themeColor: null }
      });
      const config = buildPprConfig('lspl', conf, 'test', 'x');
      expect(config.appUrl).toBeUndefined();
      expect(config.themeColor).toBeUndefined();
    });

    it('normalises the app URL to its origin', () => {
      const withUrl = appUrl => makeConf({ appUrl }, { test: {} });
      expect(buildPprConfig('lspl', withUrl('https://LSPL-test.web.app/'), 'test', 'x').appUrl)
        .toBe('https://lspl-test.web.app');
      expect(buildPprConfig('lspl', withUrl('https://flightbox.example:443'), 'test', 'x').appUrl)
        .toBe('https://flightbox.example');
    });

    it('leaves out the values a project does not set', () => {
      const conf = makeConf({ aerodrome: { ICAO: 'LSXX' }, themeColor: undefined }, { test: {} });
      expect(formatPprConfig(buildPprConfig('lsxx', conf, 'test', 'x')))
        .toBe('module.exports = {"enabled":false,"guestRequests":false,"firebaseProjectId":"x"};\n');
      const { aerodrome, ...withoutAerodrome } = conf;
      expect(formatPprConfig(buildPprConfig('lsxx', withoutAerodrome, 'test', 'x')))
        .toBe('module.exports = {"enabled":false,"guestRequests":false,"firebaseProjectId":"x"};\n');
    });

    it('does not mutate its input', () => {
      const conf = makeConf();
      const copy = JSON.parse(JSON.stringify(conf));
      buildPprConfig('lspl', conf, 'test', 'x');
      expect(conf).toEqual(copy);
    });

    describe('runway choices', () => {
      const RUNWAYS = [
        { name: '05', type: 'A' },
        { name: '23', type: 'A' },
        { name: '05R', type: 'G' },
        { name: '23L', type: 'G' }
      ];
      const withRunways = values => makeConf({ aerodrome: { ICAO: 'LSPL', name: 'Langenthal', ...values } }, { test: {} });

      it('offers one per runway type where the runways have several, none for helicopters if the aerodrome says so', () => {
        const config = buildPprConfig('lspl', withRunways({ runways: RUNWAYS, noRunwayIfHelicopter: true }), 'test', 'x');
        expect(config.runwayChoices).toEqual([
          { type: 'A', runways: ['05', '23'] },
          { type: 'G', runways: ['05R', '23L'] }
        ]);
        expect(config.noRunwayIfHelicopter).toBe(true);
      });

      it.each([false, null, undefined])('asks helicopters too with noRunwayIfHelicopter %p', noRunwayIfHelicopter => {
        const config = buildPprConfig('lspl', withRunways({ runways: RUNWAYS, noRunwayIfHelicopter }), 'test', 'x');
        expect(config.runwayChoices).toHaveLength(2);
        expect(config).not.toHaveProperty('noRunwayIfHelicopter');
      });

      it('offers none where all runways have the same type, and then leaves out noRunwayIfHelicopter', () => {
        const conf = withRunways({ runways: [{ name: '06', type: 'G' }, { name: '24', type: 'G' }], noRunwayIfHelicopter: true });
        expect(formatPprConfig(buildPprConfig('lszt', conf, 'test', 'x'))).toBe(
          'module.exports = {"enabled":false,"guestRequests":false,"firebaseProjectId":"x",'
          + '"aerodromeName":"Langenthal","themeColor":"#027ABB"};\n'
        );
      });

      it('takes the runways of the aerodrome an environment sets', () => {
        const conf = makeConf({ aerodrome: { ICAO: 'LSPL', name: 'Langenthal', runways: RUNWAYS } }, {
          test: { aerodrome: { ICAO: 'LSPL', name: 'Langenthal', runways: RUNWAYS.slice(0, 2) } },
          production: {}
        });
        expect(buildPprConfig('lspl', conf, 'test', 'x')).not.toHaveProperty('runwayChoices');
        expect(buildPprConfig('lspl', conf, 'production', 'x').runwayChoices).toHaveLength(2);
      });

      it('orders the runways as the client reads them, index 10 before 2', () => {
        const runways = Array.from({ length: 11 }, (_, index) => ({ name: `R${index}`, type: index === 5 ? 'G' : 'A' }));
        expect(buildPprConfig('lsxx', withRunways({ runways }), 'test', 'x').runwayChoices).toEqual([
          { type: 'A', runways: ['R0', 'R1', 'R10', 'R2', 'R3', 'R4', 'R6', 'R7', 'R8', 'R9'] },
          { type: 'G', runways: ['R5'] }
        ]);
      });
    });
  });

  describe('validation', () => {
    const expectError = (conf, env, field) => {
      expect(() => buildPprConfig('lsxy', conf, env, 'x')).toThrow(
        expect.objectContaining({
          message: expect.stringMatching(new RegExp(`^Invalid PPR config for project "lsxy" \\(env "${env}"\\): ${field}`))
        })
      );
    };
    const withTest = values => makeConf(values, { test: {} });

    it('rejects an unknown env name', () => {
      expectError(makeConf(), 'staging', 'env must be one of test, production');
    });

    it('rejects a missing environment', () => {
      expectError(makeConf({}, { test: {} }), 'production', 'environments\\.production is not defined');
    });

    it('rejects missing environments', () => {
      const { environments, ...conf } = makeConf();
      expectError(conf, 'test', 'environments\\.test is not defined');
    });

    it.each([undefined, '', 42])('rejects the Firebase project %p', firebaseProjectId => {
      expect(() => buildPprConfig('lsxy', makeConf(), 'test', firebaseProjectId)).toThrow(
        'Invalid PPR config for project "lsxy" (env "test"): Firebase project must be a non-empty string'
      );
    });

    it.each(['', 'rgb(2, 122, 187)', '027ABB', '#12', 'red; background: url(x)', 42, true])(
      'rejects the theme colour %p', themeColor => {
        expectError(withTest({ themeColor }), 'test', 'themeColor must be a hex colour or a colour name');
      }
    );

    it('rejects an invalid theme colour set by an environment', () => {
      expectError(makeConf({}, { test: { themeColor: 'not a colour' } }), 'test', 'themeColor');
    });

    it.each([
      ['http', 'http://lspl-test.web.app'],
      ['a path', 'https://lspl-test.web.app/app'],
      ['a query', 'https://lspl-test.web.app/?tab=ppr'],
      ['a fragment', 'https://lspl-test.web.app/#/admin'],
      ['credentials', 'https://admin:secret@lspl-test.web.app'],
      ['no URL', 'lspl-test.web.app'],
      ['an empty string', ''],
      ['no string', 42]
    ])('rejects an app URL with %s', (name, appUrl) => {
      expectError(withTest({ appUrl }), 'test', 'appUrl must be an https origin');
    });

    it('rejects an invalid app URL set by an environment', () => {
      expectError(makeConf({}, { test: { appUrl: 'http://lspl-test.web.app' } }), 'test', 'appUrl');
    });

    it.each(['', '  ', 42, ['Langenthal']])('rejects the aerodrome name %p', name => {
      expectError(withTest({ aerodrome: { ICAO: 'LSPL', name } }), 'test', 'aerodrome\\.name must be a non-empty string');
    });

    it('rejects an aerodrome that is no object', () => {
      expectError(withTest({ aerodrome: 'Langenthal' }), 'test', 'aerodrome must be an object');
    });

    it.each(['05/23', { 0: { name: '05', type: 'A' } }, 42])('rejects the runways %p', runways => {
      expectError(withTest({ aerodrome: { ICAO: 'LSPL', runways } }), 'test', 'aerodrome\\.runways must be an array');
    });

    it.each([
      null,
      '05',
      { name: '05' },
      { type: 'A' },
      { name: '', type: 'A' },
      { name: '05', type: '' },
      { name: 5, type: 'A' }
    ])('rejects the runway %p', runway => {
      const runways = [{ name: '23', type: 'G' }, runway];
      expectError(withTest({ aerodrome: { ICAO: 'LSPL', runways } }), 'test',
        'aerodrome\\.runways must hold runways with a name and a type');
    });

    it.each(['true', 1, {}])('rejects noRunwayIfHelicopter %p where the request offers runways', noRunwayIfHelicopter => {
      const runways = [{ name: '05', type: 'A' }, { name: '05R', type: 'G' }];
      expectError(withTest({ aerodrome: { ICAO: 'LSPL', runways, noRunwayIfHelicopter } }), 'test',
        'aerodrome\\.noRunwayIfHelicopter must be a boolean');
    });

    it.each(['true', 1, 0, 'yes', {}, []])('rejects pprGuestRequests %p, also where PPR is off', pprGuestRequests => {
      expectError(withTest({ pprGuestRequests }), 'test', 'pprGuestRequests must be a boolean');
      expectError(makeConf({}, { test: { pprGuestRequests } }), 'test', 'pprGuestRequests must be a boolean');
    });

    it('rejects requests without login without an app URL: the receipt links to the status', () => {
      expectError(makeConf({}, { test: { ppr: true, pprGuestRequests: true } }), 'test', 'pprGuestRequests needs appUrl');
      expectError(makeConf({ appUrl: 'https://x.example' }, { test: { ppr: true, pprGuestRequests: true, appUrl: null } }),
        'test', 'pprGuestRequests needs appUrl');
    });

    it('accepts the flag without an app URL where PPR is off', () => {
      const conf = makeConf({ pprGuestRequests: true }, { test: {} });
      expect(buildPprConfig('lsxy', conf, 'test', 'x').guestRequests).toBe(false);
    });
  });

  describe('pprConfigWarnings', () => {
    const config = fields => ({ enabled: true, firebaseProjectId: 'lspl-test', ...fields });

    it('points out a missing app URL where PPR is on', () => {
      expect(pprConfigWarnings('lspl', 'test', config({}))).toEqual([
        'PPR is on for project "lspl" (env "test"), but appUrl is not set:'
          + ' the aerodrome\'s emails have no link to the requests, the pilots\' none to their status'
      ]);
    });

    it('has nothing to point out with an app URL, or where PPR is off', () => {
      expect(pprConfigWarnings('lspl', 'test', config({ appUrl: 'https://lspl-test.web.app' }))).toEqual([]);
      expect(pprConfigWarnings('lspl', 'production', config({ enabled: false }))).toEqual([]);
    });
  });

  describe('main', () => {
    let dir;
    let consoleError;

    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppr-config-'));
      consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
      consoleError.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it('writes the config of a project and environment as a module', () => {
      const out = path.join(dir, 'ppr-config.generated.js');
      expect(main(['lspl', 'test', out, 'lspl-test'])).toBe(0);
      const source = fs.readFileSync(out, 'utf8');
      expect(source).toBe(formatPprConfig(buildPprConfigFor('lspl', 'test', 'lspl-test')));
      expect(evaluate(source)).toEqual(buildPprConfigFor('lspl', 'test', 'lspl-test'));
    });

    it('fails without writing for an invalid config', () => {
      const out = path.join(dir, 'ppr-config.generated.js');
      expect(main(['lspl', 'staging', out, 'lspl-test'])).toBe(1);
      expect(fs.existsSync(out)).toBe(false);
      expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('env must be one of'));
    });

    it('fails for an unknown project', () => {
      const out = path.join(dir, 'ppr-config.generated.js');
      expect(main(['lsxx', 'test', out, 'lsxx-test'])).toBe(1);
      expect(fs.existsSync(out)).toBe(false);
    });

    describe('warnings', () => {
      let consoleWarn;

      beforeEach(() => {
        consoleWarn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      });

      afterEach(() => {
        consoleWarn.mockRestore();
        jest.restoreAllMocks();
      });

      it('writes the config, but warns, where PPR is on without an app URL', () => {
        jest.spyOn(projects, 'load').mockReturnValue(makeConf({}, {
          test: { firebaseProjectId: 'lspl-test', ppr: true }
        }));
        const out = path.join(dir, 'ppr-config.generated.js');

        expect(main(['lspl', 'test', out, 'lspl-test'])).toBe(0);

        expect(evaluate(fs.readFileSync(out, 'utf8'))).toMatchObject({ enabled: true, firebaseProjectId: 'lspl-test' });
        expect(consoleWarn).toHaveBeenCalledTimes(1);
        expect(consoleWarn).toHaveBeenCalledWith(expect.stringContaining('appUrl is not set'));
      });

      it('does not warn for lspl, which sets the app URL where PPR is on', () => {
        expect(main(['lspl', 'test', path.join(dir, 'test.js'), 'lspl-test'])).toBe(0);
        expect(main(['lspl', 'production', path.join(dir, 'production.js'), 'lspl-prod'])).toBe(0);
        expect(consoleWarn).not.toHaveBeenCalled();
      });
    });

    it.each([
      [['lspl', 'test', 'out.js']],
      [['lspl', 'test', 'out.js', 'lspl-test', 'extra']]
    ])('prints the usage for the arguments %p', args => {
      expect(main(args)).toBe(1);
      expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('Usage'));
    });
  });
});
