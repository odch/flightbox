/** @jest-environment node */
'use strict';

const { LIST_VIEW_FIELDS, toListView, toListRow } = require('./listView');
const { toFullView } = require('./fullView');
const { toOrderKey } = require('./orderKey');
const domain = require('./index');

const OWNER = 'hans.muster@example.com';
const KEY = '-Nabc123_XYZ';
const NEGATIVE_TIMESTAMP = -Date.parse('2026-12-17T10:20:00.000Z');

// The fields the app shows of a movement (MovementHeader, MovementDetails,
// Movement), written out here.
const BOTH = [
  'dateTime', 'immatriculation', 'aircraftType', 'aircraftCategory', 'mtow', 'lastname', 'firstname', 'email',
  'phone', 'passengerCount', 'location', 'locationName', 'locationCountry', 'flightType', 'runway', 'remarks',
  'anonymized',
];
const SHOWN = {
  departure: [...BOTH, 'carriageVoucher', 'duration', 'departureRoute', 'route'],
  arrival: [...BOTH, 'landingCount', 'goAroundCount', 'arrivalRoute', 'landingFeeTotal', 'goAroundFeeTotal',
    'feeTotalGross', 'paymentMethod'],
};
const CONDITIONAL = ['memberNr', 'customsFormId', 'customsFormUrl'];
const NEVER = [
  'createdBy', 'createdBy_orderKey', 'negativeTimestamp', 'privacyPolicyAcceptedAt', 'locationTimezone',
  'aircraftDataSource', 'landingFeeSingle', 'landingFeeCode', 'goAroundFeeSingle', 'goAroundFeeCode', 'feeTotalNet',
  'feeVat', 'feeRoundingDifference', 'unknownChild',
];

const common = {
  dateTime: '2026-12-17T10:20:00.000Z',
  immatriculation: 'HBKOF',
  aircraftType: 'DR40',
  aircraftCategory: 'Flugzeug',
  mtow: 1000,
  lastname: 'Muster',
  firstname: 'Hans',
  email: OWNER,
  phone: '+41 79 123 45 67',
  passengerCount: 1,
  location: 'LSZR',
  locationName: 'St. Gallen-Altenrhein',
  locationCountry: 'CH',
  flightType: 'private',
  runway: '24',
  remarks: 'Remarks',
  memberNr: '4711',
  customsFormId: 'form-1',
  customsFormUrl: 'https://customs.example.com/f/1',
  negativeTimestamp: NEGATIVE_TIMESTAMP,
  createdBy: OWNER,
  createdBy_orderKey: toOrderKey(OWNER, NEGATIVE_TIMESTAMP),
  privacyPolicyAcceptedAt: '2026-12-17T10:00:00.000Z',
  locationTimezone: 'Europe/Zurich',
  unknownChild: 'secret@hidden.example',
};

const departure = (overrides = {}) => ({
  ...common,
  carriageVoucher: 'no',
  duration: '01:00',
  departureRoute: 'south',
  route: 'via Säntis',
  ...overrides,
});

const arrival = (overrides = {}) => ({
  ...common,
  landingCount: 2,
  goAroundCount: 1,
  arrivalRoute: 'north',
  landingFeeSingle: 20,
  landingFeeCode: 'L1',
  landingFeeTotal: 40,
  goAroundFeeSingle: 10,
  goAroundFeeCode: 'G1',
  goAroundFeeTotal: 10,
  feeTotalNet: 46.3,
  feeVat: 3.7,
  feeRoundingDifference: 0,
  feeTotalGross: 50,
  aircraftDataSource: 'register',
  paymentMethod: { method: 'invoice', invoiceRecipientName: 'Secret Club' },
  ...overrides,
});

const PERSONAL = { maskContactInformation: false, memberManagement: false, sharedAccess: false };
const SHARED_MASKED = { maskContactInformation: true, memberManagement: true, sharedAccess: true };

describe('functions', () => {
  describe('movements/domain/listView', () => {
    describe('LIST_VIEW_FIELDS', () => {
      it('holds the shown fields of each type and none of the hidden ones', () => {
        ['departure', 'arrival'].forEach(type => {
          expect(LIST_VIEW_FIELDS[type]).toEqual(expect.arrayContaining(SHOWN[type]));
          NEVER.forEach(field => expect(LIST_VIEW_FIELDS[type]).not.toContain(field));
        });
        expect(LIST_VIEW_FIELDS.departure).not.toContain('landingCount');
        expect(LIST_VIEW_FIELDS.arrival).not.toContain('departureRoute');
      });
    });

    describe('toListView', () => {
      it('gives a departure the shown fields, as stored', () => {
        expect(toListView('departure', KEY, departure(), PERSONAL)).toEqual({
          type: 'departure',
          key: KEY,
          dateTime: '2026-12-17T10:20:00.000Z',
          immatriculation: 'HBKOF',
          aircraftType: 'DR40',
          aircraftCategory: 'Flugzeug',
          mtow: 1000,
          lastname: 'Muster',
          firstname: 'Hans',
          email: OWNER,
          phone: '+41 79 123 45 67',
          passengerCount: 1,
          location: 'LSZR',
          locationName: 'St. Gallen-Altenrhein',
          locationCountry: 'CH',
          flightType: 'private',
          runway: '24',
          remarks: 'Remarks',
          carriageVoucher: 'no',
          duration: '01:00',
          departureRoute: 'south',
          route: 'via Säntis',
        });
      });

      it('gives an arrival the shown fields and only whether a payment is pending', () => {
        expect(toListView('arrival', KEY, arrival({ paymentMethod: { method: 'card', status: 'pending' } }), PERSONAL))
          .toEqual({
            type: 'arrival',
            key: KEY,
            dateTime: '2026-12-17T10:20:00.000Z',
            immatriculation: 'HBKOF',
            aircraftType: 'DR40',
            aircraftCategory: 'Flugzeug',
            mtow: 1000,
            lastname: 'Muster',
            firstname: 'Hans',
            email: OWNER,
            phone: '+41 79 123 45 67',
            passengerCount: 1,
            location: 'LSZR',
            locationName: 'St. Gallen-Altenrhein',
            locationCountry: 'CH',
            flightType: 'private',
            runway: '24',
            remarks: 'Remarks',
            landingCount: 2,
            goAroundCount: 1,
            arrivalRoute: 'north',
            landingFeeTotal: 40,
            goAroundFeeTotal: 10,
            feeTotalGross: 50,
            paymentMethod: { status: 'pending' },
          });
      });

      it('reduces any other stored payment method to an empty object', () => {
        expect(toListView('arrival', KEY, arrival(), PERSONAL).paymentMethod).toEqual({});
        expect(toListView('arrival', KEY, arrival({ paymentMethod: { method: 'cash' } }), PERSONAL).paymentMethod)
          .toEqual({});
        expect(toListView('arrival', KEY, arrival({ paymentMethod: { method: 'card', status: 'completed' } }), PERSONAL)
          .paymentMethod).toEqual({});
      });

      it('leaves the payment method out when none is stored', () => {
        expect(toListView('arrival', KEY, arrival({ paymentMethod: undefined }), PERSONAL)).not.toHaveProperty('paymentMethod');
        expect(toListView('arrival', KEY, arrival({ paymentMethod: null }), PERSONAL)).not.toHaveProperty('paymentMethod');
      });

      it('never delivers a hidden or unknown field, nor the payment details', () => {
        ['departure', 'arrival'].forEach(type => {
          const movement = type === 'departure' ? departure() : arrival();
          [PERSONAL, SHARED_MASKED].forEach(policy => {
            const view = toListView(type, KEY, movement, policy);
            NEVER.forEach(field => expect(view).not.toHaveProperty(field));
            const json = JSON.stringify(view);
            expect(json).not.toContain('secret@hidden.example');
            expect(json).not.toContain('Secret Club');
            expect(json).not.toContain('invoice');
            expect(json).not.toContain('register');
            expect(json).not.toContain('Europe/Zurich');
          });
        });
      });

      it('keeps every key within the shown fields', () => {
        ['departure', 'arrival'].forEach(type => {
          const movement = type === 'departure' ? departure({ anonymized: true }) : arrival({ anonymized: true });
          [PERSONAL, SHARED_MASKED].forEach(policy => {
            const keys = Object.keys(toListView(type, KEY, movement, policy));
            const allowed = ['type', 'key', ...SHOWN[type], ...CONDITIONAL];
            expect(keys.filter(field => !allowed.includes(field))).toEqual([]);
          });
        });
      });

      it('masks e-mail and phone when the project masks contact information', () => {
        const view = toListView('departure', KEY, departure({ email: 'test@example.com', phone: '0790000000' }),
          SHARED_MASKED);

        expect(view.email).toBe('t**t@e*****e.com');
        expect(view.phone).toBe('********00');
        expect(view.firstname).toBe('Hans');
      });

      it('leaves e-mail and phone as stored otherwise', () => {
        const view = toListView('departure', KEY, departure({ email: 'test@example.com', phone: '0790000000' }), {
          ...SHARED_MASKED, maskContactInformation: false,
        });

        expect(view.email).toBe('test@example.com');
        expect(view.phone).toBe('0790000000');
      });

      it('delivers the member number only with member management', () => {
        expect(toListView('departure', KEY, departure(), { ...PERSONAL, memberManagement: true }).memberNr).toBe('4711');
        expect(toListView('departure', KEY, departure(), PERSONAL)).not.toHaveProperty('memberNr');
        expect(toListView('arrival', KEY, arrival(), { ...SHARED_MASKED, memberManagement: false }))
          .not.toHaveProperty('memberNr');
      });

      it('delivers the customs fields only where access is shared', () => {
        const shared = toListView('arrival', KEY, arrival(), { ...PERSONAL, sharedAccess: true });
        expect(shared.customsFormId).toBe('form-1');
        expect(shared.customsFormUrl).toBe('https://customs.example.com/f/1');

        const personal = toListView('arrival', KEY, arrival(), PERSONAL);
        expect(personal).not.toHaveProperty('customsFormId');
        expect(personal).not.toHaveProperty('customsFormUrl');
      });

      it('delivers the anonymized flag', () => {
        expect(toListView('departure', KEY, departure({ anonymized: true }), PERSONAL).anonymized).toBe(true);
        expect(toListView('departure', KEY, departure(), PERSONAL)).not.toHaveProperty('anonymized');
      });

      it('leaves null and undefined values out', () => {
        const view = toListView('departure', KEY, departure({ remarks: null, phone: null, route: undefined }), SHARED_MASKED);

        expect(view).not.toHaveProperty('remarks');
        expect(view).not.toHaveProperty('phone');
        expect(view).not.toHaveProperty('route');
      });

      it('reads own properties only', () => {
        const movement = Object.assign(Object.create({ email: 'secret@proto.example', remarks: 'secret' }), {
          dateTime: '2026-12-17T10:20:00.000Z',
          immatriculation: 'HBKOF',
        });

        const view = toListView('departure', KEY, movement, PERSONAL);

        expect(view).toEqual({ type: 'departure', key: KEY, dateTime: '2026-12-17T10:20:00.000Z', immatriculation: 'HBKOF' });
      });

      it('ignores a stored __proto__ child', () => {
        const movement = JSON.parse('{"__proto__": {"email": "secret@proto.example"}, "immatriculation": "HBKOF"}');

        const view = toListView('departure', KEY, movement, PERSONAL);

        expect(view).toEqual({ type: 'departure', key: KEY, immatriculation: 'HBKOF' });
        expect(JSON.stringify(view)).not.toContain('secret');
      });
    });

    describe('toListRow', () => {
      const association = { type: 'arrival', key: 'a1' };

      it('gives an admin the full view of another\'s movement', () => {
        const movement = departure({ createdBy: 'other@example.com' });

        expect(toListRow('departure', KEY, movement, {
          viewer: { admin: true, email: 'admin@example.com' }, viewPolicy: SHARED_MASKED, association,
        })).toEqual({ ...toFullView('departure', KEY, movement), associatedMovement: association });
      });

      it('gives an admin of the app\'s UI (the login flag) the full view where access is shared', () => {
        const movement = arrival({ createdBy: 'other@example.com', paymentMethod: { method: 'cash' } });

        const row = toListRow('arrival', KEY, movement, {
          viewer: { admin: false, loginAdmin: true, email: null }, viewPolicy: SHARED_MASKED, association: null,
        });

        expect(row).toEqual({ ...toFullView('arrival', KEY, movement), associatedMovement: null });
        expect(row.paymentMethod).toEqual({ method: 'cash' });
      });

      it('gives an admin of the app\'s UI only the list view where logins are personal', () => {
        const movement = arrival({ createdBy: 'other@example.com' });

        expect(toListRow('arrival', KEY, movement, {
          viewer: { admin: false, loginAdmin: true, email: null }, viewPolicy: PERSONAL, association: null,
        })).toEqual({ ...toListView('arrival', KEY, movement, PERSONAL), associatedMovement: null });
      });

      it('takes only a login flag of exactly true', () => {
        const movement = arrival({ createdBy: 'other@example.com' });

        expect(toListRow('arrival', KEY, movement, {
          viewer: { admin: false, loginAdmin: 'true', email: null }, viewPolicy: SHARED_MASKED, association: null,
        })).toEqual({ ...toListView('arrival', KEY, movement, SHARED_MASKED), associatedMovement: null });
      });

      it('gives the owner the full view, comparing the address exactly', () => {
        const movement = arrival();

        const own = toListRow('arrival', KEY, movement, {
          viewer: { admin: false, email: OWNER }, viewPolicy: SHARED_MASKED, association: null,
        });
        expect(own).toEqual({ ...toFullView('arrival', KEY, movement), associatedMovement: null });
        expect(own.createdBy).toBe(OWNER);
        expect(own.privacyPolicyAcceptedAt).toBe('2026-12-17T10:00:00.000Z');
        expect(own.email).toBe(OWNER);

        const otherCase = toListRow('arrival', KEY, movement, {
          viewer: { admin: false, email: OWNER.toUpperCase() }, viewPolicy: SHARED_MASKED, association: null,
        });
        expect(otherCase).toEqual({ ...toListView('arrival', KEY, movement, SHARED_MASKED), associatedMovement: null });
        expect(otherCase).not.toHaveProperty('createdBy');
      });

      it('gives the full own view where logins are personal only to a verified address', () => {
        const movement = arrival();

        expect(toListRow('arrival', KEY, movement, {
          viewer: { admin: false, email: OWNER, emailVerified: true }, viewPolicy: PERSONAL, association: null,
        })).toEqual({ ...toFullView('arrival', KEY, movement), associatedMovement: null });
        [false, undefined, 'true'].forEach(emailVerified => {
          const row = toListRow('arrival', KEY, movement, {
            viewer: { admin: false, email: OWNER, emailVerified }, viewPolicy: PERSONAL, association: null,
          });
          expect(row).toEqual({ ...toListView('arrival', KEY, movement, PERSONAL), associatedMovement: null });
          expect(row).not.toHaveProperty('privacyPolicyAcceptedAt');
        });
      });

      // Where access is shared every login reads every movement in full.
      it('gives the full own view where access is shared also to an unverified address', () => {
        const movement = arrival();

        expect(toListRow('arrival', KEY, movement, {
          viewer: { admin: false, email: OWNER, emailVerified: false }, viewPolicy: SHARED_MASKED, association: null,
        })).toEqual({ ...toFullView('arrival', KEY, movement), associatedMovement: null });
      });

      it('gives everybody else the list view', () => {
        const movement = departure();

        const row = toListRow('departure', KEY, movement, {
          viewer: { admin: false, email: 'reader@example.com' }, viewPolicy: SHARED_MASKED, association: { type: 'none' },
        });

        expect(row).toEqual({ ...toListView('departure', KEY, movement, SHARED_MASKED), associatedMovement: { type: 'none' } });
        expect(row).not.toHaveProperty('createdBy');
        expect(row).not.toHaveProperty('privacyPolicyAcceptedAt');
        expect(row.email).toBe('h*********r@e*****e.com');
      });

      it('gives a viewer without address the list view of an ownerless movement', () => {
        const movement = departure({ createdBy: undefined, createdBy_orderKey: undefined });

        expect(toListRow('departure', KEY, movement, {
          viewer: { admin: false, email: null }, viewPolicy: PERSONAL, association: null,
        })).toEqual({ ...toListView('departure', KEY, movement, PERSONAL), associatedMovement: null });
      });

      // A static login has no address (null); an empty or missing one never
      // matches a movement without an owner or with an empty createdBy.
      it.each([
        ['an empty address and an empty createdBy', '', { createdBy: '', createdBy_orderKey: '_' }],
        ['no address and no createdBy', undefined, { createdBy: undefined, createdBy_orderKey: undefined }],
        ['a null address and no createdBy', null, { createdBy: undefined, createdBy_orderKey: undefined }],
      ])('never takes %s for the owner\'s', (_, email, overrides) => {
        const movement = departure(overrides);

        const row = toListRow('departure', KEY, movement, {
          viewer: { admin: false, email }, viewPolicy: SHARED_MASKED, association: null,
        });

        expect(row).toEqual({ ...toListView('departure', KEY, movement, SHARED_MASKED), associatedMovement: null });
        expect(row).not.toHaveProperty('privacyPolicyAcceptedAt');
      });

      it('never takes an inherited createdBy as the owner\'s', () => {
        const movement = Object.assign(Object.create({ createdBy: OWNER }), { immatriculation: 'HBKOF' });

        expect(toListRow('departure', KEY, movement, {
          viewer: { admin: false, email: OWNER }, viewPolicy: PERSONAL, association: null,
        })).toEqual({ type: 'departure', key: KEY, immatriculation: 'HBKOF', associatedMovement: null });
      });

      it('always carries the associated movement, also null', () => {
        const row = toListRow('departure', KEY, departure(), {
          viewer: { admin: false, email: 'x@example.com' }, viewPolicy: PERSONAL, association: null,
        });

        expect(row).toHaveProperty('associatedMovement', null);
      });
    });

    it('is re-exported by the domain', () => {
      expect(domain.LIST_VIEW_FIELDS).toBe(LIST_VIEW_FIELDS);
      expect(domain.toListView).toBe(toListView);
      expect(domain.toListRow).toBe(toListRow);
    });
  });
});
