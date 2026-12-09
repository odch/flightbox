const fs = require('fs');
const path = require('path');
const projects = require('../projects');
const objectToArray = require('../src/util/objectToArray').default;
const os = require('os');
const aircraftCategoriesData = require('../src/util/aircraftCategoriesData');
const {
  buildServerConfig,
  buildServerConfigFor,
  buildMovementDetection,
  mergeEnvironment,
  main
} = require('./generateServerConfig');

const PROJECTS_DIR = path.resolve(__dirname, '../projects');

// Every tenant project file, enumerated so a new tenant is covered as well.
const PROJECT_NAMES = fs.readdirSync(PROJECTS_DIR)
  .filter(file => file.endsWith('.json') && file !== 'default.json')
  .map(file => file.replace(/\.json$/, ''))
  .sort();

// No `|| {}` fallback: a tenant without environments must fail, not vanish.
const CASES = PROJECT_NAMES.flatMap(project =>
  Object.keys(projects.load(project).environments).map(env => [project, env])
);

// Inverse of projects.packinize: strings were JSON.stringified (DefinePlugin
// code), arrays became index-keyed objects (left as is; the client reads them
// through objectToArray).
function unpackinize(value) {
  if (typeof value === 'string') {
    return JSON.parse(value);
  }
  if (value !== null && typeof value === 'object') {
    const result = {};
    Object.keys(value).forEach(key => {
      result[key] = unpackinize(value[key]);
    });
    return result;
  }
  return value;
}

// The client's view: load the real webpack.config.js for the project/env and
// read the __CONF__ definition it hands to DefinePlugin.
function loadClientConf(project, env) {
  const saved = {
    npm_config_project: process.env.npm_config_project,
    ENV: process.env.ENV
  };
  process.env.npm_config_project = project;
  process.env.ENV = env;
  try {
    let webpackConfig;
    jest.isolateModules(() => {
      webpackConfig = require('../webpack.config.js');
    });
    const definePlugin = webpackConfig.plugins.find(plugin => plugin.definitions && plugin.definitions.__CONF__);
    return unpackinize(definePlugin.definitions.__CONF__);
  } finally {
    Object.keys(saved).forEach(key => {
      if (saved[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = saved[key];
      }
    });
  }
}

// The client's packinized movementDetection block back in the server
// shape: index-keyed objects are arrays (read in objectToArray order) and the
// only empty objects are packinized empty arrays.
function unpackArrays(value) {
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value);
    if (keys.length === 0 || keys.every(key => /^\d+$/.test(key))) {
      return objectToArray(value).map(unpackArrays);
    }
    const result = {};
    keys.forEach(key => {
      result[key] = unpackArrays(value[key]);
    });
    return result;
  }
  return value;
}

const RUNWAYS = [
  { name: '06', type: 'G' },
  { name: '24', type: 'G' }
];

const DEPARTURE_ROUTES = [
  { name: 'south', label: 'Sektor Süd' },
  { name: 'matzingen', label: 'Matzingen' }
];

const ARRIVAL_ROUTES = [
  { name: 'north', label: 'Sektor Nord' }
];

function makeAerodrome(overrides = {}) {
  return {
    ICAO: 'LSZT',
    name: 'Lommis',
    runways: RUNWAYS,
    departureRoutes: DEPARTURE_ROUTES,
    arrivalRoutes: ARRIVAL_ROUTES,
    ...overrides
  };
}

// A synthetic aerodrome with the route names of the LSZE block, plus a
// departure-only route.
const LSZE_AERODROME = {
  ICAO: 'LSXY',
  runways: [{ name: '12', type: 'A' }, { name: '30', type: 'A' }],
  departureRoutes: [{ name: 'N', label: 'Nord' }, { name: 'O', label: 'Ost' }, { name: 'W', label: 'West' },
    { name: 'S', label: 'Sued' }],
  arrivalRoutes: [{ name: 'N', label: 'Nord' }, { name: 'O', label: 'Ost' }, { name: 'W', label: 'West' }]
};

// The project/envs with movementDetectionEnabled.
const DETECTION_TARGETS = ['lsze/test', 'lsze/production', 'lszt/test', 'lszt/production'];

// The block of the spec (projects/lsze.json, top level).
const LSZE_BLOCK = {
  timeZone: 'Europe/Zurich',
  referencePoint: { lat: 47.0137, lon: 9.4845 },
  fieldElevationGeomFt: 1830,
  fieldElevationBaroFt: 1620,
  nearRadiusM: 1500,
  lowAglFt: 350,
  segmentGapS: 600,
  stoppedMaxGsKt: 8,
  touchAndGoMaxAglFt: 120,
  runwayTrack: { windowS: 240, minGsKt: 35, maxDistM: 900, maxAglFt: 200, points: 8 },
  runways: [{ name: '12', headingDeg: 120 }, { name: '30', headingDeg: 300 }],
  sectorRingM: 4000,
  departureSectors: [
    { name: 'W', fromDeg: 270, toDeg: 330 },
    { name: 'N', fromDeg: 330, toDeg: 45 },
    { name: 'O', fromDeg: 45, toDeg: 200 }
  ],
  arrivalSectors: [
    { name: 'W', fromDeg: 270, toDeg: 330 },
    { name: 'N', fromDeg: 330, toDeg: 45 },
    { name: 'O', fromDeg: 45, toDeg: 200 }
  ],
  adsb: {
    enabled: true,
    box: { minLat: 46.95, maxLat: 47.06, minLon: 9.38, maxLon: 9.58 },
    maxAltBaroFt: 5000
  },
  ogn: { enabled: true, airfieldCode: 'LSZE', maxAgeH: 24 },
  matching: { timeToleranceMin: 30, absorbBeforeMin: 120, absorbAfterMin: 30, duplicateWindowS: 300 },
  gliders: {
    aerotowed: 'not_expected',
    untowed: 'not_expected',
    selfLaunchRegistrations: [],
    towPlanes: 'daily_count',
    towCountTolerance: 1,
    towPlaneRegistrations: []
  },
  notExpectedCategories: ['other'],
  retentionDays: 90,
  ognRetentionDays: 7
};

const detectionBlock = () => JSON.parse(JSON.stringify(LSZE_BLOCK));

function makeConf(overrides = {}, environments) {
  return {
    aerodrome: makeAerodrome(),
    memberManagement: false,
    environments: environments || {
      test: { firebaseProjectId: 'flightbox-test' },
      production: { firebaseProjectId: 'flightbox-prod' }
    },
    ...overrides
  };
}

describe('tasks/generateServerConfig', () => {
  it('finds tenant projects, each with at least one environment', () => {
    expect(PROJECT_NAMES.length).toBeGreaterThan(0);
    expect(PROJECT_NAMES).not.toContain('default');
    PROJECT_NAMES.forEach(project => {
      expect(CASES.some(([name]) => name === project)).toBe(true);
    });
  });

  // One check per project/env: the whole output (keys included, hence
  // toStrictEqual) must equal what the client reads from __CONF__.
  it.each(CASES)('%s / %s matches the client __CONF__ built by webpack.config.js', (project, env) => {
    const client = loadClientConf(project, env);
    const actual = buildServerConfigFor(project, env);

    const expected = {
      project,
      env,
      firebaseProjectId: client.firebaseProjectId,
      reportApiEnabled: client.reportApiEnabled === true,
      memberManagement: client.memberManagement === true,
      movementDetectionEnabled: client.movementDetectionEnabled === true,
      movementWritesViaApi: client.movementWritesViaApi === true,
      lockOnDateTime: client.lockOnDateTime === true,
      loginForm: client.loginForm,
      enabledFlightTypes: objectToArray(client.enabledFlightTypes),
      aircraftCategories: aircraftCategoriesData.map(({ name }) => name),
      aerodrome: {
        ICAO: client.aerodrome.ICAO,
        runways: objectToArray(client.aerodrome.runways).map(({ name, type }) => ({ name, type })),
        departureRoutes: objectToArray(client.aerodrome.departureRoutes).map(({ name }) => ({ name })),
        arrivalRoutes: objectToArray(client.aerodrome.arrivalRoutes).map(({ name }) => ({ name })),
        noRunwayIfHelicopter: client.aerodrome.noRunwayIfHelicopter === true
      },
      paymentMethods: objectToArray(client.paymentMethods).map(method => (typeof method === 'string'
        ? { name: method }
        : { name: method.name, ...(method.authCondition ? { authCondition: method.authCondition } : {}) })),
      homebasePayment: client.homebasePayment === true,
      ...(client.centralLogin ? { centralLogin: client.centralLogin } : {})
    };
    if (client.movementDetectionEnabled === true) {
      expected.movementDetection = unpackArrays(client.movementDetection);
    }
    expect(actual).toStrictEqual(expected);
  });

  // The movement domain (functions/movements/domain) mirrors the database
  // rules, which tasks/processFirebaseRules.js builds from the top-level
  // project config (gulpfile.js buildFirebaseRules): both must see the same
  // values.
  it.each(CASES)('%s / %s matches the config the database rules are built from', (project, env) => {
    const rulesConf = projects.load(project);
    const actual = buildServerConfigFor(project, env);

    expect(actual.loginForm).toBe(rulesConf.loginForm);
    expect(actual.lockOnDateTime).toBe(rulesConf.lockOnDateTime === true);
    // Same set; the order is the client's (objectToArray), the rules ignore it.
    expect([...actual.enabledFlightTypes].sort()).toEqual([...rulesConf.enabledFlightTypes].sort());
    expect(actual.aerodrome.ICAO).toBe(rulesConf.aerodrome.ICAO);
    expect(actual.aerodrome.runways.map(({ name }) => name).sort())
      .toEqual(rulesConf.aerodrome.runways.map(({ name }) => name).sort());
    expect(actual.aerodrome.departureRoutes.map(({ name }) => name).sort())
      .toEqual(rulesConf.aerodrome.departureRoutes.map(({ name }) => name).sort());
    expect(actual.aerodrome.arrivalRoutes.map(({ name }) => name).sort())
      .toEqual(rulesConf.aerodrome.arrivalRoutes.map(({ name }) => name).sort());
  });

  // cypress-testing-api only builds the Cypress run of the movement specs
  // with the flag (same Firebase project as cypress-testing).
  it('accepts central login tokens on lsze and lszm test only', () => {
    CASES.forEach(([project, env]) => {
      const { centralLogin } = buildServerConfigFor(project, env);
      if (['lsze/test', 'lszm/test'].includes(`${project}/${env}`)) {
        expect(centralLogin).toEqual(expect.objectContaining({ audience: `flightbox-${project}-test` }));
      } else {
        expect(centralLogin).toBeUndefined();
      }
    });
  });

  // The flag and the block live at the top level of lsze and lszt: test
  // and production use the same block.
  it('enables movement detection on lsze and lszt only', () => {
    CASES.forEach(([project, env]) => {
      const actual = buildServerConfigFor(project, env);
      const enabled = DETECTION_TARGETS.includes(`${project}/${env}`);
      expect(actual.movementDetectionEnabled).toBe(enabled);
      expect('movementDetection' in actual).toBe(enabled);
    });
    expect(buildServerConfigFor('lsze', 'test').movementDetection).toEqual(LSZE_BLOCK);
    expect(buildServerConfigFor('lsze', 'production').movementDetection).toEqual(LSZE_BLOCK);
    ['lsze', 'lszt'].forEach(project => {
      const conf = projects.load(project);
      ['test', 'production'].forEach(env => {
        expect(conf.environments[env].movementDetection).toBeUndefined();
        expect(conf.environments[env].movementDetectionEnabled).toBeUndefined();
      });
    });
  });

  // Lommis: ADS-B from the circuit legs (VAC: circuit south of the field,
  // downwind 2300 ft, overhead join), no OGN flight book.
  it('detects lszt movements from its circuit, ADS-B only', () => {
    const block = buildServerConfigFor('lszt', 'production').movementDetection;
    expect(buildServerConfigFor('lszt', 'test').movementDetection).toEqual(block);
    expect(block.circuit).toEqual({
      axisDeg: 63,
      side: 'right',
      runwayHalfLengthM: 275,
      downwind: { minOffsetM: 350, maxOffsetM: 2300, maxAlongM: 3000, minAglFt: 450, maxAglFt: 1400 }
    });
    expect(block.runways).toEqual([{ name: '06', headingDeg: 63 }, { name: '24', headingDeg: 243 }]);
    // Departures leave west (Whiskey, via Waengi) or south, arrivals come
    // from the north or the south.
    expect(block.departureSectors).toEqual([
      { name: 'south', fromDeg: 100, toDeg: 215 },
      { name: 'whiskey', fromDeg: 215, toDeg: 300 }
    ]);
    expect(block.arrivalSectors).toEqual([
      { name: 'north', fromDeg: 270, toDeg: 90 },
      { name: 'south', fromDeg: 90, toDeg: 270 }
    ]);
    expect(block.adsb.enabled).toBe(true);
    expect(block.ogn.enabled).toBe(false);
  });

  // Flag off: the output of every other project/env differs from the
  // previous shape only by `movementDetectionEnabled: false`.
  it('adds only movementDetectionEnabled: false for the other projects', () => {
    CASES.filter(([project, env]) => !DETECTION_TARGETS.includes(`${project}/${env}`)).forEach(([project, env]) => {
      const actual = buildServerConfigFor(project, env);
      const keys = Object.keys(actual);
      expect(keys.slice(0, 6)).toEqual([
        'project', 'env', 'firebaseProjectId', 'reportApiEnabled', 'memberManagement',
        'movementDetectionEnabled'
      ]);
      expect(keys).not.toContain('movementDetection');
      expect(actual.movementDetectionEnabled).toBe(false);
    });
  });

  it('enables movementWritesViaApi on lsze test and the Cypress API run only', () => {
    const enabled = ['lsze/test', 'cypress-testing-api/test'];
    CASES.forEach(([project, env]) => {
      const expected = enabled.includes(`${project}/${env}`);
      expect(buildServerConfigFor(project, env).movementWritesViaApi).toBe(expected);
    });
  });

  // Both airstat variants (with and without MEMBERNR) must be representable.
  it('has at least one tenant with memberManagement', () => {
    const withMembers = CASES
      .map(([project, env]) => buildServerConfigFor(project, env))
      .filter(conf => conf.memberManagement);
    expect(withMembers.length).toBeGreaterThan(0);
  });

  describe('merge', () => {
    it('lets an environment override reportApiEnabled', () => {
      const conf = makeConf({ reportApiEnabled: false }, {
        test: { firebaseProjectId: 'flightbox-test', reportApiEnabled: true },
        production: { firebaseProjectId: 'flightbox-prod' }
      });
      expect(buildServerConfig('lszt', conf, 'test').reportApiEnabled).toBe(true);
      expect(buildServerConfig('lszt', conf, 'production').reportApiEnabled).toBe(false);
    });

    it('replaces the whole aerodrome when an environment defines one', () => {
      const conf = makeConf({}, {
        test: {
          firebaseProjectId: 'flightbox-test',
          aerodrome: {
            ICAO: 'LSXX',
            runways: [{ name: '36', type: 'A' }],
            departureRoutes: [],
            arrivalRoutes: [{ name: 'west', label: 'West' }]
          }
        },
        production: { firebaseProjectId: 'flightbox-prod' }
      });
      expect(buildServerConfig('lszt', conf, 'test').aerodrome).toEqual({
        ICAO: 'LSXX',
        runways: [{ name: '36', type: 'A' }],
        departureRoutes: [],
        arrivalRoutes: [{ name: 'west' }],
        noRunwayIfHelicopter: false
      });
      expect(buildServerConfig('lszt', conf, 'production').aerodrome).toEqual({
        ICAO: 'LSZT',
        runways: RUNWAYS,
        departureRoutes: [{ name: 'south' }, { name: 'matzingen' }],
        arrivalRoutes: [{ name: 'north' }],
        noRunwayIfHelicopter: false
      });
    });

    it('takes noRunwayIfHelicopter from the aerodrome and rejects non-booleans', () => {
      const withFlag = value => makeConf({ aerodrome: makeAerodrome({ noRunwayIfHelicopter: value }) });
      expect(buildServerConfig('lszt', withFlag(true), 'test').aerodrome.noRunwayIfHelicopter).toBe(true);
      expect(buildServerConfig('lszt', withFlag(false), 'test').aerodrome.noRunwayIfHelicopter).toBe(false);
      expect(() => buildServerConfig('lszt', withFlag('true'), 'test')).toThrow(/aerodrome\.noRunwayIfHelicopter/);
    });

    it('emits centralLogin only for the environment that configures it', () => {
      const centralLogin = {
        issuer: 'https://login.example.ch',
        jwksUri: 'https://login.example.ch/jwks',
        audience: 'flightbox-lsxy-test'
      };
      const conf = makeConf({}, {
        test: { firebaseProjectId: 'flightbox-test', centralLogin },
        production: { firebaseProjectId: 'flightbox-prod' }
      });

      expect(buildServerConfig('lsxy', conf, 'test').centralLogin).toEqual(centralLogin);
      expect(buildServerConfig('lsxy', conf, 'production')).not.toHaveProperty('centralLogin');
    });

    it('disables movementWritesViaApi when it is absent', () => {
      const conf = makeConf();
      expect(buildServerConfig('lszt', conf, 'test').movementWritesViaApi).toBe(false);
      expect(buildServerConfig('lszt', conf, 'production').movementWritesViaApi).toBe(false);
    });

    it('lets an environment override movementWritesViaApi', () => {
      const conf = makeConf({ movementWritesViaApi: false }, {
        test: { firebaseProjectId: 'flightbox-test', movementWritesViaApi: true },
        production: { firebaseProjectId: 'flightbox-prod' }
      });
      expect(buildServerConfig('lszt', conf, 'test').movementWritesViaApi).toBe(true);
      expect(buildServerConfig('lszt', conf, 'production').movementWritesViaApi).toBe(false);
    });

    it('uses the client defaults for flight types and login form when they are absent', () => {
      const actual = buildServerConfig('lszt', makeConf(), 'test');
      expect(actual.enabledFlightTypes).toEqual(['private', 'instruction']);
      expect(actual.loginForm).toBe('usernamePassword');
      expect(actual.lockOnDateTime).toBe(false);
    });

    it('takes flight types, login form and lockOnDateTime from the project', () => {
      const conf = makeConf({
        enabledFlightTypes: ['private', 'aerotow'],
        loginForm: 'email',
        lockOnDateTime: true
      });
      const actual = buildServerConfig('lszt', conf, 'test');
      expect(actual.enabledFlightTypes).toEqual(['private', 'aerotow']);
      expect(actual.loginForm).toBe('email');
      expect(actual.lockOnDateTime).toBe(true);
    });

    it('emits the aircraft category names the database rules accept', () => {
      expect(buildServerConfig('lszt', makeConf(), 'test').aircraftCategories)
        .toEqual(aircraftCategoriesData.map(({ name }) => name));
    });

    it('drops route fields other than name', () => {
      const actual = buildServerConfig('lszt', makeConf(), 'test');
      expect(actual.aerodrome.departureRoutes).toEqual([{ name: 'south' }, { name: 'matzingen' }]);
      expect(actual.aerodrome.arrivalRoutes).toEqual([{ name: 'north' }]);
    });

    it('drops runway fields other than name and type', () => {
      const conf = makeConf({
        aerodrome: makeAerodrome({ runways: [{ name: '06', type: 'G', length: 500 }] })
      });
      expect(buildServerConfig('lszt', conf, 'test').aerodrome.runways).toEqual([{ name: '06', type: 'G' }]);
    });

    it('orders runways like objectToArray(packinize(...)) beyond ten entries', () => {
      const runways = Array.from({ length: 12 }, (_, i) => ({ name: `R${i}`, type: 'A' }));
      const conf = makeConf({ aerodrome: makeAerodrome({ runways }) });
      const expected = objectToArray(unpackinize(projects.packinize({ runways }).runways));
      expect(buildServerConfig('lszt', conf, 'test').aerodrome.runways).toEqual(expected);
      expect(expected[2].name).toBe('R10');
    });

    it('does not mutate its input', () => {
      const conf = makeConf();
      const copy = JSON.parse(JSON.stringify(conf));
      buildServerConfig('lszt', conf, 'test');
      expect(conf).toEqual(copy);
    });
  });

  describe('validation', () => {
    const expectError = (conf, env, field) => {
      expect(() => buildServerConfig('lsxy', conf, env)).toThrow(
        expect.objectContaining({
          message: expect.stringMatching(new RegExp(`"lsxy".*"${env}".*${field}`))
        })
      );
    };

    it('rejects an unknown env name', () => {
      expectError(makeConf(), 'staging', 'env');
    });

    it('rejects a missing environment', () => {
      expectError(makeConf({}, { test: { firebaseProjectId: 'x' } }), 'production', 'environments\\.production');
    });

    it('rejects missing environments', () => {
      const { environments, ...conf } = makeConf();
      expectError(conf, 'test', 'environments\\.test');
    });

    it('rejects a lowercase ICAO', () => {
      expectError(makeConf({ aerodrome: makeAerodrome({ ICAO: 'lszt', runways: RUNWAYS }) }), 'test', 'aerodrome\\.ICAO');
    });

    it('rejects a missing aerodrome', () => {
      expectError(makeConf({ aerodrome: undefined }), 'test', 'aerodrome');
    });

    it('rejects runways given as a string', () => {
      expectError(makeConf({ aerodrome: makeAerodrome({ ICAO: 'LSZT', runways: '06,24' }) }), 'test', 'aerodrome\\.runways');
    });

    it('rejects empty runways', () => {
      expectError(makeConf({ aerodrome: makeAerodrome({ ICAO: 'LSZT', runways: [] }) }), 'test', 'aerodrome\\.runways');
    });

    it('rejects runways given as plain names', () => {
      expectError(makeConf({ aerodrome: makeAerodrome({ ICAO: 'LSZT', runways: ['06', '24'] }) }), 'test', 'aerodrome\\.runways');
    });

    it('rejects a runway without a name', () => {
      expectError(makeConf({ aerodrome: makeAerodrome({ ICAO: 'LSZT', runways: [{ name: '', type: 'G' }] }) }), 'test', 'aerodrome\\.runways');
    });

    it('rejects a runway with a non-string type', () => {
      expectError(makeConf({ aerodrome: makeAerodrome({ ICAO: 'LSZT', runways: [{ name: '06' }] }) }), 'test', 'aerodrome\\.runways');
    });

    it('rejects duplicate runway names', () => {
      const runways = [{ name: '06', type: 'G' }, { name: '06', type: 'A' }];
      expectError(makeConf({ aerodrome: makeAerodrome({ runways }) }), 'test', 'aerodrome\\.runways.*duplicate');
    });

    it('rejects a non-boolean memberManagement', () => {
      expectError(makeConf({ memberManagement: 'true' }), 'test', 'memberManagement');
    });

    it('rejects a non-boolean reportApiEnabled, also when set per environment', () => {
      expectError(makeConf({ reportApiEnabled: 1 }), 'test', 'reportApiEnabled');
      const conf = makeConf({}, {
        test: { firebaseProjectId: 'flightbox-test', reportApiEnabled: 'yes' },
        production: { firebaseProjectId: 'flightbox-prod' }
      });
      expectError(conf, 'test', 'reportApiEnabled');
      expect(buildServerConfig('lsxy', conf, 'production').reportApiEnabled).toBe(false);
    });

    it('rejects missing or malformed routes', () => {
      expectError(makeConf({ aerodrome: makeAerodrome({ departureRoutes: undefined }) }), 'test', 'aerodrome\\.departureRoutes');
      expectError(makeConf({ aerodrome: makeAerodrome({ arrivalRoutes: 'north' }) }), 'test', 'aerodrome\\.arrivalRoutes');
      expectError(makeConf({ aerodrome: makeAerodrome({ arrivalRoutes: ['north'] }) }), 'test', 'aerodrome\\.arrivalRoutes');
      expectError(makeConf({ aerodrome: makeAerodrome({ departureRoutes: [{ name: '' }] }) }), 'test', 'aerodrome\\.departureRoutes');
      const duplicate = [{ name: 'north' }, { name: 'north', label: 'Nord' }];
      expectError(makeConf({ aerodrome: makeAerodrome({ arrivalRoutes: duplicate }) }), 'test', 'aerodrome\\.arrivalRoutes.*duplicate');
    });

    it('rejects malformed enabledFlightTypes', () => {
      expectError(makeConf({ enabledFlightTypes: [] }), 'test', 'enabledFlightTypes');
      expectError(makeConf({ enabledFlightTypes: 'private' }), 'test', 'enabledFlightTypes');
      expectError(makeConf({ enabledFlightTypes: ['private', ''] }), 'test', 'enabledFlightTypes');
      expectError(makeConf({ enabledFlightTypes: ['private', 3] }), 'test', 'enabledFlightTypes');
    });

    it('rejects a malformed loginForm', () => {
      expectError(makeConf({ loginForm: '' }), 'test', 'loginForm');
      expectError(makeConf({ loginForm: true }), 'test', 'loginForm');
    });

    it('rejects a malformed centralLogin', () => {
      const centralLogin = {
        issuer: 'https://login.example.ch',
        jwksUri: 'https://login.example.ch/jwks',
        audience: 'flightbox-lsxy-test'
      };
      const inTest = value => makeConf({}, {
        test: { firebaseProjectId: 'flightbox-test', centralLogin: value },
        production: { firebaseProjectId: 'flightbox-prod' }
      });
      expectError(inTest('https://login.example.ch'), 'test', 'centralLogin');
      expectError(inTest({ ...centralLogin, issuer: 'http://login.example.ch' }), 'test', 'centralLogin');
      expectError(inTest({ ...centralLogin, audience: '' }), 'test', 'centralLogin');
      expectError(inTest({ issuer: centralLogin.issuer }), 'test', 'centralLogin');
    });

    it('rejects non-boolean lockOnDateTime and movementWritesViaApi', () => {
      expectError(makeConf({ lockOnDateTime: 'true' }), 'test', 'lockOnDateTime');
      expectError(makeConf({ movementWritesViaApi: 1 }), 'test', 'movementWritesViaApi');
      const conf = makeConf({}, {
        test: { firebaseProjectId: 'flightbox-test', movementWritesViaApi: 'yes' },
        production: { firebaseProjectId: 'flightbox-prod' }
      });
      expectError(conf, 'test', 'movementWritesViaApi');
      expect(buildServerConfig('lsxy', conf, 'production').movementWritesViaApi).toBe(false);
    });

    it.each(['enabledFlightTypes', 'loginForm', 'lockOnDateTime'])(
      'rejects %s set per environment (the database rules read the top level)',
      key => {
        const values = { enabledFlightTypes: ['private'], loginForm: 'email', lockOnDateTime: true };
        const conf = makeConf({}, {
          test: { firebaseProjectId: 'flightbox-test', [key]: values[key] },
          production: { firebaseProjectId: 'flightbox-prod' }
        });
        expectError(conf, 'test', `environments\\.test\\.${key}`);
        expect(() => buildServerConfig('lsxy', conf, 'production')).not.toThrow();
      }
    );

    describe('environment-level aerodrome with the movement API', () => {
      const withTestAerodrome = (aerodrome, flags = { movementWritesViaApi: true }) => makeConf({}, {
        test: { firebaseProjectId: 'flightbox-test', aerodrome, ...flags },
        production: { firebaseProjectId: 'flightbox-prod' }
      });

      it.each([
        ['ICAO', { ICAO: 'LSXX' }],
        ['a runway name', { runways: [{ name: '36', type: 'A' }] }],
        ['an additional runway', { runways: [...RUNWAYS, { name: '18', type: 'A' }] }],
        ['a departure route name', { departureRoutes: [{ name: 'west', label: 'West' }] }],
        ['the arrival routes', { arrivalRoutes: [] }]
      ])('rejects one that changes %s (the database rules read the top level)', (label, overrides) => {
        const conf = withTestAerodrome(makeAerodrome(overrides));
        expectError(conf, 'test', 'environments\\.test\\.aerodrome.*movement API');
        expect(() => buildServerConfig('lsxy', conf, 'production')).not.toThrow();
      });

      it('rejects it when the environment sets centralLogin (the API is offered)', () => {
        const centralLogin = { issuer: 'https://login.example.com', jwksUri: 'https://login.example.com/jwks', audience: 'flightbox-test' };
        const conf = withTestAerodrome(makeAerodrome({ ICAO: 'LSXX' }), { centralLogin });
        expectError(conf, 'test', 'environments\\.test\\.aerodrome.*movement API');
      });

      it('rejects it when the flag is set at the top level', () => {
        const conf = { ...withTestAerodrome(makeAerodrome({ ICAO: 'LSXX' }), {}), movementWritesViaApi: true };
        expectError(conf, 'test', 'environments\\.test\\.aerodrome');
      });

      it('accepts one that changes only what the movement rules do not read', () => {
        const conf = withTestAerodrome(makeAerodrome({
          name: 'Lommis Test',
          runways: [{ name: '24', type: 'A' }, { name: '06', type: 'A' }],
          departureRoutes: [...DEPARTURE_ROUTES].reverse().map(route => ({ ...route, label: 'X' }))
        }));
        const actual = buildServerConfig('lsxy', conf, 'test');
        expect(actual.movementWritesViaApi).toBe(true);
        expect(actual.aerodrome.runways).toEqual([{ name: '24', type: 'A' }, { name: '06', type: 'A' }]);
      });

      it('keeps the override working while the flag is off', () => {
        const conf = withTestAerodrome(makeAerodrome({ ICAO: 'LSXX' }), { reportApiEnabled: true });
        expect(buildServerConfig('lsxy', conf, 'test').aerodrome.ICAO).toBe('LSXX');
      });
    });

    it('rejects a missing firebaseProjectId', () => {
      expectError(makeConf({}, { test: {} }), 'test', 'firebaseProjectId');
      expectError(makeConf({}, { test: { firebaseProjectId: '' } }), 'test', 'firebaseProjectId');
    });
  });

  describe('movementDetection', () => {
    const conf = (block = detectionBlock()) => makeConf({ aerodrome: LSZE_AERODROME }, {
      test: { firebaseProjectId: 'lsxy-test', movementDetectionEnabled: true, movementDetection: block },
      production: { firebaseProjectId: 'lsxy-prod' }
    });

    const expectError = (config, field) => {
      expect(() => buildServerConfig('lsxy', config, 'test')).toThrow(
        expect.objectContaining({
          message: expect.stringMatching(new RegExp(`"lsxy".*"test".*${field}`))
        })
      );
    };

    const withBlock = change => {
      const block = detectionBlock();
      change(block);
      return conf(block);
    };

    it('emits the validated block in its input shape when the flag is on', () => {
      const actual = buildServerConfig('lsxy', conf(), 'test');
      expect(actual.movementDetectionEnabled).toBe(true);
      expect(actual.movementDetection).toStrictEqual(detectionBlock());
      expect(buildServerConfig('lsxy', conf(), 'production')).not.toHaveProperty('movementDetection');
      expect(buildServerConfig('lsxy', conf(), 'production').movementDetectionEnabled).toBe(false);
    });

    it('keeps optional registration lists absent and accepts the packinized empty object', () => {
      const actual = buildServerConfig('lsxy', withBlock(block => {
        delete block.gliders.selfLaunchRegistrations;
        block.gliders.towPlaneRegistrations = {};
      }), 'test').movementDetection;
      expect(actual.gliders).not.toHaveProperty('selfLaunchRegistrations');
      expect(actual.gliders.towPlaneRegistrations).toEqual([]);
    });

    it('validates a block that is present with the flag off and does not emit it', () => {
      const off = block => makeConf({ aerodrome: LSZE_AERODROME }, {
        test: { firebaseProjectId: 'lsxy-test', movementDetection: block },
        production: { firebaseProjectId: 'lsxy-prod', movementDetectionEnabled: false, movementDetection: block }
      });
      expect(buildServerConfig('lsxy', off(detectionBlock()), 'test')).not.toHaveProperty('movementDetection');
      expect(buildServerConfig('lsxy', off(detectionBlock()), 'production')).not.toHaveProperty('movementDetection');
      const broken = detectionBlock();
      broken.nearRadiusM = -1;
      expect(() => buildServerConfig('lsxy', off(broken), 'test')).toThrow(/movementDetection\.nearRadiusM/);
    });

    it('requires the block when the flag is on', () => {
      const config = makeConf({ aerodrome: LSZE_AERODROME }, {
        test: { firebaseProjectId: 'lsxy-test', movementDetectionEnabled: true },
        production: { firebaseProjectId: 'lsxy-prod' }
      });
      expectError(config, 'movementDetection is required when movementDetectionEnabled is true');
    });

    it('rejects a non-boolean flag', () => {
      const config = makeConf({ aerodrome: LSZE_AERODROME }, {
        test: { firebaseProjectId: 'lsxy-test', movementDetectionEnabled: 'true', movementDetection: detectionBlock() },
        production: { firebaseProjectId: 'lsxy-prod' }
      });
      expectError(config, 'movementDetectionEnabled');
    });

    it('exports the environment merge and the block builder', () => {
      const merged = mergeEnvironment('lsxy', conf(), 'test');
      expect(merged.movementDetectionEnabled).toBe(true);
      expect(buildMovementDetection('lsxy', 'test', merged)).toEqual(detectionBlock());
      expect(buildMovementDetection('lsxy', 'production', mergeEnvironment('lsxy', conf(), 'production')))
        .toBeUndefined();
    });

    const circuitBlock = () => ({
      axisDeg: 120,
      side: 'left',
      runwayHalfLengthM: 300,
      downwind: { minOffsetM: 350, maxOffsetM: 2000, maxAlongM: 3000, minAglFt: 450, maxAglFt: 1400 }
    });
    const withCircuit = change => b => {
      b.circuit = circuitBlock();
      change(b.circuit);
    };

    it('accepts an optional circuit block and emits it validated', () => {
      expect(buildServerConfig('lsxy', conf(), 'test').movementDetection).not.toHaveProperty('circuit');
      const actual = buildServerConfig('lsxy', withBlock(withCircuit(() => {})), 'test');
      expect(actual.movementDetection.circuit).toEqual(circuitBlock());
      const reversed = buildServerConfig('lsxy', withBlock(withCircuit(c => { c.axisDeg = 300; c.side = 'right'; })), 'test');
      expect(reversed.movementDetection.circuit).toMatchObject({ axisDeg: 300, side: 'right' });
    });

    it.each([
      ['an unknown key', c => { c.altitudeFt = 2300; }, 'movementDetection\\.circuit\\.altitudeFt is not a known key'],
      ['a missing downwind', c => { delete c.downwind; }, 'movementDetection\\.circuit\\.downwind is required'],
      ['an unknown side', c => { c.side = 'south'; }, 'movementDetection\\.circuit\\.side must be one of left, right'],
      ['an axis of 360', c => { c.axisDeg = 360; }, 'movementDetection\\.circuit\\.axisDeg'],
      ['an axis without runways', c => { c.axisDeg = 30; }, 'movementDetection\\.circuit\\.axisDeg needs a runway heading within 30 degrees of 30'],
      ['a half length of 0', c => { c.runwayHalfLengthM = 0; }, 'movementDetection\\.circuit\\.runwayHalfLengthM'],
      ['an inverted offset band', c => { c.downwind.maxOffsetM = 300; }, 'movementDetection\\.circuit\\.downwind\\.maxOffsetM'],
      ['an inverted height band', c => { c.downwind.maxAglFt = 450; }, 'movementDetection\\.circuit\\.downwind\\.maxAglFt'],
      ['an unknown downwind key', c => { c.downwind.altFt = 1; }, 'movementDetection\\.circuit\\.downwind\\.altFt is not a known key'],
    ])('rejects a circuit with %s', (name, change, field) => {
      expectError(withBlock(withCircuit(change)), field);
    });

    it('allows a sector that wraps through 0, a full circle and gaps between sectors', () => {
      const wrapped = buildServerConfig('lsxy', withBlock(block => {
        block.departureSectors = [{ name: 'N', fromDeg: 350, toDeg: 10 }, { name: 'W', fromDeg: 200, toDeg: 350 }];
      }), 'test');
      expect(wrapped.movementDetection.departureSectors).toHaveLength(2);
      const full = buildServerConfig('lsxy', withBlock(block => {
        block.arrivalSectors = [{ name: 'N', fromDeg: 0, toDeg: 360 }];
      }), 'test');
      expect(full.movementDetection.arrivalSectors).toEqual([{ name: 'N', fromDeg: 0, toDeg: 360 }]);
      expect(buildServerConfig('lsxy', withBlock(block => { block.departureSectors = []; }), 'test')
        .movementDetection.departureSectors).toEqual([]);
    });

    // Departures and arrivals have their own routes, so their own sectors.
    it('takes departure sectors from the departure routes, arrival sectors from the arrival routes', () => {
      const actual = buildServerConfig('lsxy', withBlock(block => {
        block.departureSectors = [{ name: 'S', fromDeg: 135, toDeg: 225 }, { name: 'W', fromDeg: 225, toDeg: 315 }];
        block.arrivalSectors = [{ name: 'N', fromDeg: 315, toDeg: 45 }, { name: 'O', fromDeg: 45, toDeg: 135 }];
      }), 'test');
      expect(actual.movementDetection.departureSectors.map(sector => sector.name)).toEqual(['S', 'W']);
      expect(actual.movementDetection.arrivalSectors.map(sector => sector.name)).toEqual(['N', 'O']);
      expect(actual.movementDetection).not.toHaveProperty('sectors');
    });

    it.each([
      ['an unknown top-level key', b => { b.nearRadius = 1500; }, 'movementDetection\\.nearRadius is not a known key'],
      ['an unknown nested key', b => { b.adsb.box.minAlt = 0; }, 'movementDetection\\.adsb\\.box\\.minAlt is not a known key'],
      ['a missing key', b => { delete b.sectorRingM; }, 'movementDetection\\.sectorRingM is required'],
      ['a timeZone other than Zurich', b => { b.timeZone = 'Europe/Berlin'; }, 'movementDetection\\.timeZone'],
      ['a non-object sub-block', b => { b.adsb = null; }, 'movementDetection\\.adsb must be an object'],
      ['a radius of 0', b => { b.nearRadiusM = 0; }, 'movementDetection\\.nearRadiusM'],
      ['touchAndGoMaxAglFt above lowAglFt', b => { b.touchAndGoMaxAglFt = 351; }, 'movementDetection\\.touchAndGoMaxAglFt'],
      ['a fractional runwayTrack.points', b => { b.runwayTrack.points = 1.5; }, 'movementDetection\\.runwayTrack\\.points'],
      ['no runways', b => { b.runways = []; }, 'movementDetection\\.runways must be a non-empty array'],
      ['a runway name not in the aerodrome', b => { b.runways[1].name = '31'; }, 'movementDetection\\.runways\\[1\\]\\.name must be a runway name'],
      ['a duplicate runway', b => { b.runways[1].name = '12'; }, 'movementDetection\\.runways\\[1\\]\\.name is a duplicate'],
      ['a heading of 360', b => { b.runways[0].headingDeg = 360; }, 'movementDetection\\.runways\\[0\\]\\.headingDeg'],
      ['sectorRingM not beyond nearRadiusM', b => { b.sectorRingM = 1500; }, 'movementDetection\\.sectorRingM'],
      ['the former single sector list', b => { b.sectors = b.departureSectors; }, 'movementDetection\\.sectors is not a known key'],
      ['no arrival sectors', b => { delete b.arrivalSectors; }, 'movementDetection\\.arrivalSectors is required'],
      ['a sector name that is no route', b => { b.departureSectors[0].name = 'X'; }, 'movementDetection\\.departureSectors\\[0\\]\\.name must be a route name of aerodrome\\.departureRoutes: "X"'],
      ['an arrival sector that is a departure route only', b => { b.arrivalSectors[0].name = 'S'; }, 'movementDetection\\.arrivalSectors\\[0\\]\\.name must be a route name of aerodrome\\.arrivalRoutes'],
      ['a duplicate sector name', b => { b.departureSectors[1] = { name: 'W', fromDeg: 0, toDeg: 10 }; }, 'movementDetection\\.departureSectors\\[1\\]\\.name is a duplicate'],
      ['overlapping sectors', b => { b.arrivalSectors[1].fromDeg = 320; }, 'movementDetection\\.arrivalSectors\\[1\\] overlaps sector "W" at 320'],
      ['overlapping sectors through 0', b => { b.departureSectors[2].fromDeg = 30; }, 'movementDetection\\.departureSectors\\[2\\] overlaps sector "N" at 30'],
      ['an empty sector', b => { b.departureSectors[0].toDeg = 270; }, 'movementDetection\\.departureSectors\\[0\\]\\.toDeg must differ'],
      ['a fractional sector degree', b => { b.arrivalSectors[0].fromDeg = 270.5; }, 'movementDetection\\.arrivalSectors\\[0\\]\\.fromDeg'],
      ['a sector ending at 0', b => { b.departureSectors[0].toDeg = 0; }, 'movementDetection\\.departureSectors\\[0\\]\\.toDeg'],
      ['a box without the reference point', b => { b.adsb.box.maxLon = 9.48; }, 'movementDetection\\.adsb\\.box must contain the referencePoint'],
      ['an inverted box', b => { b.adsb.box.minLat = 47.1; }, 'movementDetection\\.adsb\\.box\\.maxLat'],
      ['a non-boolean adsb.enabled', b => { b.adsb.enabled = 'yes'; }, 'movementDetection\\.adsb\\.enabled'],
      ['a lowercase airfield code', b => { b.ogn.airfieldCode = 'lsze'; }, 'movementDetection\\.ogn\\.airfieldCode'],
      ['ogn.maxAgeH above 24', b => { b.ogn.maxAgeH = 25; }, 'movementDetection\\.ogn\\.maxAgeH'],
      ['a negative tolerance', b => { b.matching.timeToleranceMin = -1; }, 'movementDetection\\.matching\\.timeToleranceMin'],
      ['an unknown glider expectation', b => { b.gliders.untowed = 'maybe'; }, 'movementDetection\\.gliders\\.untowed'],
      ['an unknown tow plane mode', b => { b.gliders.towPlanes = 'count'; }, 'movementDetection\\.gliders\\.towPlanes'],
      ['a tow plane registration with a dash', b => { b.gliders.towPlaneRegistrations = ['HB-TST']; }, 'movementDetection\\.gliders\\.towPlaneRegistrations\\[0\\]'],
      ['tow plane registrations given as a string', b => { b.gliders.towPlaneRegistrations = 'HBTST1'; }, 'movementDetection\\.gliders\\.towPlaneRegistrations must be an array'],
      ['a duplicate self-launch registration', b => { b.gliders.selfLaunchRegistrations = ['HBTST1', 'HBTST1']; }, 'movementDetection\\.gliders\\.selfLaunchRegistrations\\[1\\]'],
      ['an unknown not-expected category', b => { b.notExpectedCategories = ['glider_towed']; }, 'movementDetection\\.notExpectedCategories\\[0\\]'],
      ['retentionDays above 400', b => { b.retentionDays = 401; }, 'movementDetection\\.retentionDays'],
      ['ognRetentionDays above retentionDays', b => { b.ognRetentionDays = 91; }, 'movementDetection\\.ognRetentionDays'],
      ['ognRetentionDays 0', b => { b.ognRetentionDays = 0; }, 'movementDetection\\.ognRetentionDays'],
    ])('rejects %s', (name, change, field) => {
      expectError(withBlock(change), field);
    });
  });

  describe('main', () => {
    let dir;
    let consoleError;

    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'server-config-'));
      consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
      consoleError.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it('writes the config of a project and environment as JSON', () => {
      const out = path.join(dir, 'config.json');
      expect(main(['lsze', 'production', out])).toBe(0);
      expect(JSON.parse(fs.readFileSync(out, 'utf8'))).toEqual(buildServerConfigFor('lsze', 'production'));
    });

    it('fails without writing for an invalid config', () => {
      const out = path.join(dir, 'config.json');
      expect(main(['lsze', 'staging', out])).toBe(1);
      expect(fs.existsSync(out)).toBe(false);
      expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('env must be one of'));
    });

    it('checks the Firebase project when one is expected', () => {
      const out = path.join(dir, 'config.json');
      expect(main(['lsze', 'test', out, 'lsze-test'])).toBe(0);
      fs.rmSync(out);
      expect(main(['lsze', 'test', out, 'lsze-prod'])).toBe(1);
      expect(fs.existsSync(out)).toBe(false);
      expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('"lsze-test", not "lsze-prod"'));
    });

    it('prints the usage for missing arguments', () => {
      expect(main(['lsze', 'test'])).toBe(1);
      expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('Usage'));
    });
  });
});
