'use strict';

const { appConfigOf, privacyPolicyUrlOf, profileSyncOf, VERSION } = require('./appConfig');

// A generated project config (tasks/generateServerConfig.js), with fields
// the pilot app must not get.
const CONFIG = Object.freeze({
  project: 'lsxy',
  env: 'test',
  firebaseProjectId: 'lsxy-test',
  reportApiEnabled: true,
  memberManagement: true,
  movementDetectionEnabled: true,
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
        centralLogin: { audience: 'flightbox-lsxy-test', profileSync: false, signIn: false, profileToken: false },
        privacyPolicyUrl: null,
        aerodromeStatus: false,
        ppr: null,
      });
      expect(VERSION).toBe(1);
    });

    it('shows pilots the aerodrome status only where the admins switched it on', () => {
      expect(appConfigOf(CONFIG, { aerodromeStatus: true }).aerodromeStatus).toBe(true);
      [false, null, undefined, 'true', 1].forEach(value => {
        expect(appConfigOf(CONFIG, { aerodromeStatus: value }).aerodromeStatus).toBe(false);
      });
    });

    it('tells whether pilots request PPR in the pilot app, and the runways to choose from', () => {
      expect(appConfigOf(CONFIG, { ppr: { runwayChoices: [] } }).ppr).toEqual({ runwayChoices: [] });
      expect(appConfigOf(CONFIG, {
        ppr: { runwayChoices: [{ type: 'A', runways: ['05', '23'] }, { type: 'G', runways: ['05R', '23L'] }] },
      }).ppr).toEqual({
        runwayChoices: [{ surface: 'A', runways: ['05', '23'] }, { surface: 'G', runways: ['05R', '23L'] }],
      });
      [null, undefined, true].forEach(ppr => expect(appConfigOf(CONFIG, { ppr }).ppr).toBeNull());
    });

    it('links the privacy policy the aerodrome set', () => {
      const appConfig = appConfigOf(CONFIG, { privacyPolicyUrl: 'https://lsxy.ch/datenschutz' });

      expect(appConfig.privacyPolicyUrl).toBe('https://lsxy.ch/datenschutz');
    });

    describe('privacyPolicyUrlOf', () => {
      it.each([
        ['https://lsxy.ch/datenschutz', 'https://lsxy.ch/datenschutz'],
        ['  https://lsxy.ch/datenschutz?lang=de#flightbox \n', 'https://lsxy.ch/datenschutz?lang=de#flightbox'],
        ['http://lsxy.ch/datenschutz.pdf', 'http://lsxy.ch/datenschutz.pdf'],
        ['HTTPS://LSXY.CH/Datenschutz', 'HTTPS://LSXY.CH/Datenschutz'],
      ])('keeps the http(s) URL %j', (value, expected) => {
        expect(privacyPolicyUrlOf(value)).toBe(expected);
      });

      it.each([
        ['none', null],
        ['undefined', undefined],
        ['an empty string', ''],
        ['blanks', '   '],
        ['a number', 42],
        ['an object', { url: 'https://lsxy.ch' }],
        ['a script', 'javascript:alert(1)'],
        ['a data URL', 'data:text/html,<p>x</p>'],
        ['a relative path', '/datenschutz'],
        ['no scheme', 'lsxy.ch/datenschutz'],
        ['another scheme', 'ftp://lsxy.ch/datenschutz'],
        ['no host', 'https://'],
        ['credentials', 'https://user:secret@lsxy.ch/datenschutz'],
        ['a very long URL', `https://lsxy.ch/${'a'.repeat(2000)}`],
      ])('answers null for %s', (_, value) => {
        expect(privacyPolicyUrlOf(value)).toBeNull();
      });
    });

    it('has the fields of the contract in its order', () => {
      expect(Object.keys(appConfigOf(CONFIG))).toEqual([
        'version', 'icao', 'name', 'timeZone', 'location', 'themeColor', 'appUrl', 'runways',
        'noRunwayIfHelicopter', 'departureRoutes', 'arrivalRoutes', 'flightTypes', 'aircraftCategories',
        'paymentMethods', 'departureCommitRequirements', 'centralLogin', 'privacyPolicyUrl', 'aerodromeStatus', 'ppr',
      ]);
    });

    it('leaves out an online payment limited to some payment methods', () => {
      const { paymentMethods } = appConfigOf(withConfig({
        paymentMethods: [
          { name: 'checkout', authCondition: 'notKiosk' },
          { name: 'checkout', authCondition: 'kiosk', paymentMethodTypes: ['twint'] },
          { name: 'cash' },
        ],
      }));
      expect(paymentMethods).toEqual([{ name: 'checkout', authCondition: 'notKiosk' }, 'cash']);
    });

    it('gives nothing else of the config away, of centralLogin only the audience', () => {
      const json = JSON.stringify(appConfigOf(withConfig({
        centralSignIn: {
          issuer: 'https://app.example.ch',
          jwksUri: 'https://app.example.ch/oidc/jwks',
          clientId: 'flightbox-web-lsxy-test',
          redirectUri: 'https://lsxy-test.web.app/central-sign-in',
          profileUrl: 'https://app.example.ch/flightbox/profile',
        },
      })));

      ['issuer', 'jwksUri', 'https://app.example.ch', 'firebaseProjectId', 'reportApiEnabled', 'memberManagement',
        'movementDetection', 'retentionDays', 'loginForm', 'homebasePayment', 'lockOnDateTime', 'project',
        'flightbox-web-lsxy-test', 'central-sign-in', 'profileUrl']
        .forEach(text => expect(json).not.toContain(text));
    });

    it('answers profileSync true only where the sign-in takes the pilot app\'s profile over', () => {
      const signIn = { issuer: 'https://app.example.ch', clientId: 'flightbox-web-lsxy-test' };
      const profileSync = changes => appConfigOf(withConfig(changes)).centralLogin.profileSync;

      expect(profileSync({})).toBe(false);
      expect(profileSync({ centralSignIn: signIn })).toBe(false);
      expect(profileSync({ centralSignIn: { ...signIn, profileUrl: 'https://app.example.ch/flightbox/profile' } }))
        .toBe(true);
      expect(profileSync({ centralSignIn: null })).toBe(false);
    });

    // Whether this instance keeps the pilot's profile the same as the
    // pilot app's: the web app's sign-in takes it over from the pilot app
    // (centralSignIn.profileUrl) and hands editing it to the pilot app,
    // which sends its changes here. One rule for the two places that tell
    // it: GET /app/config (centralLogin.profileSync) and the registration
    // of PUT /app/profile (http/pilotAppRoutes.js), which exists only
    // where it is true.
    describe('profileSyncOf', () => {
      const SIGN_IN = Object.freeze({ issuer: 'https://app.example.ch', clientId: 'flightbox-web-lsxy-test' });
      const PROFILE_URL = 'https://app.example.ch/flightbox/profile';
      const NOT_KEPT = [
        ['no centralSignIn', {}],
        ['centralSignIn undefined', { centralSignIn: undefined }],
        ['centralSignIn null', { centralSignIn: null }],
        ['centralSignIn a string', { centralSignIn: PROFILE_URL }],
        ['centralSignIn a number', { centralSignIn: 1 }],
        ['centralSignIn true', { centralSignIn: true }],
        ['centralSignIn a list', { centralSignIn: [{ ...SIGN_IN, profileUrl: PROFILE_URL }] }],
        ['centralSignIn without profileUrl', { centralSignIn: SIGN_IN }],
        ['profileUrl undefined', { centralSignIn: { ...SIGN_IN, profileUrl: undefined } }],
        ['profileUrl null', { centralSignIn: { ...SIGN_IN, profileUrl: null } }],
        ['profileUrl empty', { centralSignIn: { ...SIGN_IN, profileUrl: '' } }],
        ['profileUrl a number', { centralSignIn: { ...SIGN_IN, profileUrl: 42 } }],
        ['profileUrl an object', { centralSignIn: { ...SIGN_IN, profileUrl: { href: PROFILE_URL } } }],
      ];
      const WITH_PROFILE_URL = Object.freeze({ centralSignIn: { ...SIGN_IN, profileUrl: PROFILE_URL } });

      it.each(NOT_KEPT)('answers false for %s', (_, changes) => {
        expect(profileSyncOf(withConfig(changes))).toBe(false);
      });

      it('answers true where centralSignIn has profileUrl as a non-empty string', () => {
        expect(profileSyncOf(withConfig(WITH_PROFILE_URL))).toBe(true);
      });

      it.each([...NOT_KEPT, ['profileUrl a string', WITH_PROFILE_URL]])(
        'is what GET /app/config answers as centralLogin.profileSync, for %s', (_, changes) => {
          const config = withConfig(changes);

          expect(appConfigOf(config).centralLogin.profileSync).toBe(profileSyncOf(config));
        });

      // GET /app/config has no centralLogin to answer it in then; the PUT
      // exists, but refuses every caller (no tokens of the login).
      it('answers by centralSignIn alone, also where centralLogin is not set', () => {
        const { centralLogin, ...withoutLogin } = CONFIG;

        expect(profileSyncOf({ ...withoutLogin, ...WITH_PROFILE_URL })).toBe(true);
        expect(profileSyncOf({ ...withoutLogin, centralSignIn: SIGN_IN })).toBe(false);
        expect(appConfigOf({ ...withoutLogin, ...WITH_PROFILE_URL }).centralLogin).toBeNull();
      });
    });

    it('answers profileToken true where the web app takes the pilot app\'s profile with its link', () => {
      const signIn = { issuer: 'https://app.example.ch', clientId: 'flightbox-web-lsxy-test' };
      const profileToken = changes => appConfigOf(withConfig(changes)).centralLogin.profileToken;

      expect(profileToken({})).toBe(false);
      expect(profileToken({ centralSignIn: signIn })).toBe(false);
      expect(profileToken({ centralSignIn: { ...signIn, profileUrl: 'https://app.example.ch/flightbox/profile' } }))
        .toBe(true);
      expect(profileToken({ centralSignIn: null })).toBe(false);
      expect(profileToken({ centralSignIn: { ...signIn, profileUrl: '' } })).toBe(false);
    });

    it('answers signIn true where the web app takes sign-in tokens of the pilot app', () => {
      const signIn = changes => appConfigOf(withConfig(changes)).centralLogin.signIn;

      expect(signIn({})).toBe(false);
      expect(signIn({ centralSignIn: { issuer: 'https://app.example.ch', clientId: 'flightbox-web-lsxy-test' } })).toBe(true);
      expect(signIn({ centralSignIn: null })).toBe(false);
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
        ['the disabled config', { reportApiEnabled: false }, 'aerodrome'],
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
