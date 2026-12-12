'use strict';

const { appConfigOf, VERSION } = require('./appConfig');

// A generated project config (tasks/generateServerConfig.js), with fields
// the pilot app must not get.
const CONFIG = Object.freeze({
  project: 'lsxy',
  env: 'test',
  firebaseProjectId: 'lsxy-test',
  reportApiEnabled: true,
  memberManagement: true,
  movementDetectionEnabled: true,
  movementWritesViaApi: false,
  lockOnDateTime: false,
  loginForm: 'email',
  enabledFlightTypes: ['private', 'instruction', 'aerotow'],
  aircraftCategories: ['Flugzeug', 'Motorsegler', 'Hubschrauber'],
  aerodrome: {
    ICAO: 'LSXY',
    name: 'Testflugplatz',
    timeZone: 'Europe/Zurich',
    referencePoint: { lat: 47.1, lon: 9.2 },
    runways: [{ name: '12', type: 'A' }, { name: '30L', type: 'G' }],
    departureRoutes: [{ name: 'N', label: 'Nord' }, { name: 'S', label: 'Süd' }],
    arrivalRoutes: [{ name: 'N', label: 'Nord' }],
    noRunwayIfHelicopter: true,
  },
  paymentMethods: [{ name: 'checkout', authCondition: 'notKiosk' }, { name: 'card', authCondition: 'kiosk' }, { name: 'invoice' }],
  homebasePayment: true,
  themeColor: '#063155',
  appUrl: 'https://lsxy-test.web.app',
  departureCommitRequirements: [{ de: 'Meine Ausweise sind gültig.', en: 'My documents are valid.' }, { de: 'Nur Deutsch' }],
  centralLogin: {
    issuer: 'https://app.example.ch',
    jwksUri: 'https://app.example.ch/oidc/jwks',
    audience: 'flightbox-lsxy-test',
  },
  movementDetection: { timeZone: 'Europe/Zurich', referencePoint: { lat: 47.1, lon: 9.2 }, retentionDays: 90 },
});

const withConfig = (changes) => ({ ...CONFIG, ...changes });
const withAerodrome = (changes) => withConfig({ aerodrome: { ...CONFIG.aerodrome, ...changes } });

describe('functions', () => {
  describe('pilotApp/domain/appConfig', () => {
    it('answers the contract with the pilot app (version 1)', () => {
      const appConfig = appConfigOf(CONFIG);

      expect(appConfig).toStrictEqual({
        version: 1,
        icao: 'LSXY',
        name: 'Testflugplatz',
        timeZone: 'Europe/Zurich',
        location: { lat: 47.1, lon: 9.2 },
        themeColor: '#063155',
        appUrl: 'https://lsxy-test.web.app',
        runways: [{ name: '12', surface: 'A' }, { name: '30L', surface: 'G' }],
        noRunwayIfHelicopter: true,
        departureRoutes: [{ name: 'N', label: 'Nord' }, { name: 'S', label: 'Süd' }],
        arrivalRoutes: [{ name: 'N', label: 'Nord' }],
        flightTypes: ['private', 'instruction', 'aerotow'],
        aircraftCategories: ['Flugzeug', 'Motorsegler', 'Hubschrauber'],
        paymentMethods: [
          { name: 'checkout', authCondition: 'notKiosk' },
          { name: 'card', authCondition: 'kiosk' },
          'invoice',
        ],
        departureCommitRequirements: [
          { de: 'Meine Ausweise sind gültig.', en: 'My documents are valid.' },
          { de: 'Nur Deutsch' },
        ],
        centralLogin: { audience: 'flightbox-lsxy-test' },
      });
      expect(VERSION).toBe(1);
    });

    it('has the fields of the contract in its order', () => {
      expect(Object.keys(appConfigOf(CONFIG))).toEqual([
        'version', 'icao', 'name', 'timeZone', 'location', 'themeColor', 'appUrl', 'runways',
        'noRunwayIfHelicopter', 'departureRoutes', 'arrivalRoutes', 'flightTypes', 'aircraftCategories',
        'paymentMethods', 'departureCommitRequirements', 'centralLogin',
      ]);
    });

    it('gives nothing else of the config away, of centralLogin only the audience', () => {
      const json = JSON.stringify(appConfigOf(CONFIG));

      ['issuer', 'jwksUri', 'https://app.example.ch', 'firebaseProjectId', 'reportApiEnabled', 'memberManagement',
        'movementDetection', 'retentionDays', 'loginForm', 'homebasePayment', 'lockOnDateTime', 'project']
        .forEach(text => expect(json).not.toContain(text));
    });

    it('answers null for centralLogin and location where they are not configured', () => {
      const { centralLogin, ...withoutLogin } = CONFIG;
      expect(appConfigOf(withoutLogin).centralLogin).toBeNull();
      expect(appConfigOf(withConfig({ centralLogin: null })).centralLogin).toBeNull();
      expect(appConfigOf(withAerodrome({ referencePoint: null })).location).toBeNull();
    });

    it('answers noRunwayIfHelicopter false unless it is true', () => {
      const { noRunwayIfHelicopter, ...aerodrome } = CONFIG.aerodrome;
      expect(appConfigOf(withConfig({ aerodrome })).noRunwayIfHelicopter).toBe(false);
      expect(appConfigOf(withAerodrome({ noRunwayIfHelicopter: false })).noRunwayIfHelicopter).toBe(false);
    });

    it.each([
      ['#063155', '#063155'],
      ['#027ABB', '#027ABB'],
      ['#0af', '#00aaff'],
      ['#0AF', '#00AAFF'],
      ['#027ABBCC', null],
      ['navy', null],
      [null, null],
      [undefined, null],
    ])('answers the theme colour %p as %p (#rrggbb or null)', (themeColor, expected) => {
      expect(appConfigOf(withConfig({ themeColor })).themeColor).toBe(expected);
    });

    it('does not share arrays or objects with the config', () => {
      const config = JSON.parse(JSON.stringify(CONFIG));
      const appConfig = appConfigOf(config);
      appConfig.runways[0].name = '99';
      appConfig.flightTypes.push('sar');
      appConfig.location.lat = 0;

      expect(config.aerodrome.runways[0].name).toBe('12');
      expect(config.enabledFlightTypes).toEqual(CONFIG.enabledFlightTypes);
      expect(config.aerodrome.referencePoint.lat).toBe(47.1);
    });

    describe('a config without the fields (generated before them)', () => {
      const without = (field) => {
        const { [field]: removed, ...rest } = CONFIG;
        return rest;
      };
      const withoutAerodrome = (field) => {
        const { [field]: removed, ...aerodrome } = CONFIG.aerodrome;
        return withConfig({ aerodrome });
      };

      it.each([
        ['no config', null, 'aerodrome'],
        ['the disabled config', { reportApiEnabled: false, movementWritesViaApi: false }, 'aerodrome'],
        ['no aerodrome name', withoutAerodrome('name'), 'aerodrome.name'],
        ['no time zone', withoutAerodrome('timeZone'), 'aerodrome.timeZone'],
        ['no reference point', withoutAerodrome('referencePoint'), 'aerodrome.referencePoint'],
        ['no route labels', withAerodrome({ arrivalRoutes: [{ name: 'N' }] }), 'aerodrome.arrivalRoutes\\[0\\].label'],
        ['no appUrl', without('appUrl'), 'appUrl'],
        ['no commit requirements', without('departureCommitRequirements'), 'departureCommitRequirements'],
        ['no flight types', without('enabledFlightTypes'), 'enabledFlightTypes'],
        ['a runway without type', withAerodrome({ runways: [{ name: '12' }] }), 'aerodrome.runways\\[0\\].type'],
        ['a payment method as a number', withConfig({ paymentMethods: [3] }), 'paymentMethods\\[0\\]'],
      ])('throws for %s', (_, config, field) => {
        expect(() => appConfigOf(config)).toThrow(new RegExp(`^Invalid app config: ${field}`));
        expect(() => appConfigOf(config)).toThrow(TypeError);
      });
    });
  });
});
