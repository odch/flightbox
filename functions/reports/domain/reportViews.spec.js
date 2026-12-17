'use strict';

const reportViews = require('./reportViews');

const {
  LANDING_FIELDS,
  INVOICE_FIELDS,
  INVOICED_METHODS,
  landingArrivalView,
  invoiceArrivalView,
} = reportViews;

// An arrival with every field the database rules allow, a payment method
// with what the card payment and the server add to it
const STORED_ARRIVAL = Object.freeze({
  aircraftCategory: 'Flugzeug',
  aircraftDataSource: 'register',
  aircraftType: 'C172',
  arrivalRoute: 'N',
  createdBy: 'pilot-uid',
  createdBy_orderKey: 'pilot-uid_-1773488400000',
  customsFormId: 'cf-2',
  customsFormUrl: 'https://customs.example.com/forms/cf-2',
  dateTime: '2026-03-14T11:40:00.000Z',
  email: 'max@example.com',
  feeRoundingDifference: 0,
  feeTotalGross: 20,
  feeTotalNet: 18.57,
  feeVat: 1.43,
  firstname: 'Max',
  flightType: 'private',
  goAroundCount: 0,
  goAroundFeeCode: 'GA1',
  goAroundFeeSingle: 0,
  goAroundFeeTotal: 0,
  immatriculation: 'HBKOF',
  landingCount: 2,
  landingFeeCode: 'L1',
  landingFeeSingle: 10,
  landingFeeTotal: 20,
  lastname: 'Muster',
  location: 'LSZH',
  locationCountry: 'CH',
  locationName: 'Zürich',
  locationTimezone: 'Europe/Zurich',
  memberNr: '4711',
  mtow: 750,
  negativeTimestamp: -1773488400000,
  passengerCount: 1,
  paymentMethod: Object.freeze({
    method: 'invoice',
    invoiceRecipientName: 'MG Ragaz',
    status: 'completed',
    checkoutSessionId: 'cs_test_1',
    paymentIntentId: 'pi_1',
  }),
  phone: '+41 79 123 45 67',
  privacyPolicyAcceptedAt: 1773488000000,
  remarks: 'Zwei Landungen',
  runway: '30',
});

const arrival = (fields = {}) => ({ key: '-Narr', value: { ...STORED_ARRIVAL, ...fields } });

describe('functions', () => {
  describe('reports/domain/reportViews', () => {
    describe('field lists', () => {
      // The airstat CSV comes from the engine (functions/reports/airstat),
      // which reads the movements itself: no view of its own
      it('has no airstat field lists or views', () => {
        expect(Object.keys(reportViews).sort()).toEqual([
          'INVOICED_METHODS', 'INVOICE_FIELDS', 'LANDING_FIELDS', 'invoiceArrivalView', 'landingArrivalView',
        ]);
      });

      it('lists the landings fields, without personal data', () => {
        expect(LANDING_FIELDS).toEqual(['immatriculation', 'mtow', 'landingCount']);
      });

      it('lists the invoice fields with exactly the personal fields the invoices print', () => {
        expect(INVOICE_FIELDS).toEqual(['dateTime', 'immatriculation', 'mtow', 'firstname', 'lastname', 'email',
          'flightType', 'feeTotalNet', 'feeVat', 'feeRoundingDifference', 'feeTotalGross', 'landingFeeTotal']);
      });

      it('lists the payment methods of the invoices', () => {
        expect(INVOICED_METHODS).toEqual(['cash', 'checkout', 'invoice']);
      });

      it('freezes every list, so no caller can widen a whitelist', () => {
        [LANDING_FIELDS, INVOICE_FIELDS, INVOICED_METHODS].forEach(list => expect(Object.isFrozen(list)).toBe(true));
      });
    });

    describe('landingArrivalView', () => {
      it('answers registration, MTOW and landings only', () => {
        expect(landingArrivalView(arrival())).toEqual({
          key: '-Narr',
          immatriculation: 'HBKOF',
          mtow: 750,
          landingCount: 2,
        });
      });

      it('answers what an arrival stores of these, without null', () => {
        expect(landingArrivalView({ key: '-Nmin', value: { immatriculation: 'HBXAB' } }))
          .toEqual({ key: '-Nmin', immatriculation: 'HBXAB' });
      });

      it('needs no dateTime', () => {
        expect(landingArrivalView({ key: '-Nn', value: { immatriculation: 'HBXAB', landingCount: 1 } }))
          .toEqual({ key: '-Nn', immatriculation: 'HBXAB', landingCount: 1 });
      });

      it('drops a landing count or MTOW of another type', () => {
        expect(landingArrivalView(arrival({ mtow: '750', landingCount: [2] })))
          .toEqual({ key: '-Narr', immatriculation: 'HBKOF', mtow: '750' });
        expect(landingArrivalView(arrival({ mtow: { kg: 750 }, landingCount: null })))
          .toEqual({ key: '-Narr', immatriculation: 'HBKOF' });
      });

      it.each([
        ['empty', ''],
        ['missing', undefined],
        ['a number', 7],
        ['an object', { value: 'HBKOF' }],
      ])('leaves out an arrival whose registration is %s, as the list skips it', (_, immatriculation) => {
        const { immatriculation: stored, ...rest } = STORED_ARRIVAL;
        const value = immatriculation === undefined ? rest : { ...rest, immatriculation };
        expect(landingArrivalView({ key: '-Nx', value })).toBeNull();
      });

      it.each([
        ['a string', 'HBKOF'],
        ['null', null],
        ['an array', [{ immatriculation: 'HBKOF' }]],
      ])('leaves out a stored value that is %s', (_, value) => {
        expect(landingArrivalView({ key: '-Nx', value })).toBeNull();
      });
    });

    describe('invoiceArrivalView', () => {
      const INVOICE_ENTRY = {
        key: '-Narr',
        dateTime: '2026-03-14T11:40:00.000Z',
        immatriculation: 'HBKOF',
        mtow: 750,
        firstname: 'Max',
        lastname: 'Muster',
        email: 'max@example.com',
        flightType: 'private',
        feeTotalNet: 18.57,
        feeVat: 1.43,
        feeRoundingDifference: 0,
        feeTotalGross: 20,
        landingFeeTotal: 20,
      };

      it('answers an arrival invoiced to a recipient with exactly the printed fields', () => {
        expect(invoiceArrivalView(arrival())).toEqual({
          ...INVOICE_ENTRY,
          paymentMethod: { method: 'invoice', invoiceRecipientName: 'MG Ragaz' },
        });
      });

      it.each([
        ['cash'],
        ['checkout'],
      ])('answers an arrival paid by %s without a recipient name', method => {
        expect(invoiceArrivalView(arrival({ paymentMethod: { method, status: 'completed' } })))
          .toEqual({ ...INVOICE_ENTRY, paymentMethod: { method } });
      });

      it.each([
        ['cash'],
        ['checkout'],
      ])('never sends a stray recipient name of a payment by %s', method => {
        const view = invoiceArrivalView(arrival({ paymentMethod: { method, invoiceRecipientName: 'Stray AG' } }));
        expect(view.paymentMethod).toEqual({ method });
        expect(JSON.stringify(view)).not.toContain('Stray AG');
      });

      it('answers a payment without a status', () => {
        expect(invoiceArrivalView(arrival({ paymentMethod: { method: 'cash' } })))
          .toEqual({ ...INVOICE_ENTRY, paymentMethod: { method: 'cash' } });
      });

      it('answers the landing fee as the amount of the transition month without the fee fields', () => {
        const {
          feeTotalNet, feeVat, feeRoundingDifference, feeTotalGross, ...withoutFees
        } = STORED_ARRIVAL;
        const view = invoiceArrivalView({ key: '-Nold', value: { ...withoutFees, paymentMethod: { method: 'cash' } } });
        expect(view).toEqual({
          key: '-Nold',
          dateTime: '2026-03-14T11:40:00.000Z',
          immatriculation: 'HBKOF',
          mtow: 750,
          firstname: 'Max',
          lastname: 'Muster',
          email: 'max@example.com',
          flightType: 'private',
          landingFeeTotal: 20,
          paymentMethod: { method: 'cash' },
        });
      });

      it.each([
        ['an invoice without recipient name', { method: 'invoice', status: 'completed' }],
        ['an invoice with an empty recipient name', { method: 'invoice', invoiceRecipientName: '' }],
        ['an invoice whose recipient name is no string', { method: 'invoice', invoiceRecipientName: 42 }],
        ['a card payment', { method: 'card', status: 'completed', paymentIntentId: 'pi_1' }],
        ['an external card payment', { method: 'card_external', status: 'completed' }],
        ['an external TWINT payment', { method: 'twint_external', status: 'completed' }],
        ['an unknown method', { method: 'barter' }],
        ['a payment without method', { status: 'completed' }],
        ['a pending invoice', { method: 'invoice', invoiceRecipientName: 'MG Ragaz', status: 'pending' }],
        ['a pending cash payment', { method: 'cash', status: 'pending' }],
        ['a pending checkout', { method: 'checkout', status: 'pending' }],
        ['a payment method stored as a string', 'cash'],
        ['a payment method stored as an array', [{ method: 'cash' }]],
        ['a payment method of null', null],
      ])('leaves out %s', (_, paymentMethod) => {
        expect(invoiceArrivalView(arrival({ paymentMethod }))).toBeNull();
      });

      it('leaves out an unpaid arrival', () => {
        const { paymentMethod, ...unpaid } = STORED_ARRIVAL;
        expect(invoiceArrivalView({ key: '-Nunpaid', value: unpaid })).toBeNull();
      });

      it.each([
        ['missing', undefined],
        ['a number', 1773488400000],
      ])('leaves out an arrival whose dateTime is %s', (_, dateTime) => {
        const { dateTime: stored, ...rest } = STORED_ARRIVAL;
        const value = dateTime === undefined ? rest : { ...rest, dateTime };
        expect(invoiceArrivalView({ key: '-Nx', value })).toBeNull();
      });

      it.each([
        ['a string', 'invoice'],
        ['null', null],
        ['an array', [STORED_ARRIVAL]],
      ])('leaves out a stored value that is %s', (_, value) => {
        expect(invoiceArrivalView({ key: '-Nx', value })).toBeNull();
      });

      it('drops a printed field holding a value of another type', () => {
        const view = invoiceArrivalView(arrival({ lastname: { last: 'Muster' }, feeTotalGross: [20], email: null }));
        expect(view).not.toHaveProperty('lastname');
        expect(view).not.toHaveProperty('feeTotalGross');
        expect(view).not.toHaveProperty('email');
        expect(view.firstname).toBe('Max');
      });

      it('keeps strings, booleans and finite numbers, also 0, false and the empty string', () => {
        const view = invoiceArrivalView(arrival({
          mtow: 0,
          feeVat: 0,
          feeRoundingDifference: 0,
          immatriculation: '',
          flightType: false,
          email: true,
        }));
        expect(view).toMatchObject({
          mtow: 0,
          feeVat: 0,
          feeRoundingDifference: 0,
          immatriculation: '',
          flightType: false,
          email: true,
        });
      });

      it('drops a printed number that is not finite', () => {
        const view = invoiceArrivalView(arrival({ mtow: Infinity, feeVat: NaN, feeTotalNet: -Infinity }));
        ['mtow', 'feeVat', 'feeTotalNet'].forEach(field => expect(view).not.toHaveProperty(field));
        expect(view.feeTotalGross).toBe(20);
      });

      it('copies own fields only, never inherited ones', () => {
        const value = Object.create({ firstname: 'Inherited', feeTotalGross: 99 });
        Object.assign(value, {
          dateTime: '2026-03-14T11:40:00.000Z',
          immatriculation: 'HBKOF',
          paymentMethod: { method: 'cash' },
        });

        expect(invoiceArrivalView({ key: '-Nown', value })).toEqual({
          key: '-Nown',
          dateTime: '2026-03-14T11:40:00.000Z',
          immatriculation: 'HBKOF',
          paymentMethod: { method: 'cash' },
        });
      });

      it('takes a payment method only as an own field', () => {
        const value = Object.create({ paymentMethod: { method: 'cash' } });
        value.dateTime = '2026-03-14T11:40:00.000Z';
        expect(invoiceArrivalView({ key: '-Nx', value })).toBeNull();
      });
    });
  });
});
