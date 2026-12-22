'use strict';

const { validateMovement, movementFieldNames } = require('./validateMovement');
const { REASONS } = require('./reasons');
const { loadVariant } = require('./testing/projectPolicies');
const { departureInput, arrivalInput, withOwnProto } = require('./testing/movementCases');
const {
  ACCEPTED_EMAILS, REFUSED_EMAILS, REFUSED_CHARACTERS, EMAILS_WITH_BLANKS, PROBED_EMAILS, LONG_EMAILS, inEveryPlace,
  isSignInEmail,
} = require('../../auth/testing/emailCases');

const { policy } = loadVariant('lsze');

const departure = overrides => ({
  negativeTimestamp: -1781604000000,
  ...departureInput(policy, overrides),
});

const arrival = overrides => ({
  negativeTimestamp: -1781604000000,
  ...arrivalInput(policy, overrides),
});

describe('movement domain', () => {
  describe('validateMovement', () => {
    it('accepts valid movements', () => {
      expect(validateMovement('departure', departure(), policy)).toEqual([]);
      expect(validateMovement('arrival', arrival(), policy)).toEqual([]);
    });

    it('throws for an unknown type or a movement that is not an object', () => {
      expect(() => validateMovement('landing', departure(), policy)).toThrow(TypeError);
      expect(() => validateMovement('toString', departure(), policy)).toThrow(TypeError);
      expect(() => validateMovement('departure', null, policy)).toThrow(TypeError);
      expect(() => validateMovement('departure', ['x'], policy)).toThrow(TypeError);
    });

    it('reports every problem, required fields first, then by field name', () => {
      const movement = departure({ mtow: 0, aircraftType: '', foo: 1 });
      delete movement.email;
      expect(validateMovement('departure', movement, policy)).toEqual([
        { field: 'email', reason: REASONS.REQUIRED },
        { field: 'aircraftType', reason: REASONS.EMPTY },
        { field: 'foo', reason: REASONS.UNKNOWN_FIELD },
        { field: 'mtow', reason: REASONS.MUST_BE_POSITIVE },
      ]);
    });

    describe('writtenFields', () => {
      const legacy = departure({ aircraftType: 'X'.repeat(30), legacyField: 1 });

      it('validates every field when omitted (a create)', () => {
        expect(validateMovement('departure', legacy, policy)).toEqual([
          { field: 'aircraftType', reason: REASONS.TOO_LONG },
          { field: 'legacyField', reason: REASONS.UNKNOWN_FIELD },
        ]);
      });

      it('validates only the written fields, like the database on update()', () => {
        expect(validateMovement('departure', legacy, policy, { writtenFields: ['remarks'] })).toEqual([]);
        expect(validateMovement('departure', legacy, policy, { writtenFields: ['aircraftType', 'aircraftType'] }))
          .toEqual([{ field: 'aircraftType', reason: REASONS.TOO_LONG }]);
      });

      it('always checks the required fields', () => {
        const movement = departure();
        delete movement.duration;
        expect(validateMovement('departure', movement, policy, { writtenFields: [] }))
          .toEqual([{ field: 'duration', reason: REASONS.REQUIRED }]);
      });

      it('does not validate removed fields', () => {
        expect(validateMovement('departure', departure(), policy, { writtenFields: ['remarks', 'foo'] })).toEqual([]);
      });

      // The Admin SDK writer refuses such a key (rtdbMovementRepository.js
      // assertWritable); the domain must not let it through, also as a
      // removal, where no field check runs.
      it.each(['a/b', 'paymentMethod/status', '$a', 'a.b', '', 'tab\there', '__proto__', 'x'.repeat(769)])(
        'rejects the removal of the key %j, which is no database key', key => {
          expect(validateMovement('arrival', arrival(), policy, { writtenFields: ['remarks', key] }))
            .toEqual([{ field: key, reason: REASONS.INVALID_KEY }]);
        });
    });

    it.each([
      'hasOwnProperty', 'valueOf', 'propertyIsEnumerable', '__defineGetter__',
      'toLocaleString', 'constructor', 'toString', 'isPrototypeOf', '__proto__',
    ])('reports the field %s as unknown, not as a check of Object.prototype', field => {
      const movement = departure();
      Object.defineProperty(movement, field, { value: 'x', enumerable: true });
      expect(validateMovement('departure', movement, policy))
        .toEqual([{ field, reason: REASONS.UNKNOWN_FIELD }]);
    });

    describe('own "__proto__" keys (JSON.parse input)', () => {
      it('does not read passengerCount through the prototype', () => {
        const movement = Object.setPrototypeOf(departure({ carriageVoucher: 'garbage' }), { passengerCount: 0 });
        expect(validateMovement('departure', movement, policy))
          .toEqual([{ field: 'carriageVoucher', reason: REASONS.NOT_ALLOWED }]);
      });

      it('does not read the payment method through the prototype', () => {
        const paymentMethod = Object.setPrototypeOf({ status: 'pending' }, { method: 'cash' });
        expect(validateMovement('arrival', arrival({ paymentMethod }), policy))
          .toEqual([{ field: 'paymentMethod.method', reason: REASONS.REQUIRED }]);
      });

      it('does not read the location through the prototype', () => {
        const movement = Object.setPrototypeOf(departure({ departureRoute: 'circuits' }), { location: policy.icao });
        delete movement.location;
        expect(validateMovement('departure', movement, policy)).toEqual([
          { field: 'location', reason: REASONS.REQUIRED },
          { field: 'departureRoute', reason: REASONS.CIRCUITS_NOT_LOCAL },
        ]);
      });

      // Refused although extra children are allowed here: no client sends
      // the key, and stored it would be a prototype for some readers.
      it('rejects the key inside paymentMethod even with a method', () => {
        const paymentMethod = withOwnProto({ x: 1 }, { method: 'cash' });
        expect(validateMovement('arrival', arrival({ paymentMethod }), policy))
          .toEqual([{ field: 'paymentMethod', reason: REASONS.INVALID_KEY }]);
      });
    });

    describe('keys of nested values', () => {
      it.each(['a.b', 'a/b', '$a', 'a#', 'a[0]', 'x]', '', 'tab\there', 'del\u007f'])('rejects the key %j', key => {
        const movement = arrival({ paymentMethod: { method: 'cash', [key]: 'x' } });
        expect(validateMovement('arrival', movement, policy))
          .toEqual([{ field: 'paymentMethod', reason: REASONS.INVALID_KEY }]);
      });

      it('rejects invalid keys at any depth and in any object value', () => {
        const movement = departure({ passengerCount: 0, carriageVoucher: { ok: { 'a.b': 1 } } });
        expect(validateMovement('departure', movement, policy))
          .toEqual([{ field: 'carriageVoucher', reason: REASONS.INVALID_KEY }]);
      });

      it('allows keys up to 768 UTF-8 bytes', () => {
        const atLimit = arrival({ paymentMethod: { method: 'cash', ['ä'.repeat(384)]: 1 } });
        const overLimit = arrival({ paymentMethod: { method: 'cash', ['ä'.repeat(384) + 'a']: 1 } });
        const emoji = arrival({ paymentMethod: { method: 'cash', ['\u{1F6E9}'.repeat(192)]: 1 } });
        // Rewritten unchanged over the stored value: the payment method is
        // the server's, only its keys are under test here.
        expect(validateMovement('arrival', atLimit, policy, { existing: atLimit })).toEqual([]);
        expect(validateMovement('arrival', emoji, policy, { existing: emoji })).toEqual([]);
        expect(validateMovement('arrival', overLimit, policy, { existing: overLimit }))
          .toEqual([{ field: 'paymentMethod', reason: REASONS.INVALID_KEY }]);
      });
    });

    // Pilots record their movements with the address they sign in with
    describe('email', () => {
      const errorsOf = email => [
        validateMovement('departure', departure({ email }), policy),
        validateMovement('arrival', arrival({ email }), policy),
      ];
      const ACCEPTED = [[], []];
      const REFUSED = [
        [{ field: 'email', reason: REASONS.INVALID_FORMAT }],
        [{ field: 'email', reason: REASONS.INVALID_FORMAT }],
      ];

      it.each(ACCEPTED_EMAILS)('accepts %s', email => {
        expect(errorsOf(email)).toEqual(ACCEPTED);
      });

      it.each([
        ['that is empty', ''], ['that is blank', ' '], ...REFUSED_EMAILS, ...EMAILS_WITH_BLANKS,
      ])('refuses one %s', (label, email) => {
        expect(errorsOf(email)).toEqual(REFUSED);
      });

      it.each([' ', ...REFUSED_CHARACTERS])('refuses one with %j, wherever it stands', character => {
        inEveryPlace(character).forEach(email =>
          expect([email, errorsOf(email)]).toEqual([email, REFUSED]));
      });

      it('accepts what a pilot can sign in with, and nothing else', () => {
        const accepts = email => errorsOf(email).flat().length === 0;
        // The sign-in also takes one with blanks around it
        const expected = email => isSignInEmail(email) && email === email.trim();

        expect([...PROBED_EMAILS, ...LONG_EMAILS].filter(email => accepts(email) !== expected(email))).toEqual([]);
      });
    });

    describe('the payment method is the server\'s', () => {
      const NOT_ALLOWED = [{ field: 'paymentMethod', reason: REASONS.NOT_ALLOWED }];
      const storedWith = paymentMethod => arrival(paymentMethod === undefined ? {} : { paymentMethod });
      // An update of the stored arrival: writes `input`, validated as the
      // merged movement with the written fields, against the stored one.
      const update = (storedPaymentMethod, input) => {
        const existing = storedWith(storedPaymentMethod);
        const movement = { ...existing, ...input };
        Object.keys(input).forEach(field => {
          if (input[field] === null) {
            delete movement[field];
          }
        });
        return validateMovement('arrival', movement, policy, { writtenFields: Object.keys(input), existing });
      };

      it('refuses a create with a payment method', () => {
        expect(validateMovement('arrival', arrival({ paymentMethod: { method: 'cash' } }), policy, { existing: null }))
          .toEqual(NOT_ALLOWED);
        expect(validateMovement('arrival', arrival({ paymentMethod: { method: 'checkout', status: 'pending' } }), policy))
          .toEqual(NOT_ALLOWED);
      });

      it('counts a missing stored movement as nothing stored', () => {
        const movement = arrival({ paymentMethod: { method: 'cash' } });
        expect(validateMovement('arrival', movement, policy, { writtenFields: ['paymentMethod'] })).toEqual(NOT_ALLOWED);
        expect(validateMovement('arrival', movement, policy, { writtenFields: ['paymentMethod'], existing: undefined }))
          .toEqual(NOT_ALLOWED);
      });

      it('accepts the stored payment method rewritten unchanged', () => {
        expect(update({ method: 'checkout', status: 'pending' }, { paymentMethod: { method: 'checkout', status: 'pending' } }))
          .toEqual([]);
        expect(update({ method: 'invoice', invoiceRecipientName: 'Fluggruppe A' },
          { paymentMethod: { method: 'invoice', invoiceRecipientName: 'Fluggruppe A' }, remarks: 'x' })).toEqual([]);
        expect(update({ method: 'cash' }, { paymentMethod: { method: 'cash' } })).toEqual([]);
      });

      it('accepts another child next to the unchanged method, status and recipient', () => {
        expect(update({ method: 'checkout', status: 'pending' }, { paymentMethod: { method: 'checkout', status: 'pending', note: 'x' } }))
          .toEqual([]);
      });

      it('accepts changes of other fields next to a stored payment method', () => {
        expect(update({ method: 'checkout', status: 'completed' }, { remarks: 'x' })).toEqual([]);
      });

      it.each([
        ['marking it completed', { method: 'checkout', status: 'pending' }, { method: 'checkout', status: 'completed' }],
        ['dropping the pending status', { method: 'checkout', status: 'pending' }, { method: 'checkout' }],
        ['changing the method', { method: 'cash' }, { method: 'invoice', invoiceRecipientName: 'Fluggruppe A' }],
        ['changing the recipient', { method: 'invoice', invoiceRecipientName: 'Fluggruppe A' }, { method: 'invoice', invoiceRecipientName: 'Firma B' }],
        ['setting one where none is stored', undefined, { method: 'cash' }],
        ['setting a pending one where none is stored', undefined, { method: 'checkout', status: 'pending' }],
        ['completing a terminal payment', { method: 'card', status: 'pending' }, { method: 'card', status: 'completed' }],
        ['replacing a stored value that is not an object', 'cash', { method: 'cash' }],
      ])('refuses %s', (label, storedPaymentMethod, paymentMethod) => {
        expect(update(storedPaymentMethod, { paymentMethod })).toEqual(NOT_ALLOWED);
      });

      it('refuses removing the stored payment method, after the field errors', () => {
        expect(update({ method: 'cash' }, { paymentMethod: null })).toEqual(NOT_ALLOWED);
        expect(update({ method: 'cash' }, { paymentMethod: null, mtow: -1 })).toEqual([
          { field: 'mtow', reason: REASONS.MUST_BE_POSITIVE },
          ...NOT_ALLOWED,
        ]);
      });

      it('accepts removing a payment method where none is stored', () => {
        expect(update(undefined, { paymentMethod: null })).toEqual([]);
      });

      it('refuses an empty object over a stored payment method', () => {
        expect(update({ method: 'cash' }, { paymentMethod: {} }))
          .toEqual([{ field: 'paymentMethod.method', reason: REASONS.REQUIRED }]);
      });

      it('reports a shape error alone', () => {
        expect(update({ method: 'cash' }, { paymentMethod: { method: 'gold' } }))
          .toEqual([{ field: 'paymentMethod.method', reason: REASONS.NOT_ALLOWED }]);
        expect(validateMovement('arrival', arrival({ paymentMethod: 'cash' }), policy))
          .toEqual([{ field: 'paymentMethod', reason: REASONS.NOT_AN_OBJECT }]);
      });

      it('does not read the stored payment method through the prototype', () => {
        const existing = Object.setPrototypeOf(arrival(), { paymentMethod: { method: 'cash' } });
        expect(validateMovement('arrival', arrival({ paymentMethod: { method: 'cash' } }), policy,
          { writtenFields: ['paymentMethod'], existing })).toEqual(NOT_ALLOWED);
      });

      it('leaves departures alone', () => {
        expect(validateMovement('departure', departure(), policy, { existing: departure() })).toEqual([]);
      });
    });

    it('accepts any customs form URL under an empty base URL', () => {
      expect(validateMovement('departure', departure({ customsFormUrl: 'x' }), policy, { customsBaseUrl: '' }))
        .toEqual([]);
    });

    it('accepts circuits anywhere when the project configures a route of that name', () => {
      const withCircuits = { ...policy, departureRoutes: [...policy.departureRoutes, 'circuits'] };
      expect(validateMovement('departure', departure({ departureRoute: 'circuits' }), withCircuits)).toEqual([]);
      expect(validateMovement('departure', departure({ departureRoute: 'circuits' }), policy))
        .toEqual([{ field: 'departureRoute', reason: REASONS.CIRCUITS_NOT_LOCAL }]);
    });

    it('checks circuits against the resulting location', () => {
      const movement = departure({ departureRoute: 'circuits', location: 42 });
      expect(validateMovement('departure', movement, policy)).toEqual([
        { field: 'departureRoute', reason: REASONS.CIRCUITS_NOT_LOCAL },
        { field: 'location', reason: REASONS.NOT_A_STRING },
      ]);
    });

    it('rejects non-finite numbers', () => {
      expect(validateMovement('departure', departure({ mtow: Infinity }), policy))
        .toEqual([{ field: 'mtow', reason: REASONS.NOT_A_NUMBER }]);
      expect(validateMovement('departure', departure({ negativeTimestamp: NaN }), policy))
        .toEqual([{ field: 'negativeTimestamp', reason: REASONS.NOT_A_NUMBER }]);
    });

    it('validates the server-owned fields too', () => {
      expect(validateMovement('departure', departure({ createdBy: 5, createdBy_orderKey: 'x'.repeat(321) }), policy))
        .toEqual([
          { field: 'createdBy', reason: REASONS.NOT_A_STRING },
          { field: 'createdBy_orderKey', reason: REASONS.TOO_LONG },
        ]);
    });

    it('does not mutate the movement', () => {
      const movement = arrival({ paymentMethod: { method: 'cash' } });
      const copy = JSON.parse(JSON.stringify(movement));
      validateMovement('arrival', movement, policy, { writtenFields: Object.keys(movement) });
      expect(movement).toEqual(copy);
    });
  });

  describe('movementFieldNames', () => {
    it('lists the fields of the departure schema', () => {
      expect([...movementFieldNames('departure')].sort()).toEqual([
        'aircraftCategory', 'aircraftType', 'carriageVoucher', 'createdBy', 'createdBy_orderKey',
        'customsFormId', 'customsFormUrl', 'dateTime', 'departureRoute', 'duration', 'email', 'firstname',
        'flightType', 'immatriculation', 'lastname', 'location', 'locationCountry', 'locationName',
        'locationTimezone', 'memberNr', 'mtow', 'negativeTimestamp', 'passengerCount', 'phone',
        'privacyPolicyAcceptedAt', 'remarks', 'route', 'runway',
      ]);
    });

    it('lists the fields of the arrival schema', () => {
      expect([...movementFieldNames('arrival')].sort()).toEqual([
        'aircraftCategory', 'aircraftDataSource', 'aircraftType', 'arrivalRoute', 'createdBy',
        'createdBy_orderKey', 'customsFormId', 'customsFormUrl', 'dateTime', 'email', 'feeRoundingDifference',
        'feeTotalGross', 'feeTotalNet', 'feeVat', 'firstname', 'flightType', 'goAroundCount', 'goAroundFeeCode',
        'goAroundFeeSingle', 'goAroundFeeTotal', 'immatriculation', 'landingCount', 'landingFeeCode',
        'landingFeeSingle', 'landingFeeTotal', 'lastname', 'location', 'locationCountry', 'locationName',
        'locationTimezone', 'memberNr', 'mtow', 'negativeTimestamp', 'passengerCount', 'paymentMethod', 'phone',
        'privacyPolicyAcceptedAt', 'remarks', 'runway',
      ]);
    });

    it('accepts every listed field and rejects any other as unknown', () => {
      ['departure', 'arrival'].forEach(type => {
        const input = type === 'departure' ? departure() : arrival();
        movementFieldNames(type).forEach(field => {
          const errors = validateMovement(type, input, policy, { writtenFields: [field] });
          expect([type, field, errors.filter(error => error.reason === REASONS.UNKNOWN_FIELD)]).toEqual([type, field, []]);
        });
      });
    });

    it('returns a frozen list', () => {
      expect(Object.isFrozen(movementFieldNames('departure'))).toBe(true);
      expect(Object.isFrozen(movementFieldNames('arrival'))).toBe(true);
    });

    it.each(['departures', 'movement', '', undefined, '__proto__', 'constructor'])('throws for the type %p', type => {
      expect(() => movementFieldNames(type)).toThrow(TypeError);
    });
  });
});
