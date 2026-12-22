// validate.js reads __CONF__ at module load time, so we use
// jest.resetModules() + require() to control the global before each load.

const {validateMovement} = require('../../../functions/movements/domain/validateMovement');
const {
  ACCEPTED_EMAILS, REFUSED_EMAILS, REFUSED_CHARACTERS, EMAILS_WITH_BLANKS, PROBED_EMAILS, LEFT_OPEN_EMAILS, inEveryPlace,
} = require('../../../functions/auth/testing/emailCases');

const makeConf = () => ({
  enabledFlightTypes: {0: 'private', 1: 'instruction'},
  aerodrome: {
    runways: {0: {name: '10'}, 1: {name: '28'}},
    departureRoutes: {0: {name: 'north'}, 1: {name: 'south'}},
    arrivalRoutes: {0: {name: 'north'}, 1: {name: 'south'}}
  }
});

describe('components', () => {
  describe('wizards/validate', () => {
    let validate;

    beforeEach(() => {
      global.__CONF__ = makeConf();
      jest.resetModules();
      validate = require('./validate').default;
    });

    describe('basic required field validation', () => {
      it('returns error for missing immatriculation', () => {
        const validateFn = validate('departure', ['immatriculation'], []);
        const errors = validateFn({});
        expect(errors.immatriculation).toBeDefined();
      });

      it('returns no error when immatriculation is present and valid', () => {
        const validateFn = validate('departure', ['immatriculation'], []);
        const errors = validateFn({immatriculation: 'HBKOF'});
        expect(errors.immatriculation).toBeUndefined();
      });

      it('returns error for immatriculation with invalid characters', () => {
        const validateFn = validate('departure', ['immatriculation'], []);
        const errors = validateFn({immatriculation: 'HB-KOF'});
        expect(errors.immatriculation).toBeDefined();
      });
    });

    describe('mtow integer validation', () => {
      it('returns error for non-integer mtow', () => {
        const validateFn = validate('departure', ['mtow'], []);
        const errors = validateFn({mtow: 1.5});
        expect(errors.mtow).toBeDefined();
      });

      it('returns no error for integer mtow', () => {
        const validateFn = validate('departure', ['mtow'], []);
        const errors = validateFn({mtow: 1000});
        expect(errors.mtow).toBeUndefined();
      });
    });

    describe('type-specific messages', () => {
      it('returns departure-specific message for time field', () => {
        const validateFn = validate('departure', ['time'], []);
        const errors = validateFn({});
        expect(errors.time).toBeDefined();
        expect(typeof errors.time).toBe('string');
      });

      it('returns arrival-specific message for time field', () => {
        const validateFnDep = validate('departure', ['time'], []);
        const validateFnArr = validate('arrival', ['time'], []);
        const errorsDep = validateFnDep({});
        const errorsArr = validateFnArr({});
        // They should have different messages for departure vs arrival
        expect(errorsDep.time).not.toBe(errorsArr.time);
      });

      it('returns departure-specific message for location field', () => {
        const validateFn = validate('departure', ['location'], []);
        const errors = validateFn({});
        expect(errors.location).toBeDefined();
      });

      it('returns departure-specific message for runway field', () => {
        const validateFn = validate('departure', ['runway'], []);
        const errors = validateFn({});
        expect(errors.runway).toBeDefined();
      });
    });

    describe('hiddenFields exclusion', () => {
      it('excludes hidden fields from validation', () => {
        const validateFn = validate('departure', ['immatriculation', 'mtow'], ['mtow']);
        const errors = validateFn({});
        expect(errors.immatriculation).toBeDefined();
        expect(errors.mtow).toBeUndefined();
      });

      it('validates all fields when no hidden fields', () => {
        const validateFn = validate('departure', ['immatriculation', 'mtow'], []);
        const errors = validateFn({});
        expect(errors.immatriculation).toBeDefined();
        expect(errors.mtow).toBeDefined();
      });
    });

    describe('flightType validation', () => {
      it('returns error for flight type not in config', () => {
        const validateFn = validate('departure', ['flightType'], []);
        const errors = validateFn({flightType: 'commercial'});
        expect(errors.flightType).toBeDefined();
      });

      it('returns no error for enabled flight type', () => {
        const validateFn = validate('departure', ['flightType'], []);
        const errors = validateFn({flightType: 'private'});
        expect(errors.flightType).toBeUndefined();
      });
    });

    describe('runway validation', () => {
      it('returns error for unknown runway', () => {
        const validateFn = validate('departure', ['runway'], []);
        const errors = validateFn({runway: '99'});
        expect(errors.runway).toBeDefined();
      });

      it('returns no error for valid runway', () => {
        const validateFn = validate('departure', ['runway'], []);
        const errors = validateFn({runway: '10'});
        expect(errors.runway).toBeUndefined();
      });
    });

    describe('phone validation', () => {
      it('returns no error when phone is empty', () => {
        const validateFn = validate(null, ['phone'], []);
        const errors = validateFn({});
        expect(errors.phone).toBeUndefined();
      });

      it('returns no error for valid phone number', () => {
        const validateFn = validate(null, ['phone'], []);
        expect(validateFn({phone: '+41 79 123 45 67'}).phone).toBeUndefined();
        expect(validateFn({phone: '079 123 45 67'}).phone).toBeUndefined();
        expect(validateFn({phone: '+41791234567'}).phone).toBeUndefined();
        expect(validateFn({phone: '0791234567'}).phone).toBeUndefined();
      });

      it('returns error for invalid phone number', () => {
        const validateFn = validate(null, ['phone'], []);
        expect(validateFn({phone: 'abc'}).phone).toBeDefined();
        expect(validateFn({phone: '12'}).phone).toBeDefined();
      });
    });

    // The form must neither stop a pilot with the address they sign in with
    // nor let one through that the function then refuses
    describe('email validation', () => {
      const errorsOf = email => validate(null, ['email'], [])({email});
      const refused = () => ({email: require('../../i18n').default.t('validate.email')});

      it.each<string>(ACCEPTED_EMAILS)('accepts %s', email => {
        expect(errorsOf(email)).toEqual({});
      });

      it.each([
        ['that is missing', undefined], ['that is empty', ''], ['that is blank', ' '],
        ...REFUSED_EMAILS, ...EMAILS_WITH_BLANKS,
      ])('refuses one %s', (_, email) => {
        expect(errorsOf(email)).toEqual(refused());
      });

      it.each<string>([' ', ...REFUSED_CHARACTERS])('refuses one with %j, wherever it stands', character => {
        inEveryPlace(character).forEach(email =>
          expect([email, errorsOf(email)]).toEqual([email, refused()]));
      });

      it('accepts what the function accepts, and nothing else', () => {
        const accepts = email => Object.keys(errorsOf(email)).length === 0;
        const functionAccepts = email => !validateMovement('departure', {email}, {}).some(({field}) => field === 'email');

        expect([...PROBED_EMAILS, ...LEFT_OPEN_EMAILS].filter(email => accepts(email) !== functionAccepts(email))).toEqual([]);
      });
    });

    describe('getFilteredConfig (via validate)', () => {
      it('only validates requested fields', () => {
        // Only ask for immatriculation, not mtow
        const validateFn = validate('departure', ['immatriculation'], []);
        const errors = validateFn({});
        expect(Object.keys(errors)).toEqual(['immatriculation']);
      });

      it('validates empty field list returns no errors', () => {
        const validateFn = validate('departure', [], []);
        const errors = validateFn({});
        expect(Object.keys(errors)).toHaveLength(0);
      });
    });

    // The flight page offers only the flight types of the chosen category,
    // and the API refuses another one: a type picked before the category
    // changed, or stored with old data, must be chosen again.
    describe('flight type for the aircraft category', () => {
      beforeEach(() => {
        global.__CONF__ = {...makeConf(), enabledFlightTypes: {0: 'private', 1: 'instruction', 2: 'glider_private_winch'}};
        jest.resetModules();
        validate = require('./validate').default;
      });

      const flightTypeMessage = () => require('../../i18n').default.t('validate.flightType');

      it('refuses a flight type that is not offered for the aircraft category', () => {
        const errors = validate('departure', ['flightType'], [])({flightType: 'glider_private_winch', aircraftCategory: 'Flugzeug'});

        expect(errors).toEqual({flightType: flightTypeMessage()});
      });

      it('accepts a flight type offered for the category', () => {
        expect(validate('departure', ['flightType'], [])({flightType: 'private', aircraftCategory: 'Flugzeug'})).toEqual({});
        expect(validate('arrival', ['flightType'], [])({flightType: 'glider_private_winch', aircraftCategory: 'Segelflugzeug'}))
          .toEqual({});
      });

      it('leaves the flight type to the required check when it is empty', () => {
        const errors = validate('departure', ['flightType'], [])({aircraftCategory: 'Flugzeug'});

        expect(errors).toEqual({flightType: flightTypeMessage()});
        expect(Object.keys(errors)).toHaveLength(1);
      });

      it.each([undefined, '', 'Zeppelin'])('does not check the flight type against an empty or unknown category (%p)', aircraftCategory => {
        expect(validate('departure', ['flightType'], [])({flightType: 'glider_private_winch', aircraftCategory})).toEqual({});
      });

      it('leaves an unknown flight type to the allowed-values check', () => {
        const errors = validate('departure', ['flightType'], [])({flightType: 'space_flight', aircraftCategory: 'Flugzeug'});

        expect(errors).toEqual({flightType: flightTypeMessage()});
      });

      it('does not check the flight type on pages without it', () => {
        const values = {flightType: 'glider_private_winch', aircraftCategory: 'Flugzeug', immatriculation: 'HBKOF'};

        expect(validate('departure', ['immatriculation', 'aircraftCategory'], [])(values)).toEqual({});
      });

      it('checks the flight type also when the page validates other fields with it', () => {
        const values = {flightType: 'glider_private_winch', aircraftCategory: 'Flugzeug', runway: '10', departureRoute: 'north'};

        expect(validate('departure', ['flightType', 'runway', 'departureRoute'], [])(values))
          .toEqual({flightType: flightTypeMessage()});
      });
    });
  });
});
