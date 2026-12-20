'use strict';

const { mayReadInFull, toFullView, FULL_VIEW_FIELDS, CENTRAL_LOGIN_UID_PREFIX } = require('./fullView');
const domain = require('./index');
const { withOwnProto } = require('./testing/movementCases');

const OWNER = 'pilot@example.com';

const pilot = Object.freeze({
  uid: 'pilot-uid', email: OWNER, emailVerified: true, isAdmin: false, isGuest: false, isKiosk: false,
});

const ALL = Object.freeze({ all: true, uid: 'pilot-uid' });
const OWN_ONLY = Object.freeze({ all: false, uid: 'pilot-uid' });

const departure = (overrides = {}) => ({
  aircraftType: 'C172',
  dateTime: '2026-06-16T10:00:00.000Z',
  departureRoute: 'west',
  duration: '01:30',
  email: OWNER,
  firstname: 'Test',
  flightType: 'private',
  immatriculation: 'HBABC',
  lastname: 'Pilot',
  location: 'LSZH',
  mtow: 1000,
  aircraftCategory: 'Flugzeug',
  runway: '36',
  negativeTimestamp: -1781604000000,
  createdBy: OWNER,
  createdBy_orderKey: 'pilot@example%2Ecom_-1781604000000',
  ...overrides,
});

describe('fullView', () => {
  describe('mayReadInFull', () => {
    it('lets whoever reads all (shared access, admin, read access) read any movement', () => {
      expect(mayReadInFull(pilot, ALL, departure({ createdBy: 'someone@example.com' }))).toBe(true);
      expect(mayReadInFull(pilot, ALL, departure({ createdBy: undefined, createdBy_orderKey: undefined }))).toBe(true);
      expect(mayReadInFull(pilot, ALL, { anonymized: true, dateTime: '2026-06-16T10:00:00.000Z' })).toBe(true);
      const guest = { uid: 'guest', email: null, emailVerified: false, isAdmin: false, isGuest: true, isKiosk: false };
      expect(mayReadInFull(guest, { all: true, uid: 'guest' }, departure({ createdBy: 'someone@example.com' }))).toBe(true);
    });

    it('lets a caller read its own movement (createdBy exactly the token e-mail)', () => {
      expect(mayReadInFull(pilot, OWN_ONLY, departure())).toBe(true);
    });

    it('lets only a verified address own a movement', () => {
      expect(mayReadInFull({ ...pilot, emailVerified: false }, OWN_ONLY, departure())).toBe(false);
      expect(mayReadInFull({ ...pilot, emailVerified: undefined }, OWN_ONLY, departure())).toBe(false);
      expect(mayReadInFull({ ...pilot, emailVerified: 'true' }, OWN_ONLY, departure())).toBe(false);
      // Whoever reads all needs no proof of the address.
      expect(mayReadInFull({ ...pilot, emailVerified: false }, ALL, departure())).toBe(true);
    });

    it('compares createdBy exactly, as the rule', () => {
      expect(mayReadInFull(pilot, OWN_ONLY, departure({ createdBy: 'Pilot@example.com' }))).toBe(false);
      expect(mayReadInFull({ ...pilot, email: 'PILOT@example.com' }, OWN_ONLY, departure())).toBe(false);
      expect(mayReadInFull(pilot, OWN_ONLY, departure({ createdBy: ` ${OWNER}` }))).toBe(false);
    });

    it('refuses another\'s movement and an ownerless one to a pilot', () => {
      expect(mayReadInFull(pilot, OWN_ONLY, departure({ createdBy: 'someone@example.com' }))).toBe(false);
      expect(mayReadInFull(pilot, OWN_ONLY, departure({ createdBy: undefined }))).toBe(false);
      expect(mayReadInFull(pilot, OWN_ONLY, { anonymized: true })).toBe(false);
    });

    it('refuses a caller without an e-mail', () => {
      const noEmail = { ...pilot, email: null, emailVerified: false };
      expect(mayReadInFull(noEmail, OWN_ONLY, departure())).toBe(false);
      expect(mayReadInFull(noEmail, OWN_ONLY, departure({ createdBy: null }))).toBe(false);
      expect(mayReadInFull(noEmail, OWN_ONLY, departure({ createdBy: undefined }))).toBe(false);
      const undefinedEmail = { uid: 'phone-uid', isAdmin: false };
      expect(mayReadInFull(undefinedEmail, OWN_ONLY, departure({ createdBy: undefined }))).toBe(false);
    });

    it('refuses an empty e-mail, also against an empty createdBy', () => {
      const emptyEmail = { ...pilot, email: '' };
      expect(mayReadInFull(emptyEmail, OWN_ONLY, departure({ createdBy: '' }))).toBe(false);
    });

    it('refuses a token of the central login, even where it would read all', () => {
      const loginActor = { uid: `login:${'a'.repeat(8)}`, email: OWNER, emailVerified: true, isAdmin: false };
      expect(mayReadInFull(loginActor, ALL, departure())).toBe(false);
      expect(mayReadInFull(loginActor, OWN_ONLY, departure())).toBe(false);
      expect(mayReadInFull({ ...loginActor, isAdmin: true }, ALL, departure())).toBe(false);
    });

    it('refuses anything but a stored movement', () => {
      [null, undefined, [], [departure()], 'movement', 42, true].forEach(movement => {
        expect([movement, mayReadInFull(pilot, ALL, movement)]).toEqual([movement, false]);
      });
    });

    it('refuses an actor without a string uid', () => {
      expect(mayReadInFull(null, ALL, departure())).toBe(false);
      expect(mayReadInFull(undefined, ALL, departure())).toBe(false);
      expect(mayReadInFull({ email: OWNER }, ALL, departure())).toBe(false);
      expect(mayReadInFull({ uid: 42, email: OWNER }, ALL, departure())).toBe(false);
      expect(mayReadInFull({ uid: null, email: OWNER }, OWN_ONLY, departure())).toBe(false);
      expect(mayReadInFull('pilot-uid', ALL, departure())).toBe(false);
    });

    it('reads createdBy as an own property only', () => {
      const inherited = Object.create({ createdBy: OWNER });
      inherited.dateTime = '2026-06-16T10:00:00.000Z';
      expect(mayReadInFull(pilot, OWN_ONLY, inherited)).toBe(false);
      expect(mayReadInFull(pilot, OWN_ONLY, withOwnProto({ createdBy: OWNER }, { dateTime: '2026-06-16T10:00:00.000Z' })))
        .toBe(false);
    });

    it('takes reader.all only when it is true', () => {
      const foreign = departure({ createdBy: 'someone@example.com' });
      expect(mayReadInFull(pilot, null, foreign)).toBe(false);
      expect(mayReadInFull(pilot, undefined, foreign)).toBe(false);
      expect(mayReadInFull(pilot, { all: 'true' }, foreign)).toBe(false);
      expect(mayReadInFull(pilot, { all: 1 }, foreign)).toBe(false);
      expect(mayReadInFull(pilot, null, departure())).toBe(true);
    });
  });

  describe('toFullView', () => {
    it('gives type, key and every whitelisted field of a departure, type and key first', () => {
      const stored = departure({
        locationName: 'Zürich', locationCountry: 'CH', locationTimezone: 'Europe/Zurich',
        route: 'via HOC', carriageVoucher: 'yes', passengerCount: 0, phone: '+41 79 000 00 00',
        memberNr: '42', remarks: 'note', customsFormId: 'cf-1', customsFormUrl: 'https://customs.example.com/f/1',
        privacyPolicyAcceptedAt: '2026-06-16T09:00:00.000Z',
      });
      const view = toFullView('departure', '-Nabc123_XYZ-def4567', stored);

      expect(view).toEqual({
        type: 'departure',
        key: '-Nabc123_XYZ-def4567',
        aircraftType: 'C172',
        dateTime: '2026-06-16T10:00:00.000Z',
        departureRoute: 'west',
        duration: '01:30',
        email: OWNER,
        firstname: 'Test',
        flightType: 'private',
        immatriculation: 'HBABC',
        lastname: 'Pilot',
        location: 'LSZH',
        locationName: 'Zürich',
        locationCountry: 'CH',
        locationTimezone: 'Europe/Zurich',
        mtow: 1000,
        aircraftCategory: 'Flugzeug',
        runway: '36',
        route: 'via HOC',
        carriageVoucher: 'yes',
        passengerCount: 0,
        phone: '+41 79 000 00 00',
        memberNr: '42',
        remarks: 'note',
        createdBy: OWNER,
        customsFormId: 'cf-1',
        customsFormUrl: 'https://customs.example.com/f/1',
        privacyPolicyAcceptedAt: '2026-06-16T09:00:00.000Z',
      });
      expect(Object.keys(view).slice(0, 2)).toEqual(['type', 'key']);
    });

    it('gives the arrival fields, the payment method whole and the anonymized flag', () => {
      const paymentMethod = { method: 'invoice', status: 'completed', invoiceRecipientName: 'Club', email: 'club@example.com' };
      const stored = {
        aircraftType: 'C172', arrivalRoute: 'north', dateTime: '2026-06-16T10:00:00.000Z', flightType: 'private',
        immatriculation: 'HBABC', landingCount: 2, goAroundCount: 1, location: 'LSZH', mtow: 1000,
        aircraftCategory: 'Flugzeug', runway: '36', passengerCount: 1,
        landingFeeSingle: 20, landingFeeCode: 'A', landingFeeTotal: 40,
        goAroundFeeSingle: 10, goAroundFeeCode: 'G', goAroundFeeTotal: 10,
        feeTotalNet: 50, feeVat: 4.05, feeRoundingDifference: -0.05, feeTotalGross: 54,
        aircraftDataSource: 'register', paymentMethod, anonymized: true,
        negativeTimestamp: -1781604000000,
      };
      const view = toFullView('arrival', 'k1', stored);

      expect(view).toEqual({
        type: 'arrival', key: 'k1',
        aircraftType: 'C172', arrivalRoute: 'north', dateTime: '2026-06-16T10:00:00.000Z', flightType: 'private',
        immatriculation: 'HBABC', landingCount: 2, goAroundCount: 1, location: 'LSZH', mtow: 1000,
        aircraftCategory: 'Flugzeug', runway: '36', passengerCount: 1,
        landingFeeSingle: 20, landingFeeCode: 'A', landingFeeTotal: 40,
        goAroundFeeSingle: 10, goAroundFeeCode: 'G', goAroundFeeTotal: 10,
        feeTotalNet: 50, feeVat: 4.05, feeRoundingDifference: -0.05, feeTotalGross: 54,
        aircraftDataSource: 'register',
        paymentMethod: { method: 'invoice', status: 'completed', invoiceRecipientName: 'Club', email: 'club@example.com' },
        anonymized: true,
      });
      expect(Object.keys(view).slice(0, 2)).toEqual(['type', 'key']);
    });

    it('drops the internal, the API-only, unknown and stored type/key fields', () => {
      const stored = departure({
        associatedMovement: { type: 'arrival', key: 'a1' },
        own: true,
        homeBase: true,
        landingFeePayable: false,
        somethingElse: 'x',
        type: 'arrival',
        key: 'other-key',
      });
      const view = toFullView('departure', 'k1', stored);

      ['negativeTimestamp', 'createdBy_orderKey', 'associatedMovement', 'own', 'homeBase', 'landingFeePayable',
        'somethingElse'].forEach(field => {
        expect([field, Object.prototype.hasOwnProperty.call(view, field)]).toEqual([field, false]);
      });
      expect(view.type).toBe('departure');
      expect(view.key).toBe('k1');
      expect(stored.type).toBe('arrival');
    });

    it('omits null and undefined fields and keeps falsy values', () => {
      const view = toFullView('departure', 'k1', departure({ phone: null, remarks: undefined, passengerCount: 0, carriageVoucher: '' }));

      expect(Object.prototype.hasOwnProperty.call(view, 'phone')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(view, 'remarks')).toBe(false);
      expect(view.passengerCount).toBe(0);
      expect(view.carriageVoucher).toBe('');
    });

    it('keeps the departure fields off an arrival and the arrival fields off a departure', () => {
      const mixed = departure({ arrivalRoute: 'north', landingCount: 1, paymentMethod: { method: 'cash', status: 'completed' } });

      const asDeparture = toFullView('departure', 'k1', mixed);
      expect(asDeparture.departureRoute).toBe('west');
      expect(asDeparture.duration).toBe('01:30');
      expect(Object.prototype.hasOwnProperty.call(asDeparture, 'arrivalRoute')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(asDeparture, 'landingCount')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(asDeparture, 'paymentMethod')).toBe(false);

      const asArrival = toFullView('arrival', 'k1', mixed);
      expect(asArrival.arrivalRoute).toBe('north');
      expect(asArrival.landingCount).toBe(1);
      expect(Object.prototype.hasOwnProperty.call(asArrival, 'departureRoute')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(asArrival, 'duration')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(asArrival, 'route')).toBe(false);
    });

    it('copies own properties only', () => {
      const stored = Object.assign(Object.create({ remarks: 'inherited', firstname: 'Proto' }), { dateTime: '2026-06-16T10:00:00.000Z' });

      expect(toFullView('departure', 'k1', stored)).toEqual({ type: 'departure', key: 'k1', dateTime: '2026-06-16T10:00:00.000Z' });
    });

    it('leaves the stored movement unchanged', () => {
      const stored = departure();
      const before = JSON.parse(JSON.stringify(stored));
      toFullView('departure', 'k1', stored);
      expect(stored).toEqual(before);
    });
  });

  describe('FULL_VIEW_FIELDS', () => {
    // Written out (the stored fields the database rules allowed until PR
    // I3c, when the rules stopped describing the movement): a field added
    // to or dropped from the schema (validateMovement.js) changes what the
    // web app is given, so it must be a visible change here.
    const STORED_FIELDS = {
      departure: [
        'aircraftCategory', 'aircraftType', 'carriageVoucher', 'createdBy', 'customsFormId', 'customsFormUrl',
        'dateTime', 'departureRoute', 'duration', 'email', 'firstname', 'flightType', 'immatriculation', 'lastname',
        'location', 'locationCountry', 'locationName', 'locationTimezone', 'memberNr', 'mtow', 'passengerCount',
        'phone', 'privacyPolicyAcceptedAt', 'remarks', 'route', 'runway',
      ],
      arrival: [
        'aircraftCategory', 'aircraftDataSource', 'aircraftType', 'arrivalRoute', 'createdBy', 'customsFormId',
        'customsFormUrl', 'dateTime', 'email', 'feeRoundingDifference', 'feeTotalGross', 'feeTotalNet', 'feeVat',
        'firstname', 'flightType', 'goAroundCount', 'goAroundFeeCode', 'goAroundFeeSingle', 'goAroundFeeTotal',
        'immatriculation', 'landingCount', 'landingFeeCode', 'landingFeeSingle', 'landingFeeTotal', 'lastname',
        'location', 'locationCountry', 'locationName', 'locationTimezone', 'memberNr', 'mtow', 'passengerCount',
        'paymentMethod', 'phone', 'privacyPolicyAcceptedAt', 'remarks', 'runway',
      ],
    };

    it.each(['departure', 'arrival'])('lists the stored fields of a %s, plus anonymized (drift guard)', type => {
      expect([...FULL_VIEW_FIELDS[type]].sort()).toEqual([...STORED_FIELDS[type], 'anonymized'].sort());
      expect(new Set(FULL_VIEW_FIELDS[type]).size).toBe(FULL_VIEW_FIELDS[type].length);
    });

    it('never lists the internal fields, type or key', () => {
      ['departure', 'arrival'].forEach(type => {
        ['negativeTimestamp', 'createdBy_orderKey', 'type', 'key', 'own', 'associatedMovement', 'homeBase',
          'landingFeePayable', '$other'].forEach(field => {
          expect([type, field, FULL_VIEW_FIELDS[type].includes(field)]).toEqual([type, field, false]);
        });
      });
    });

    it('is frozen', () => {
      expect(Object.isFrozen(FULL_VIEW_FIELDS)).toBe(true);
      expect(Object.isFrozen(FULL_VIEW_FIELDS.departure)).toBe(true);
      expect(Object.isFrozen(FULL_VIEW_FIELDS.arrival)).toBe(true);
      expect(Object.keys(FULL_VIEW_FIELDS).sort()).toEqual(['arrival', 'departure']);
    });
  });

  describe('CENTRAL_LOGIN_UID_PREFIX', () => {
    // movementRoutes.spec.js asserts that it equals LOGIN_UID_PREFIX of
    // api/http/appAuth.js.
    it('is the prefix appAuth gives the uids of the central login', () => {
      expect(CENTRAL_LOGIN_UID_PREFIX).toBe('login:');
    });
  });

  describe('domain index', () => {
    it('exports the read and delete functions', () => {
      // eslint-disable-next-line global-require
      const { decideDelete, isSharedSession } = require('./decideDelete');
      // eslint-disable-next-line global-require
      const { isOwnerOrAdmin, mayActAsWriter } = require('./checkWriteAccess');
      expect(domain.mayReadInFull).toBe(mayReadInFull);
      expect(domain.toFullView).toBe(toFullView);
      expect(domain.FULL_VIEW_FIELDS).toBe(FULL_VIEW_FIELDS);
      expect(domain.decideDelete).toBe(decideDelete);
      expect(domain.isSharedSession).toBe(isSharedSession);
      expect(domain.isOwnerOrAdmin).toBe(isOwnerOrAdmin);
      expect(typeof isOwnerOrAdmin).toBe('function');
      expect(domain.mayActAsWriter).toBe(mayActAsWriter);
      expect(typeof mayActAsWriter).toBe('function');
    });
  });
});
