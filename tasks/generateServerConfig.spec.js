const fs = require('fs');
const path = require('path');
const projects = require('../projects');
const objectToArray = require('../src/util/objectToArray').default;
const os = require('os');
const aircraftCategoriesData = require('../src/util/aircraftCategoriesData');
const defaultConf = require('../projects/default.json');
const { appConfigOf } = require('../functions/pilotApp/domain/appConfig');
const {
  buildServerConfig,
  buildServerConfigFor,
  buildMovementDetection,
  mergeEnvironment,
  main,
  buildCentralSignIn,
  buildCentralLoginOnly,
  buildFirebaseAuth,
  CENTRAL_SIGN_IN_PATH
} = require('./generateServerConfig');

const PROJECTS_DIR = path.resolve(__dirname, '../projects');

// Every tenant project file, enumerated so a new tenant is covered as well.
const PROJECT_NAMES = fs.readdirSync(PROJECTS_DIR)
  .filter(file => file.endsWith('.json') && file !== 'default.json')
  .map(file => file.replace(/\.json$/, ''))
  .sort();

// The project of the session run of Cypress (FA6): session mode
// (firebaseAuth: false) on the emulators, with a central login of reserved
// host names that is never reached (test/cypressSessionsProject.spec.js).
const SESSION_RUN = 'cypress-sessions';
const RESERVED_HOST = /(^|\.)(invalid|test|example|localhost)$/;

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
  return loadWebpackClientConf(project, env, () => {});
}

// The same for a synthetic project: webpack.config.js loads `conf` (with
// the defaults, as projects.load does) as the project's file.
function loadClientConfOf(project, conf, env) {
  return loadWebpackClientConf(project, env, () => {
    jest.doMock('../projects', () => {
      const actual = jest.requireActual('../projects');
      return { ...actual, load: () => ({ ...defaultConf, ...conf }) };
    });
  });
}

function loadWebpackClientConf(project, env, mockProjects) {
  const saved = {
    npm_config_project: process.env.npm_config_project,
    ENV: process.env.ENV
  };
  process.env.npm_config_project = project;
  process.env.ENV = env;
  try {
    let webpackConfig;
    jest.isolateModules(() => {
      mockProjects();
      webpackConfig = require('../webpack.config.js');
    });
    const definePlugin = webpackConfig.plugins.find(plugin => plugin.definitions && plugin.definitions.__CONF__);
    return unpackinize(definePlugin.definitions.__CONF__);
  } finally {
    jest.dontMock('../projects');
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
  name: 'Testflugplatz',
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

  // The access token part of the client's centralLogin (without the web
  // client of the silent sign-in).
  const centralLoginOf = ({ issuer, jwksUri, audience }) => ({ issuer, jwksUri, audience });

  // The fee tables the wizard gets (webpack.config.js __LANDING_FEES__ and
  // __GO_AROUND_FEES__: those of the top-level aerodrome).
  const wizardFeeTables = project => {
    const { landingFees, goAroundFees } = projects.load(project).aerodrome;
    const tables = { ...(landingFees ? { landingFees } : {}), ...(goAroundFees ? { goAroundFees } : {}) };
    return Object.keys(tables).length > 0 ? { feeTables: tables } : {};
  };

  // One check per project/env: the whole output (keys included, hence
  // toStrictEqual) must equal what the client reads from __CONF__.
  it.each(CASES)('%s / %s matches the client __CONF__ built by webpack.config.js', (project, env) => {
    const client = loadClientConf(project, env);
    const actual = buildServerConfigFor(project, env);
    const detection = client.movementDetection;

    const expected = {
      project,
      env,
      firebaseProjectId: client.firebaseProjectId,
      reportApiEnabled: client.reportApiEnabled === true,
      memberManagement: client.memberManagement === true,
      movementDetectionEnabled: client.movementDetectionEnabled === true,
      lockOnDateTime: client.lockOnDateTime === true,
      loginForm: client.loginForm,
      maskContactInformation: client.maskContactInformation === true,
      // In the configured order: the index-keyed object by its keys as numbers
      enabledFlightTypes: Object.values(client.enabledFlightTypes),
      aircraftCategories: aircraftCategoriesData.map(({ name }) => name),
      aerodrome: {
        ICAO: client.aerodrome.ICAO,
        name: client.aerodrome.name,
        timeZone: client.aerodrome.timeZone || (detection ? detection.timeZone : 'Europe/Zurich'),
        referencePoint: client.aerodrome.referencePoint || (detection ? detection.referencePoint : null),
        runways: objectToArray(client.aerodrome.runways).map(({ name, type }) => ({ name, type })),
        departureRoutes: objectToArray(client.aerodrome.departureRoutes).map(({ name, label }) => ({ name, label })),
        arrivalRoutes: objectToArray(client.aerodrome.arrivalRoutes).map(({ name, label }) => ({ name, label })),
        noRunwayIfHelicopter: client.aerodrome.noRunwayIfHelicopter === true
      },
      paymentMethods: objectToArray(client.paymentMethods).map(method => (typeof method === 'string'
        ? { name: method }
        : { name: method.name, 
            ...(method.authCondition ? { authCondition: method.authCondition } : {}),
            ...(method.paymentMethodTypes ? { paymentMethodTypes: objectToArray(method.paymentMethodTypes) } : {}) })),
      homebasePayment: client.homebasePayment === true,
      themeColor: client.themeColor === undefined ? null : client.themeColor,
      appUrl: client.appUrl || `https://${client.firebaseProjectId}.web.app`,
      departureCommitRequirements: objectToArray(client.departureCommitRequirements)
        .map(({ de, en }) => (en === undefined ? { de } : { de, en })),
      // Absent means on; always a boolean for the functions.
      firebaseAuth: client.firebaseAuth !== false,
      ...wizardFeeTables(project),
      ...(client.centralLogin ? { centralLogin: centralLoginOf(client.centralLogin) } : {}),
      ...(client.centralLogin && client.centralLogin.webClientId ? {
        centralSignIn: {
          issuer: client.centralLogin.issuer,
          jwksUri: client.centralLogin.jwksUri,
          clientId: client.centralLogin.webClientId,
          redirectUri: `${client.appUrl || `https://${client.firebaseProjectId}.web.app`}/central-sign-in`,
          ...(client.centralLogin.profileUrl ? { profileUrl: client.centralLogin.profileUrl } : {})
        }
      } : {})
    };
    if (client.movementDetectionEnabled === true) {
      expected.movementDetection = unpackArrays(client.movementDetection);
    }
    expect(actual).toStrictEqual(expected);
  });

  // The settings that decide who may read and write which movement are one
  // per project (TOP_LEVEL_ONLY in generateServerConfig.js): the config of
  // every env has the top-level values.
  it.each(CASES)('%s / %s has the top-level movement settings of the project', (project, env) => {
    const topLevelConf = projects.load(project);
    const actual = buildServerConfigFor(project, env);

    expect(actual.loginForm).toBe(topLevelConf.loginForm);
    expect(actual.lockOnDateTime).toBe(topLevelConf.lockOnDateTime === true);
    // Same set; the order is the client's (objectToArray), the domain ignores it.
    expect([...actual.enabledFlightTypes].sort()).toEqual([...topLevelConf.enabledFlightTypes].sort());
    expect(actual.aerodrome.ICAO).toBe(topLevelConf.aerodrome.ICAO);
    expect(actual.aerodrome.runways.map(({ name }) => name).sort())
      .toEqual(topLevelConf.aerodrome.runways.map(({ name }) => name).sort());
    expect(actual.aerodrome.departureRoutes.map(({ name }) => name).sort())
      .toEqual(topLevelConf.aerodrome.departureRoutes.map(({ name }) => name).sort());
    expect(actual.aerodrome.arrivalRoutes.map(({ name }) => name).sort())
      .toEqual(topLevelConf.aerodrome.arrivalRoutes.map(({ name }) => name).sort());
  });

  // cypress-testing-api only builds the Cypress run of the movement specs
  // with the flag (same Firebase project as cypress-testing).
  // Test with the dev environment of the pilot app, production with its
  // production; each instance under its own audience.
  // With the pilot app: lspl in test and production, lsze, lszm, lszo and
  // lszt in test only.
  const CENTRAL_LOGIN = {
    test: ['lsze', 'lszm', 'lspl', 'lszo', 'lszt'],
    // The other aerodromes follow one after the other
    production: ['lspl'],
  };

  it('accepts central login tokens where the pilot app is connected', () => {
    const LOGINS = {
      test: { issuer: 'https://app.dev.flightbox.aero', jwksUri: 'https://app.dev.flightbox.aero/oidc/jwks' },
      production: { issuer: 'https://app.flightbox.aero', jwksUri: 'https://app.flightbox.aero/oidc/jwks' }
    };
    CASES.forEach(([project, env]) => {
      const { centralLogin } = buildServerConfigFor(project, env);
      if (project === SESSION_RUN) {
        expect(new URL(centralLogin.issuer).hostname).toMatch(RESERVED_HOST);
      } else if (CENTRAL_LOGIN[env].includes(project)) {
        const audience = `flightbox-${project}-${env === 'production' ? 'prod' : 'test'}`;
        expect(centralLogin).toEqual({ ...LOGINS[env], audience });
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

  it('has no movementWritesViaApi in any generated config (the app writes through the API everywhere)', () => {
    CASES.forEach(([project, env]) => {
      expect(buildServerConfigFor(project, env)).not.toHaveProperty('movementWritesViaApi');
    });
  });

  // The movement list masks the contact data of other pilots where the
  // client did (shared access: lspv and the Firebase Cypress runs).
  it('masks contact information on lspv and the Firebase Cypress runs only', () => {
    // The session run leaves masking off like lspl, the instance meant
    // for session mode (projects/cypress-sessions.json)
    const masked = ['lspv', 'cypress-testing', 'cypress-testing-api'];
    CASES.forEach(([project, env]) => {
      expect([project, env, buildServerConfigFor(project, env).maskContactInformation])
        .toEqual([project, env, masked.includes(project)]);
    });
  });

  it('places maskContactInformation right after loginForm', () => {
    CASES.forEach(([project, env]) => {
      const keys = Object.keys(buildServerConfigFor(project, env));
      expect(keys.indexOf('maskContactInformation')).toBe(keys.indexOf('loginForm') + 1);
    });
  });

  // Both airstat variants (with and without MEMBERNR) must be representable.
  it('has at least one tenant with memberManagement', () => {
    const withMembers = CASES
      .map(([project, env]) => buildServerConfigFor(project, env))
      .filter(conf => conf.memberManagement);
    expect(withMembers.length).toBeGreaterThan(0);
  });

  // GET /app/config (functions/pilotApp) as the pilot app gets it, built
  // from the real project files.
  describe('the pilot app configuration', () => {
    const AIRCRAFT_CATEGORIES = aircraftCategoriesData.map(({ name }) => name);
    const LSZE_LSZM_FLIGHT_TYPES = [
      'private', 'instruction', 'aerotow', 'glider_private_aerotow', 'glider_private_winch', 'glider_private_self',
      'glider_instruction_aerotow', 'glider_instruction_winch', 'glider_instruction_self', 'military'
    ];
    const ROUTES = names => names.map(([name, label]) => ({ name, label }));
    const LSZE = {
      version: 1,
      icao: 'LSZE',
      name: 'Bad Ragaz',
      timeZone: 'Europe/Zurich',
      location: { lat: 47.0137, lon: 9.4845 },
      themeColor: '#063155',
      runways: [{ name: '12', surface: 'A' }, { name: '30', surface: 'A' }],
      noRunwayIfHelicopter: true,
      departureRoutes: ROUTES([['N', 'Nord'], ['O', 'Ost'], ['W', 'West']]),
      arrivalRoutes: ROUTES([['N', 'Nord'], ['O', 'Ost'], ['W', 'West']]),
      // In the configured order: sar is the 11th
      flightTypes: [...LSZE_LSZM_FLIGHT_TYPES, 'sar'],
      aircraftCategories: AIRCRAFT_CATEGORIES,
      paymentMethods: [
        { name: 'checkout', authCondition: 'notKiosk' },
        { name: 'card_external', authCondition: 'kiosk' },
        'invoice'
      ],
      departureCommitRequirements: defaultConf.departureCommitRequirements
    };
    const LSZM = {
      version: 1,
      icao: 'LSZM',
      name: 'Mollis',
      timeZone: 'Europe/Zurich',
      // AIP: 47°04'43"N 009°03'54"E
      location: { lat: 47.0786, lon: 9.065 },
      themeColor: '#324158',
      runways: [{ name: '01', surface: 'A' }, { name: '19', surface: 'A' }],
      noRunwayIfHelicopter: true,
      departureRoutes: ROUTES([['N', 'Nord'], ['O', 'Ost'], ['S', 'Süd'], ['W', 'West']]),
      arrivalRoutes: ROUTES([['N', 'Nord'], ['O', 'Ost'], ['S', 'Süd'], ['W', 'West']]),
      flightTypes: LSZE_LSZM_FLIGHT_TYPES,
      aircraftCategories: AIRCRAFT_CATEGORIES,
      paymentMethods: ['checkout', 'invoice'],
      departureCommitRequirements: defaultConf.departureCommitRequirements
    };

    it.each([
      ['lsze', 'test', { ...LSZE, appUrl: 'https://lsze-test.web.app', centralLogin: { audience: 'flightbox-lsze-test', profileSync: true, signIn: true, profileToken: true }, privacyPolicyUrl: null, aerodromeStatus: false, ppr: null }],
      ['lszm', 'test', { ...LSZM, appUrl: 'https://lszm-test.web.app', centralLogin: { audience: 'flightbox-lszm-test', profileSync: true, signIn: true, profileToken: true }, privacyPolicyUrl: null, aerodromeStatus: false, ppr: null }],
      ['lsze', 'production', { ...LSZE, appUrl: 'https://lsze.flightbox.aero', centralLogin: null, privacyPolicyUrl: null, aerodromeStatus: false, ppr: null }],
      ['lszm', 'production', { ...LSZM, appUrl: 'https://lszm.flightbox.aero', centralLogin: null, privacyPolicyUrl: null, aerodromeStatus: false, ppr: null }]
    ])('is the expected one for %s / %s', (project, env, expected) => {
      expect(appConfigOf(buildServerConfigFor(project, env))).toStrictEqual(expected);
    });

    it('takes the default commit requirements, which have German and English texts', () => {
      expect(defaultConf.departureCommitRequirements).toHaveLength(5);
      defaultConf.departureCommitRequirements.forEach(requirement => {
        expect(Object.keys(requirement)).toEqual(['de', 'en']);
      });
    });

    // The aerodrome's own point (AIP), the one of the movement detection on lsze.
    it('places lsze and lszm at their aerodrome reference point', () => {
      const lsze = projects.load('lsze');
      expect(lsze.aerodrome.referencePoint).toEqual(lsze.movementDetection.referencePoint);
      expect(projects.load('lszm').aerodrome.referencePoint).toEqual({ lat: 47.0786, lon: 9.065 });
    });

    it.each(CASES)('%s / %s gives the pilot app no secret and nothing personal', (project, env) => {
      const conf = projects.load(project);
      const merged = { ...conf, ...conf.environments[env] };
      const serverConfig = buildServerConfigFor(project, env);
      const appConfig = appConfigOf(serverConfig);
      const json = JSON.stringify(appConfig);

      expect(Object.keys(appConfig)).toEqual([
        'version', 'icao', 'name', 'timeZone', 'location', 'themeColor', 'appUrl', 'runways',
        'noRunwayIfHelicopter', 'departureRoutes', 'arrivalRoutes', 'flightTypes', 'aircraftCategories',
        'paymentMethods', 'departureCommitRequirements', 'centralLogin', 'privacyPolicyUrl', 'aerodromeStatus', 'ppr'
      ]);
      [merged.firebaseApiKey, merged.firebaseDatabaseUrl].filter(Boolean).forEach(secret => {
        expect(JSON.stringify(serverConfig)).not.toContain(secret);
        expect(json).not.toContain(secret);
      });
      expect(json).not.toMatch(/issuer|jwksUri|landingFees|styles/);
      expect(appConfig.themeColor === null || /^#[0-9a-fA-F]{6}$/.test(appConfig.themeColor)).toBe(true);
      expect(appConfig.appUrl).toMatch(/^https:\/\/[a-z0-9.-]+$/);
    });
  });

  describe('fee tables', () => {
    const TABLE = {
      instruction: { club: [{ mtowMin: 0, mtowMax: 750, fee: 11 }, { mtowMin: 751, fee: 15 }] },
      default: { default: [{ billingProduct: 'prod_x', mtowMin: 0, fee: 20 }] }
    };

    it('hands the top-level fee tables to the server, as the wizard gets them', () => {
      const conf = makeConf({ aerodrome: makeAerodrome({ landingFees: TABLE, goAroundFees: TABLE }) });
      expect(buildServerConfig('lszt', conf, 'test').feeTables).toEqual({ landingFees: TABLE, goAroundFees: TABLE });
      const landingOnly = makeConf({ aerodrome: makeAerodrome({ landingFees: TABLE }) });
      expect(buildServerConfig('lszt', landingOnly, 'test').feeTables).toEqual({ landingFees: TABLE });
      expect('feeTables' in buildServerConfig('lszt', makeConf(), 'test')).toBe(false);
    });

    it('has those of lszt and lspv, the projects with fee tables', () => {
      CASES.forEach(([project, env]) => {
        const { feeTables } = buildServerConfigFor(project, env);
        expect(feeTables !== undefined).toBe(['lszt', 'lspv'].includes(project));
      });
    });

    it.each([
      ['not an object', []],
      ['empty', {}],
      ['a flight type without origins', { default: {} }],
      ['an origin without weight bands', { default: { default: [] } }],
      ['a band without fee', { default: { default: [{ mtowMin: 0 }] } }],
      ['a negative fee', { default: { default: [{ fee: -1 }] } }],
      ['a fee that is no number', { default: { default: [{ fee: '20' }] } }],
      ['an unknown key', { default: { default: [{ fee: 20, vat: 8.1 }] } }],
      ['a negative weight', { default: { default: [{ fee: 20, mtowMax: -1 }] } }],
      ['an empty billing product', { default: { default: [{ fee: 20, billingProduct: '' }] } }],
    ])('rejects a table with %s', (problem, table) => {
      const conf = makeConf({ aerodrome: makeAerodrome({ landingFees: table }) });
      expect(() => buildServerConfig('lszt', conf, 'test')).toThrow(/"lszt".*"test".*aerodrome\.landingFees/);
    });
  });

  describe('merge', () => {
    describe('online payments limited to some payment methods', () => {
      const methodsOf = paymentMethods => buildServerConfig('lszt', makeConf({ paymentMethods }), 'test').paymentMethods;

      it('takes several over, for the kiosk and for everyone else', () => {
        const paymentMethods = [
          { name: 'checkout', authCondition: 'notKiosk' },
          { name: 'checkout', authCondition: 'kiosk', paymentMethodTypes: ['twint'] },
          { name: 'checkout', authCondition: 'kiosk', paymentMethodTypes: ['paypal', 'card'] },
          { name: 'cash' }
        ];
        expect(methodsOf(paymentMethods)).toEqual(paymentMethods);
      });

      it.each([
        ['no list', { name: 'checkout', paymentMethodTypes: 'twint' }],
        ['an empty list', { name: 'checkout', paymentMethodTypes: [] }],
        ['a type twice', { name: 'checkout', paymentMethodTypes: ['twint', 'twint'] }],
        ['a type that is no name', { name: 'checkout', paymentMethodTypes: ['TWINT'] }],
        ['a type that is no string', { name: 'checkout', paymentMethodTypes: [1] }],
        ['another method than checkout', { name: 'card', paymentMethodTypes: ['twint'] }]
      ])('refuses %s', (label, method) => {
        expect(() => methodsOf([method])).toThrow(/"lszt".*"test".*paymentMethods.*invalid paymentMethodTypes/);
      });

      it.each([
        ['a method', ['cash', 'cash']],
        ['a method for the kiosk and for everyone', ['checkout', { name: 'checkout', authCondition: 'kiosk' }]],
        ['the same limit', [{ name: 'checkout', paymentMethodTypes: ['a', 'b'] }, { name: 'checkout', paymentMethodTypes: ['b', 'a'] }]]
      ])('refuses to offer %s twice', (label, paymentMethods) => {
        expect(() => methodsOf(paymentMethods)).toThrow(/"lszt".*"test".*paymentMethods.*offers a method twice/);
      });
    });

    it('lets an environment override reportApiEnabled', () => {
      const conf = makeConf({ reportApiEnabled: false }, {
        test: { firebaseProjectId: 'flightbox-test', reportApiEnabled: true },
        production: { firebaseProjectId: 'flightbox-prod' }
      });
      expect(buildServerConfig('lszt', conf, 'test').reportApiEnabled).toBe(true);
      expect(buildServerConfig('lszt', conf, 'production').reportApiEnabled).toBe(false);
    });

    // The environment's aerodrome keeps ICAO, runway and route names (the
    // movement API checks them, one set per project); everything else comes
    // from it as a whole.
    it('replaces the whole aerodrome when an environment defines one', () => {
      const conf = makeConf({}, {
        test: {
          firebaseProjectId: 'flightbox-test',
          aerodrome: {
            ICAO: 'LSZT',
            name: 'Testflugplatz',
            runways: [{ name: '24', type: 'A' }, { name: '06', type: 'A' }],
            departureRoutes: [
              { name: 'matzingen', label: 'Matzingen Test' },
              { name: 'south', label: 'Süd Test' }
            ],
            arrivalRoutes: [{ name: 'north', label: 'Nord Test' }],
            noRunwayIfHelicopter: true
          }
        },
        production: { firebaseProjectId: 'flightbox-prod' }
      });
      expect(buildServerConfig('lszt', conf, 'test').aerodrome).toEqual({
        ICAO: 'LSZT',
        name: 'Testflugplatz',
        timeZone: 'Europe/Zurich',
        referencePoint: null,
        runways: [{ name: '24', type: 'A' }, { name: '06', type: 'A' }],
        departureRoutes: [
          { name: 'matzingen', label: 'Matzingen Test' },
          { name: 'south', label: 'Süd Test' }
        ],
        arrivalRoutes: [{ name: 'north', label: 'Nord Test' }],
        noRunwayIfHelicopter: true
      });
      expect(buildServerConfig('lszt', conf, 'production').aerodrome).toEqual({
        ICAO: 'LSZT',
        name: 'Lommis',
        timeZone: 'Europe/Zurich',
        referencePoint: null,
        runways: RUNWAYS,
        departureRoutes: DEPARTURE_ROUTES,
        arrivalRoutes: ARRIVAL_ROUTES,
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

    describe('the silent sign-in (centralLogin.webClientId)', () => {
      const centralLogin = {
        issuer: 'https://login.example.ch',
        jwksUri: 'https://login.example.ch/oidc/jwks',
        audience: 'flightbox-lsxy-test',
        webClientId: 'flightbox-web-lsxy-test'
      };
      const withTest = (test, overrides = {}) => makeConf({ loginForm: 'email', ...overrides }, {
        test: { firebaseProjectId: 'flightbox-test', ...test },
        production: { firebaseProjectId: 'flightbox-prod' }
      });

      it('gives the client and <appUrl>/central-sign-in, apart from the token part', () => {
        const actual = buildServerConfig('lsxy', withTest({ centralLogin }), 'test');
        expect(actual.centralSignIn).toEqual({
          issuer: 'https://login.example.ch',
          jwksUri: 'https://login.example.ch/oidc/jwks',
          clientId: 'flightbox-web-lsxy-test',
          redirectUri: 'https://flightbox-test.web.app/central-sign-in'
        });
        expect(actual.centralLogin).toEqual({
          issuer: 'https://login.example.ch',
          jwksUri: 'https://login.example.ch/oidc/jwks',
          audience: 'flightbox-lsxy-test'
        });
        expect(buildServerConfig('lsxy', withTest({ centralLogin }), 'production')).not.toHaveProperty('centralSignIn');
        const { webClientId, ...withoutClient } = centralLogin;
        expect(buildServerConfig('lsxy', withTest({ centralLogin: withoutClient }), 'test')).not.toHaveProperty('centralSignIn');
      });

      it('passes on where the pilot app answers the profile', () => {
        const profileUrl = 'https://login.example.ch/flightbox/profile';
        const conf = withTest({ centralLogin: { ...centralLogin, profileUrl } });
        expect(buildServerConfig('lsxy', conf, 'test').centralSignIn.profileUrl).toBe(profileUrl);
        expect(buildServerConfig('lsxy', conf, 'test').centralLogin).not.toHaveProperty('profileUrl');
        const { webClientId, ...withoutClient } = centralLogin;
        expect(() => buildServerConfig('lsxy', withTest({ centralLogin: { ...withoutClient, profileUrl } }), 'test'))
          .toThrow(/"lsxy".*"test".*centralLogin.*profileUrl needs webClientId/);
      });

      it('returns to the configured appUrl', () => {
        const conf = withTest({ centralLogin, appUrl: 'https://lsxy.flightbox.aero' });
        expect(buildServerConfig('lsxy', conf, 'test').centralSignIn.redirectUri).toBe('https://lsxy.flightbox.aero/central-sign-in');
      });

      it('is the same for the web app build (webpack.config.js)', () => {
        const conf = withTest({ centralLogin });
        const { environments, ...rest } = conf;
        expect(buildCentralSignIn('lsxy', 'test', { ...rest, ...environments.test }))
          .toEqual(buildServerConfig('lsxy', conf, 'test').centralSignIn);
        expect(buildCentralSignIn('lsxy', 'production', { ...rest, ...environments.production })).toBeNull();
      });

      it('needs personal logins and a well-formed client id', () => {
        expect(() => buildServerConfig('lsxy', withTest({ centralLogin }, { loginForm: 'username' }), 'test'))
          .toThrow(/"lsxy".*"test".*centralLogin\.webClientId.*loginForm "email"/);
        expect(() => buildServerConfig('lsxy', withTest({ centralLogin: { ...centralLogin, webClientId: 'Flightbox LSXY' } }), 'test'))
          .toThrow(/"lsxy".*"test".*centralLogin.*webClientId must match/);
      });
    });

    describe('the central login alone (centralLoginOnly)', () => {
      const centralLogin = {
        issuer: 'https://login.example.ch',
        jwksUri: 'https://login.example.ch/oidc/jwks',
        audience: 'flightbox-lsxy-test',
        webClientId: 'flightbox-web-lsxy-test'
      };
      const withTest = test => makeConf({ loginForm: 'email' }, {
        test: { firebaseProjectId: 'flightbox-test', ...test },
        production: { firebaseProjectId: 'flightbox-prod' }
      });
      const merged = (conf, env) => mergeEnvironment('lsxy', conf, env);

      it('is on where the environment sets it, with the silent sign-in and without passkeys', () => {
        const conf = withTest({ centralLogin, centralLoginOnly: true, passkeysEnabled: false });
        expect(buildCentralLoginOnly('lsxy', 'test', merged(conf, 'test'))).toBe(true);
        expect(buildCentralLoginOnly('lsxy', 'production', merged(conf, 'production'))).toBe(false);
        // The functions do not need it.
        expect(buildServerConfig('lsxy', conf, 'test')).not.toHaveProperty('centralLoginOnly');
      });

      it('is off when absent or false', () => {
        expect(buildCentralLoginOnly('lsxy', 'test', merged(withTest({ centralLogin }), 'test'))).toBe(false);
        expect(buildCentralLoginOnly('lsxy', 'test', merged(withTest({ centralLoginOnly: false }), 'test'))).toBe(false);
      });

      it('needs the silent sign-in, whose request the login page sends', () => {
        const { webClientId, ...withoutClient } = centralLogin;
        expect(() => buildServerConfig('lsxy', withTest({ centralLogin: withoutClient, centralLoginOnly: true }), 'test'))
          .toThrow(/"lsxy".*"test".*centralLoginOnly.*needs centralLogin\.webClientId/);
        expect(() => buildServerConfig('lsxy', withTest({ centralLoginOnly: true }), 'test'))
          .toThrow(/"lsxy".*"test".*centralLoginOnly.*needs centralLogin\.webClientId/);
      });

      it('needs the passkeys of this instance off: the login keeps them', () => {
        const conf = withTest({ centralLogin, centralLoginOnly: true, passkeysEnabled: true });
        expect(() => buildServerConfig('lsxy', conf, 'test')).toThrow(/"lsxy".*"test".*centralLoginOnly.*passkeysEnabled/);
        expect(() => buildCentralLoginOnly('lsxy', 'test', merged(conf, 'test'))).toThrow(/passkeysEnabled/);
      });

      it('must be a boolean', () => {
        expect(() => buildServerConfig('lsxy', withTest({ centralLogin, centralLoginOnly: 'yes' }), 'test'))
          .toThrow(/"lsxy".*"test".*centralLoginOnly.*must be a boolean/);
      });

      it('is on for lspl and the session run of Cypress only', () => {
        CASES.forEach(([project, env]) => {
          const expected = ['lspl/test', 'lspl/production', `${SESSION_RUN}/test`].includes(`${project}/${env}`);
          expect(buildCentralLoginOnly(project, env, mergeEnvironment(project, projects.load(project), env)))
            .toBe(expected);
        });
      });
    });

    // Instances that run without Firebase Authentication (it runs globally,
    // not in Europe): only the central login signs pilots in there (lspl
    // test since FA7).
    describe('Firebase Authentication (firebaseAuth)', () => {
      const centralLogin = {
        issuer: 'https://login.example.ch',
        jwksUri: 'https://login.example.ch/oidc/jwks',
        audience: 'flightbox-lsxy-test',
        webClientId: 'flightbox-web-lsxy-test'
      };
      // What the central login alone needs (see centralLoginOnly above).
      const CENTRAL_ONLY = { centralLogin, centralLoginOnly: true, passkeysEnabled: false };
      const withTest = (test, overrides = {}) => makeConf({ loginForm: 'email', ...overrides }, {
        test: { firebaseProjectId: 'flightbox-test', ...test },
        production: { firebaseProjectId: 'flightbox-prod' }
      });
      const merged = (conf, env) => mergeEnvironment('lsxy', conf, env);
      const NOT_BOOLEAN = ['false', 'true', '', 0, 1, null, {}, [], { enabled: false }];

      describe('on', () => {
        it('is on when absent', () => {
          expect(buildServerConfig('lsxy', makeConf(), 'test').firebaseAuth).toBe(true);
          expect(buildServerConfig('lsxy', withTest(CENTRAL_ONLY), 'test').firebaseAuth).toBe(true);
          expect(buildFirebaseAuth('lsxy', 'test', merged(makeConf(), 'test'))).toBe(true);
          expect(buildFirebaseAuth('lsxy', 'test', merged(withTest(CENTRAL_ONLY), 'test'))).toBe(true);
        });

        it('is on when true, with or without the central login alone', () => {
          expect(buildServerConfig('lsxy', withTest({ firebaseAuth: true }), 'test').firebaseAuth).toBe(true);
          expect(buildServerConfig('lsxy', makeConf({ firebaseAuth: true }), 'test').firebaseAuth).toBe(true);
          expect(buildServerConfig('lsxy', withTest({ ...CENTRAL_ONLY, firebaseAuth: true }), 'test').firebaseAuth)
            .toBe(true);
          expect(buildFirebaseAuth('lsxy', 'test', merged(withTest({ firebaseAuth: true }), 'test'))).toBe(true);
        });

        it('is the same config as without the switch when true', () => {
          expect(buildServerConfig('lsxy', makeConf({ firebaseAuth: true }), 'test'))
            .toStrictEqual(buildServerConfig('lsxy', makeConf(), 'test'));
          expect(buildServerConfig('lsxy', withTest({ ...CENTRAL_ONLY, firebaseAuth: true }), 'test'))
            .toStrictEqual(buildServerConfig('lsxy', withTest(CENTRAL_ONLY), 'test'));
        });
      });

      describe('off', () => {
        it('is off with false where the login page offers the central login alone', () => {
          const conf = withTest({ ...CENTRAL_ONLY, firebaseAuth: false });
          expect(buildServerConfig('lsxy', conf, 'test').firebaseAuth).toBe(false);
          expect(buildFirebaseAuth('lsxy', 'test', merged(conf, 'test'))).toBe(false);
          // Per environment: production keeps Firebase Authentication.
          expect(buildServerConfig('lsxy', conf, 'production').firebaseAuth).toBe(true);
          expect(buildFirebaseAuth('lsxy', 'production', merged(conf, 'production'))).toBe(true);
        });

        it('changes nothing else in the built config', () => {
          const on = buildServerConfig('lsxy', withTest(CENTRAL_ONLY), 'test');
          const off = buildServerConfig('lsxy', withTest({ ...CENTRAL_ONLY, firebaseAuth: false }), 'test');
          expect(off).toStrictEqual({ ...on, firebaseAuth: false });
          expect(Object.keys(off)).toEqual(Object.keys(on));
        });

        it('takes the top-level value where an environment does not override it', () => {
          const conf = makeConf({ loginForm: 'email', firebaseAuth: false }, {
            test: { firebaseProjectId: 'flightbox-test', ...CENTRAL_ONLY },
            production: { firebaseProjectId: 'flightbox-prod', firebaseAuth: true }
          });
          expect(buildServerConfig('lsxy', conf, 'test').firebaseAuth).toBe(false);
          expect(buildServerConfig('lsxy', conf, 'production').firebaseAuth).toBe(true);
        });

        // Guests and kiosks, the PPR requests without login, member numbers,
        // the report API, the customs self-declaration and the privacy
        // settings do not need Firebase Authentication as such: the
        // instance's own sessions take its place (later steps).
        it('allows the features the instance sessions will carry', () => {
          const conf = withTest({ ...CENTRAL_ONLY, firebaseAuth: false }, {
            memberManagement: true,
            reportApiEnabled: true,
            privacySettings: true,
            profileEnabled: true,
            ppr: true,
            appUrl: 'https://lsxy.flightbox.aero',
            customsSelfDeclarationEnabled: true,
            maskContactInformation: true,
            paymentMethods: [
              { name: 'checkout', authCondition: 'notKiosk' },
              { name: 'card_external', authCondition: 'kiosk' },
              'cash'
            ]
          });
          const actual = buildServerConfig('lsxy', conf, 'test');
          expect(actual.firebaseAuth).toBe(false);
          expect(actual.memberManagement).toBe(true);
          expect(actual.reportApiEnabled).toBe(true);
          expect(buildServerConfig('lsxy', withTest({ ...CENTRAL_ONLY, firebaseAuth: false }, { profileEnabled: false }),
            'test').firebaseAuth).toBe(false);
        });

        it('does not mutate its input', () => {
          const conf = withTest({ ...CENTRAL_ONLY, firebaseAuth: false });
          const copy = JSON.parse(JSON.stringify(conf));
          buildServerConfig('lsxy', conf, 'test');
          buildFirebaseAuth('lsxy', 'test', merged(conf, 'test'));
          expect(conf).toEqual(copy);
        });
      });

      describe('refused', () => {
        // Without the central login alone, the login page offers the e-mail
        // code, passkeys or username/password of this instance, which sign
        // in with Firebase Authentication.
        it('needs the central login alone', () => {
          const error = /"lsxy".*"test".*firebaseAuth.*centralLoginOnly/;
          [
            withTest({ firebaseAuth: false }),
            withTest({ centralLogin, passkeysEnabled: false, firebaseAuth: false }),
            withTest({ centralLogin, passkeysEnabled: false, centralLoginOnly: false, firebaseAuth: false }),
            makeConf({ firebaseAuth: false })
          ].forEach(conf => {
            expect(() => buildServerConfig('lsxy', conf, 'test')).toThrow(error);
            expect(() => buildFirebaseAuth('lsxy', 'test', merged(conf, 'test'))).toThrow(error);
          });
        });

        it('fails for the environment that lacks the central login alone', () => {
          const conf = makeConf({ loginForm: 'email', firebaseAuth: false }, {
            test: { firebaseProjectId: 'flightbox-test', ...CENTRAL_ONLY },
            production: { firebaseProjectId: 'flightbox-prod' }
          });
          expect(buildServerConfig('lsxy', conf, 'test').firebaseAuth).toBe(false);
          expect(() => buildServerConfig('lsxy', conf, 'production'))
            .toThrow(/"lsxy".*"production".*firebaseAuth.*centralLoginOnly/);
        });

        // The requirements of the central login alone hold here too, also
        // when the validator of the switch is called on its own (the build).
        it('needs what the central login alone needs', () => {
          const { webClientId, ...withoutClient } = centralLogin;
          const cases = [
            [withTest({ ...CENTRAL_ONLY, passkeysEnabled: true, firebaseAuth: false }), /passkeysEnabled/],
            [withTest({ ...CENTRAL_ONLY, centralLogin: withoutClient, firebaseAuth: false }), /webClientId/],
            [withTest({ ...CENTRAL_ONLY, firebaseAuth: false }, { loginForm: 'usernamePassword' }), /loginForm "email"/],
            [withTest({ ...CENTRAL_ONLY, centralLoginOnly: 'yes', firebaseAuth: false }), /centralLoginOnly.*must be a boolean/]
          ];
          cases.forEach(([conf, error]) => {
            expect(() => buildServerConfig('lsxy', conf, 'test')).toThrow(error);
            expect(() => buildFirebaseAuth('lsxy', 'test', merged(conf, 'test'))).toThrow(error);
          });
        });

        it('must be a boolean', () => {
          NOT_BOOLEAN.forEach(value => {
            const error = /"lsxy".*"test".*firebaseAuth.*must be a boolean/;
            [withTest({ firebaseAuth: value }), withTest({ ...CENTRAL_ONLY, firebaseAuth: value })].forEach(conf => {
              expect(() => buildServerConfig('lsxy', conf, 'test')).toThrow(error);
              expect(() => buildFirebaseAuth('lsxy', 'test', merged(conf, 'test'))).toThrow(error);
            });
          });
          expect(() => buildServerConfig('lsxy', makeConf({ firebaseAuth: 'false' }), 'production'))
            .toThrow(/"lsxy".*"production".*firebaseAuth.*must be a boolean/);
        });
      });

      describe('the projects', () => {
        // lspl runs without Firebase Authentication, in test (FA7) and in
        // production; the session run of Cypress (FA6) on the emulators.
        // Every other instance keeps Firebase Authentication.
        const SESSION_MODE = Object.freeze(['lspl/test', 'lspl/production', `${SESSION_RUN}/test`]);
        const sessionMode = (project, env) => SESSION_MODE.includes(`${project}/${env}`);

        it('is off for lspl and the session run of Cypress only', () => {
          CASES.forEach(([project, env]) => {
            const expected = !sessionMode(project, env);
            expect([project, env, buildServerConfigFor(project, env).firebaseAuth]).toEqual([project, env, expected]);
            expect([project, env, buildFirebaseAuth(project, env, mergeEnvironment(project, projects.load(project), env))])
              .toEqual([project, env, expected]);
          });
          expect(CASES.filter(([project, env]) => sessionMode(project, env)).map(([project, env]) => `${project}/${env}`)
            .sort()).toEqual([...SESSION_MODE].sort());
        });

        it('is set only in lspl\'s environments and in the session run of Cypress', () => {
          PROJECT_NAMES.filter(project => project !== SESSION_RUN).forEach(project => {
            const conf = projects.load(project);
            expect([project, Object.prototype.hasOwnProperty.call(conf, 'firebaseAuth')]).toEqual([project, false]);
            Object.keys(conf.environments).forEach(env => {
              const own = Object.prototype.hasOwnProperty.call(conf.environments[env], 'firebaseAuth')
                ? conf.environments[env].firebaseAuth : undefined;
              expect([project, env, own]).toEqual([project, env, sessionMode(project, env) ? false : undefined]);
            });
          });
          expect(Object.prototype.hasOwnProperty.call(defaultConf, 'firebaseAuth')).toBe(false);
        });

        it('offers the central login alone in lspl production, without passkeys', () => {
          const production = mergeEnvironment('lspl', projects.load('lspl'), 'production');
          expect(buildServerConfigFor('lspl', 'production').firebaseAuth).toBe(false);
          expect(production.centralLoginOnly).toBe(true);
          expect(production.passkeysEnabled).toBe(false);
        });

        it('is written by the deploy task as a boolean', () => {
          const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'server-config-'));
          try {
            const out = path.join(dir, 'config.json');
            CASES.forEach(([project, env]) => {
              expect(main([project, env, out])).toBe(0);
              expect([project, env, JSON.parse(fs.readFileSync(out, 'utf8')).firebaseAuth])
                .toEqual([project, env, !sessionMode(project, env)]);
            });
          } finally {
            fs.rmSync(dir, { recursive: true, force: true });
          }
        });
      });

      // The app gets the switch in __CONF__ (webpack.config.js), always as a
      // boolean; a value the functions refuse fails the build as well.
      describe('the web app build (webpack.config.js)', () => {
        const buildFails = (conf, env) => () => loadClientConfOf('lsxy', conf, env);

        it('builds without the switch and hands true to the app', () => {
          const client = loadClientConfOf('lsxy', withTest(CENTRAL_ONLY), 'test');
          expect(client.firebaseAuth).toBe(true);
          expect(loadClientConfOf('lsxy', makeConf(), 'production').firebaseAuth).toBe(true);
        });

        it('hands false to the app with the central login alone', () => {
          const conf = withTest({ ...CENTRAL_ONLY, firebaseAuth: false });
          expect(loadClientConfOf('lsxy', conf, 'test').firebaseAuth).toBe(false);
          expect(loadClientConfOf('lsxy', conf, 'production').firebaseAuth).toBe(true);
        });

        it('fails for false without the central login alone', () => {
          expect(buildFails(withTest({ firebaseAuth: false }), 'test')).toThrow(/firebaseAuth.*centralLoginOnly/);
          const topLevel = makeConf({ loginForm: 'email', firebaseAuth: false }, {
            test: { firebaseProjectId: 'flightbox-test', ...CENTRAL_ONLY },
            production: { firebaseProjectId: 'flightbox-prod' }
          });
          expect(loadClientConfOf('lsxy', topLevel, 'test').firebaseAuth).toBe(false);
          expect(buildFails(topLevel, 'production')).toThrow(/firebaseAuth.*centralLoginOnly/);
        });

        it('fails for a value that is not a boolean', () => {
          NOT_BOOLEAN.forEach(value => {
            expect(buildFails(withTest({ ...CENTRAL_ONLY, firebaseAuth: value }), 'test'))
              .toThrow(/firebaseAuth.*must be a boolean/);
          });
        });
      });
    });

    it('sends pilots back to a path of one segment', () => {
      // index.html loads the bundle relative to the path
      expect(CENTRAL_SIGN_IN_PATH).toMatch(/^\/[a-z-]+$/);
    });

    it('signs in silently on the instances with the pilot app only', () => {
      // Lommis test is the Firebase project mfgt-flights.
      const APP_URLS = { lszt: 'https://mfgt-flights.web.app' };
      CASES.forEach(([project, env]) => {
        const { centralSignIn } = buildServerConfigFor(project, env);
        if (project === SESSION_RUN) {
          // reserved hosts, never reached; not on the origin Cypress serves
          expect(new URL(centralSignIn.issuer).hostname).toMatch(RESERVED_HOST);
          expect(new URL(centralSignIn.redirectUri).origin).not.toMatch(/^http:\/\/(0\.0\.0\.0|localhost|127\.0\.0\.1)(:|$)/);
        } else if (['lsze', 'lszm', 'lspl', 'lszo', 'lszt'].includes(project) && env === 'test') {
          expect(centralSignIn).toEqual({
            issuer: 'https://app.dev.flightbox.aero',
            jwksUri: 'https://app.dev.flightbox.aero/oidc/jwks',
            clientId: `flightbox-web-${project}-test`,
            redirectUri: `${APP_URLS[project] || `https://${project}-test.web.app`}/central-sign-in`,
            profileUrl: 'https://app.dev.flightbox.aero/flightbox/profile'
          });
        } else if (`${project}/${env}` === 'lspl/production') {
          expect(centralSignIn).toEqual({
            issuer: 'https://app.flightbox.aero',
            jwksUri: 'https://app.flightbox.aero/oidc/jwks',
            clientId: 'flightbox-web-lspl-prod',
            redirectUri: 'https://lspl.flightbox.aero/central-sign-in',
            profileUrl: 'https://app.flightbox.aero/flightbox/profile'
          });
        } else {
          expect(centralSignIn).toBeUndefined();
        }
      });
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

    it('emits the aircraft category names the movement API accepts', () => {
      expect(buildServerConfig('lszt', makeConf(), 'test').aircraftCategories)
        .toEqual(aircraftCategoriesData.map(({ name }) => name));
    });

    it('keeps the name and label of routes and drops other fields', () => {
      const conf = makeConf({
        aerodrome: makeAerodrome({ arrivalRoutes: [{ name: 'north', label: 'Sektor Nord', altitude: 3000 }] })
      });
      const actual = buildServerConfig('lszt', conf, 'test');
      expect(actual.aerodrome.departureRoutes).toEqual(DEPARTURE_ROUTES);
      expect(actual.aerodrome.arrivalRoutes).toEqual([{ name: 'north', label: 'Sektor Nord' }]);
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

    describe('the fields of the pilot app', () => {
      const WITH_POINT = { referencePoint: { lat: 47.5, lon: 9.1 }, timeZone: 'Europe/Vaduz' };
      const withDetection = (aerodrome = LSZE_AERODROME) => makeConf({ aerodrome, movementDetection: detectionBlock() });

      it('takes time zone and reference point from the aerodrome, else from the movement detection', () => {
        const aerodromeOf = conf => buildServerConfig('lsxy', conf, 'test').aerodrome;

        expect(aerodromeOf(makeConf())).toEqual(expect.objectContaining({ timeZone: 'Europe/Zurich', referencePoint: null }));
        // The detection block counts also with its flag off.
        expect(aerodromeOf(withDetection())).toEqual(expect.objectContaining({
          timeZone: 'Europe/Zurich', referencePoint: { lat: 47.0137, lon: 9.4845 }
        }));
        expect(aerodromeOf(makeConf({ aerodrome: makeAerodrome(WITH_POINT) }))).toEqual(expect.objectContaining(WITH_POINT));
        expect(aerodromeOf(withDetection({ ...LSZE_AERODROME, ...WITH_POINT }))).toEqual(expect.objectContaining(WITH_POINT));
        expect(aerodromeOf(makeConf({ aerodrome: makeAerodrome({ referencePoint: null, timeZone: null }) })))
          .toEqual(expect.objectContaining({ timeZone: 'Europe/Zurich', referencePoint: null }));
      });

      it('takes appUrl as an https origin, else the Firebase Hosting address of the project', () => {
        const conf = makeConf({}, {
          test: { firebaseProjectId: 'flightbox-test', appUrl: 'https://Flightbox.example.ch/' },
          production: { firebaseProjectId: 'flightbox-prod' }
        });
        expect(buildServerConfig('lsxy', conf, 'test').appUrl).toBe('https://flightbox.example.ch');
        expect(buildServerConfig('lsxy', conf, 'production').appUrl).toBe('https://flightbox-prod.web.app');
      });

      it('takes the theme colour as configured, null without one', () => {
        expect(buildServerConfig('lsxy', makeConf({ themeColor: '#027ABB' }), 'test').themeColor).toBe('#027ABB');
        expect(buildServerConfig('lsxy', makeConf({ themeColor: 'navy' }), 'test').themeColor).toBe('navy');
        expect(buildServerConfig('lsxy', makeConf(), 'test').themeColor).toBeNull();
      });

      it('takes the departure commit requirements as {de, en?}, without styles', () => {
        const requirementsOf = value => buildServerConfig('lsxy', makeConf({ departureCommitRequirements: value }), 'test')
          .departureCommitRequirements;

        expect(buildServerConfig('lsxy', makeConf(), 'test').departureCommitRequirements)
          .toEqual(defaultConf.departureCommitRequirements);
        expect(requirementsOf([
          'Nur ein Text',
          { de: 'Keine Starts auf RWY 26', en: 'No departures on RWY 26', styles: { color: '#fa4214' } },
          { text: 'Text für alle Sprachen', styles: { 'font-weight': 'bold' } },
          { de: 'Nur Deutsch', en: null }
        ])).toEqual([
          { de: 'Nur ein Text' },
          { de: 'Keine Starts auf RWY 26', en: 'No departures on RWY 26' },
          { de: 'Text für alle Sprachen' },
          { de: 'Nur Deutsch' }
        ]);
        expect(requirementsOf([])).toEqual([]);
        expect(requirementsOf(null)).toEqual([]);
      });

      it('keeps the flight types in the configured order', () => {
        const flightTypes = ['private', 'instruction', 'aerotow', 'glider_private_aerotow', 'glider_private_winch',
          'glider_private_self', 'glider_instruction_aerotow', 'glider_instruction_winch', 'glider_instruction_self',
          'military', 'sar'];
        expect(buildServerConfig('lsxy', makeConf({ enabledFlightTypes: flightTypes }), 'test').enabledFlightTypes)
          .toEqual(flightTypes);
      });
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

    it('rejects a non-boolean maskContactInformation, also when set per environment', () => {
      expectError(makeConf({ maskContactInformation: 'true' }), 'test', 'maskContactInformation');
      expectError(makeConf({ maskContactInformation: null }), 'test', 'maskContactInformation');
      const conf = makeConf({}, {
        test: { firebaseProjectId: 'flightbox-test', maskContactInformation: 1 },
        production: { firebaseProjectId: 'flightbox-prod' }
      });
      expectError(conf, 'test', 'maskContactInformation');
      expect(buildServerConfig('lsxy', conf, 'production').maskContactInformation).toBe(false);
    });

    it('takes maskContactInformation from the project, false when it is absent', () => {
      expect(buildServerConfig('lszt', makeConf(), 'test').maskContactInformation).toBe(false);
      expect(buildServerConfig('lszt', makeConf({ maskContactInformation: true }), 'test').maskContactInformation)
        .toBe(true);
      expect(buildServerConfig('lszt', makeConf({ maskContactInformation: false }), 'test').maskContactInformation)
        .toBe(false);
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
      const duplicate = [{ name: 'north', label: 'Nord' }, { name: 'north', label: 'Nord' }];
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

    it('rejects a non-boolean lockOnDateTime', () => {
      expectError(makeConf({ lockOnDateTime: 'true' }), 'test', 'lockOnDateTime');
    });

    // The setting no longer switches anything: a leftover fails the deploy
    // loudly instead of letting someone believe it still does.
    it('rejects a leftover movementWritesViaApi at the top level or in an environment', () => {
      expectError(makeConf({ movementWritesViaApi: true }), 'test', 'movementWritesViaApi.*removed');
      expectError(makeConf({ movementWritesViaApi: false }), 'test', 'movementWritesViaApi.*removed');
      expectError(makeConf({ movementWritesViaApi: false }), 'production', 'movementWritesViaApi.*removed');
      expectError(makeConf({ movementWritesViaApi: 1 }), 'test', 'movementWritesViaApi.*removed');
      const conf = makeConf({}, {
        test: { firebaseProjectId: 'flightbox-test', movementWritesViaApi: true },
        production: { firebaseProjectId: 'flightbox-prod' }
      });
      expectError(conf, 'test', 'movementWritesViaApi.*removed');
      expect(() => buildServerConfig('lsxy', conf, 'production')).not.toThrow();
      expect(buildServerConfig('lsxy', conf, 'production')).not.toHaveProperty('movementWritesViaApi');
    });

    it.each(['enabledFlightTypes', 'loginForm', 'lockOnDateTime'])(
      'rejects %s set per environment (one value per project)',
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

    describe('environment-level aerodrome', () => {
      const withTestAerodrome = (aerodrome, flags = {}) => makeConf({}, {
        test: { firebaseProjectId: 'flightbox-test', aerodrome, ...flags },
        production: { firebaseProjectId: 'flightbox-prod' }
      });

      it.each([
        ['ICAO', { ICAO: 'LSXX' }],
        ['a runway name', { runways: [{ name: '36', type: 'A' }] }],
        ['an additional runway', { runways: [...RUNWAYS, { name: '18', type: 'A' }] }],
        ['a departure route name', { departureRoutes: [{ name: 'west', label: 'West' }] }],
        ['the arrival routes', { arrivalRoutes: [] }]
      ])('rejects one that changes %s (one set per project)', (label, overrides) => {
        const conf = withTestAerodrome(makeAerodrome(overrides));
        expectError(conf, 'test', 'environments\\.test\\.aerodrome.*movement API');
        expect(() => buildServerConfig('lsxy', conf, 'production')).not.toThrow();
      });

      it('rejects it when the environment sets centralLogin (the API is offered)', () => {
        const centralLogin = { issuer: 'https://login.example.com', jwksUri: 'https://login.example.com/jwks', audience: 'flightbox-test' };
        const conf = withTestAerodrome(makeAerodrome({ ICAO: 'LSXX' }), { centralLogin });
        expectError(conf, 'test', 'environments\\.test\\.aerodrome.*movement API');
      });

      it('rejects it on every project, without any setting', () => {
        const conf = withTestAerodrome(makeAerodrome({ ICAO: 'LSXX' }));
        expectError(conf, 'test', 'environments\\.test\\.aerodrome.*movement API');
        expect(() => buildServerConfig('lsxy', conf, 'production')).not.toThrow();
      });

      it('accepts one that changes only what the movement API does not check', () => {
        const conf = withTestAerodrome(makeAerodrome({
          name: 'Lommis Test',
          runways: [{ name: '24', type: 'A' }, { name: '06', type: 'A' }],
          departureRoutes: [...DEPARTURE_ROUTES].reverse().map(route => ({ ...route, label: 'X' }))
        }));
        const actual = buildServerConfig('lsxy', conf, 'test');
        expect(actual.aerodrome.name).toBe('Lommis Test');
        expect(actual.aerodrome.runways).toEqual([{ name: '24', type: 'A' }, { name: '06', type: 'A' }]);
      });

      // Formerly allowed on projects without the movement API; the
      // movement API now runs everywhere, so no setting exempts it.
      it('rejects a changed ICAO also with other settings only', () => {
        const conf = withTestAerodrome(makeAerodrome({ ICAO: 'LSXX' }), { reportApiEnabled: true });
        expectError(conf, 'test', 'environments\\.test\\.aerodrome.*movement API');
      });
    });

    it('rejects an aerodrome without a name', () => {
      expectError(makeConf({ aerodrome: makeAerodrome({ name: undefined }) }), 'test', 'aerodrome\\.name');
      expectError(makeConf({ aerodrome: makeAerodrome({ name: ' ' }) }), 'test', 'aerodrome\\.name');
    });

    it('rejects a route without a label', () => {
      expectError(makeConf({ aerodrome: makeAerodrome({ departureRoutes: [{ name: 'south' }] }) }), 'test',
        'aerodrome\\.departureRoutes\\[south\\]\\.label');
      expectError(makeConf({ aerodrome: makeAerodrome({ arrivalRoutes: [{ name: 'north', label: '' }] }) }), 'test',
        'aerodrome\\.arrivalRoutes\\[north\\]\\.label');
    });

    it.each([
      ['a string', '47.0786,9.065'],
      ['no lon', { lat: 47.0786 }],
      ['an extra key', { lat: 47.0786, lon: 9.065, elevationFt: 1440 }],
      ['lat beyond 90', { lat: 91, lon: 9.065 }],
      ['lon beyond 180', { lat: 47.0786, lon: -181 }],
      ['a lon as a string', { lat: 47.0786, lon: '9.065' }]
    ])('rejects a reference point with %s', (_, referencePoint) => {
      expectError(makeConf({ aerodrome: makeAerodrome({ referencePoint }) }), 'test', 'aerodrome\\.referencePoint');
    });

    it('rejects an unknown time zone', () => {
      expectError(makeConf({ aerodrome: makeAerodrome({ timeZone: 'Europe/Mollis' }) }), 'test', 'aerodrome\\.timeZone');
      expectError(makeConf({ aerodrome: makeAerodrome({ timeZone: 1 }) }), 'test', 'aerodrome\\.timeZone');
    });

    it('rejects a theme colour the PPR config rejects as well', () => {
      expectError(makeConf({ themeColor: 'red;background:url(x)' }), 'test', 'themeColor');
      expectError(makeConf({ themeColor: 42 }), 'test', 'themeColor');
    });

    it('rejects an appUrl that is no https origin', () => {
      const withAppUrl = appUrl => makeConf({}, {
        test: { firebaseProjectId: 'flightbox-test', appUrl },
        production: { firebaseProjectId: 'flightbox-prod' }
      });
      expectError(withAppUrl('http://flightbox.example.ch'), 'test', 'appUrl');
      expectError(withAppUrl('https://flightbox.example.ch/app'), 'test', 'appUrl');
    });

    it('rejects malformed departure commit requirements', () => {
      const withRequirements = value => makeConf({ departureCommitRequirements: value });
      expectError(withRequirements('Meine Ausweise sind gültig.'), 'test', 'departureCommitRequirements');
      expectError(withRequirements(['']), 'test', 'departureCommitRequirements\\[0\\]');
      expectError(withRequirements([3]), 'test', 'departureCommitRequirements\\[0\\]');
      expectError(withRequirements([{ en: 'English only' }]), 'test', 'departureCommitRequirements\\[0\\]');
      expectError(withRequirements([{ de: 'Text', en: '' }]), 'test', 'departureCommitRequirements\\[0\\]\\.en');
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
