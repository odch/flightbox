'use strict';

const {
  paymentOptions, paymentState, paymentCaller, checkoutReturn, cardPaymentEntry, amountInCents, centsOf, feeMatches,
  withoutChargedMethods, isChosen,
} = require('./paymentOptions');

const POLICY = {
  paymentMethods: [{ name: 'checkout', authCondition: 'notKiosk' }, { name: 'card_external', authCondition: 'kiosk' }, { name: 'invoice' }, { name: 'card' }],
  homebasePayment: false,
};
const PILOT = paymentCaller({ uid: 'login:s1', isKiosk: false, isGuest: false });
const options = (overrides = {}) => paymentOptions({
  arrival: { feeTotalGross: 30 }, policy: POLICY, caller: PILOT, isHomeBase: false, invoiceRecipientNames: [], ...overrides,
});

describe('movement domain', () => {
  describe('paymentOptions', () => {
    it('offers a remote pilot online payment, no kiosk terminal, no card terminal', () => {
      expect(options()).toEqual({ due: true, amount: 30, currency: 'CHF', options: [{ method: 'checkout' }], state: 'open' });
    });

    it('adds invoice once per recipient the pilot is listed for, last', () => {
      expect(options({ invoiceRecipientNames: ['Fluggruppe A', 'Firma B'] }).options).toEqual([
        { method: 'checkout' },
        { method: 'invoice', invoiceRecipientName: 'Fluggruppe A' },
        { method: 'invoice', invoiceRecipientName: 'Firma B' },
      ]);
    });

    it('offers the kiosk its terminal and the local card terminal', () => {
      const kiosk = paymentCaller({ uid: 'kiosk', isKiosk: true });
      expect(options({ caller: kiosk }).options).toEqual([{ method: 'card' }, { method: 'card_external' }]);
    });

    it('offers the online payments the project limits to some payment methods, each as its own option', () => {
      const policy = {
        ...POLICY,
        paymentMethods: [
          { name: 'checkout', authCondition: 'notKiosk' },
          { name: 'checkout', authCondition: 'kiosk', paymentMethodTypes: ['twint'] },
          { name: 'checkout', authCondition: 'kiosk', paymentMethodTypes: ['paypal'] },
          { name: 'card', authCondition: 'kiosk' },
        ],
      };
      const kiosk = paymentCaller({ uid: 'kiosk', isKiosk: true });
      expect(options({ policy, caller: kiosk }).options).toEqual([
        { method: 'card' },
        { method: 'checkout', paymentMethodTypes: ['twint'] },
        { method: 'checkout', paymentMethodTypes: ['paypal'] },
      ]);
      expect(options({ policy, caller: PILOT }).options).toEqual([{ method: 'checkout' }]);
    });

    it('asks nothing without a fee or for home-base aircraft, unless homebasePayment', () => {
      expect(options({ arrival: { feeTotalGross: 0 } }).due).toBe(false);
      expect(options({ arrival: {} })).toEqual({ due: false, amount: null, currency: 'CHF', options: [], state: 'open' });
      expect(options({ isHomeBase: true }).due).toBe(false);
      expect(options({ isHomeBase: true, policy: { ...POLICY, homebasePayment: true } }).due).toBe(true);
    });
  });

  describe('isChosen', () => {
    const twint = { method: 'checkout', paymentMethodTypes: ['twint'] };

    it.each([
      ['the same method', { method: 'cash' }, { method: 'cash' }, true],
      ['another method', { method: 'cash' }, { method: 'card' }, false],
      ['the same recipient', { method: 'invoice', invoiceRecipientName: 'A' }, { method: 'invoice', invoiceRecipientName: 'A' }, true],
      ['another recipient', { method: 'invoice', invoiceRecipientName: 'A' }, { method: 'invoice', invoiceRecipientName: 'B' }, false],
      ['the same limit', twint, { method: 'checkout', paymentMethodTypes: ['twint'] }, true],
      ['the same limit in another order', { method: 'checkout', paymentMethodTypes: ['a', 'b'] }, { method: 'checkout', paymentMethodTypes: ['b', 'a'] }, true],
      ['another limit', twint, { method: 'checkout', paymentMethodTypes: ['card'] }, false],
      ['a wider limit', twint, { method: 'checkout', paymentMethodTypes: ['twint', 'card'] }, false],
      ['no limit for a limited payment', twint, { method: 'checkout' }, false],
      ['a limit for a payment without', { method: 'checkout' }, twint, false],
    ])('compares %s', (label, option, choice, expected) => {
      expect(isChosen(option, choice)).toBe(expected);
    });
  });

  describe('withoutChargedMethods', () => {
    it('drops the methods that charge the fee (card, online) and keeps the rest', () => {
      const kiosk = paymentCaller({ uid: 'kiosk', isKiosk: true });
      const payment = options({ caller: kiosk });
      expect(withoutChargedMethods(payment)).toEqual({ ...payment, options: [{ method: 'card_external' }] });
      expect(payment.options).toEqual([{ method: 'card' }, { method: 'card_external' }]);
      expect(withoutChargedMethods(options({ invoiceRecipientNames: ['Fluggruppe A'] })).options)
        .toEqual([{ method: 'invoice', invoiceRecipientName: 'Fluggruppe A' }]);
    });

    it('leaves a pilot with only an online payment no option', () => {
      expect(withoutChargedMethods(options())).toEqual({ due: true, amount: 30, currency: 'CHF', options: [], state: 'open' });
    });
  });

  describe('paymentState', () => {
    it.each([
      [undefined, 'open'],
      [{ method: 'checkout', status: 'pending' }, 'pending'],
      [{ method: 'checkout', status: 'completed' }, 'paid'],
      [{ method: 'invoice', invoiceRecipientName: 'A' }, 'arranged'],
      [{ method: 'cash' }, 'arranged'],
      [{}, 'open'],
      // A terminal payment not (yet) completed: the terminal reports errors
      // to nobody, so the arrival stays payable until the trigger completes it.
      [{ method: 'card', status: 'pending' }, 'open'],
      [{ method: 'card' }, 'arranged'],
      [{ method: 'card', status: 'completed' }, 'paid'],
      [{ method: 'card_external', status: 'pending' }, 'arranged'],
    ])('%j is %s', (paymentMethod, state) => {
      expect(paymentState({ paymentMethod })).toBe(state);
    });
  });

  describe('cardPaymentEntry of an online payment', () => {
    const checkout = (key, arrival, opts) => cardPaymentEntry(key, arrival, { ...opts, method: 'checkout' });

    it('carries the stored arrival\'s details, the fee in cents', () => {
      const arrival = {
        feeTotalGross: 30, email: 'pilot@example.com', immatriculation: 'HBPIV', landingCount: 1,
        landingFeeSingle: 27.75, landingFeeTotal: 27.75, landingFeeCode: null,
      };
      expect(checkout('-Nabc123_XYZ-def4567', arrival, { owner: 'login:s1', now: 1700000000000 })).toEqual({
        amount: 3000, currency: 'CHF', method: 'checkout', email: 'pilot@example.com', immatriculation: 'HBPIV',
        landings: 1, landingFeeSingle: 27.75, landingFeeTotal: 27.75, refNr: '4567', arrivalReference: '-Nabc123_XYZ-def4567',
        status: 'pending', timestamp: 1700000000000, owner: 'login:s1',
      });
      expect(checkout('k', { ...arrival, feeTotalGross: 36.15, goAroundCount: 1, goAroundFeeSingle: 5, goAroundFeeTotal: 5 }, { now: 1 }))
        .toMatchObject({ amount: 3615, goArounds: 1, goAroundFeeTotal: 5 });
    });

    it('marks where the pilot returns to: the pilot app for its pilots, else nothing', () => {
      const arrival = { feeTotalGross: 30, email: 'pilot@example.com', immatriculation: 'HBPIV', landingCount: 1 };
      expect(checkout('k', arrival, { now: 1, returnTo: 'app' })).toMatchObject({ returnTo: 'app' });
      expect(checkout('k', arrival, { now: 1 })).not.toHaveProperty('returnTo');
      expect(checkoutReturn({ uid: 'login:s1' })).toBe('app');
      expect(checkoutReturn({ uid: 'firebase-uid-1' })).toBeUndefined();
      expect(checkoutReturn({ uid: 'kiosk', isKiosk: true })).toBeUndefined();
      expect(checkoutReturn({})).toBeUndefined();
    });

    it('marks an online payment of the kiosk, no terminal payment', () => {
      const arrival = { feeTotalGross: 30, email: 'pilot@example.com', immatriculation: 'HBPIV', landingCount: 1 };
      expect(checkout('k', arrival, { now: 1, kiosk: true })).toMatchObject({ kiosk: true });
      expect(checkout('k', arrival, { now: 1, kiosk: false })).not.toHaveProperty('kiosk');
      expect(cardPaymentEntry('k', arrival, { method: 'card', now: 1, kiosk: true })).not.toHaveProperty('kiosk');
    });

    it('names the payment methods of the checkout page as a set, for an online payment alone', () => {
      const arrival = { feeTotalGross: 30, email: 'pilot@example.com', immatriculation: 'HBPIV', landingCount: 1 };
      expect(checkout('k', arrival, { now: 1, paymentMethodTypes: ['twint', 'paypal'] }))
        .toMatchObject({ method: 'checkout', paymentMethodTypes: { twint: true, paypal: true } });
      expect(checkout('k', arrival, { now: 1 })).not.toHaveProperty('paymentMethodTypes');
      expect(cardPaymentEntry('k', arrival, { method: 'card', now: 1, paymentMethodTypes: ['twint'] }))
        .not.toHaveProperty('paymentMethodTypes');
    });

    it('compares with the central login\'s uid prefix only', () => {
      expect(checkoutReturn({ uid: 'login:' })).toBe('app');
      expect(checkoutReturn({ uid: 'Login:s1' })).toBeUndefined();
      expect(checkoutReturn({ uid: 7 })).toBeUndefined();
    });
  });

  describe('amountInCents', () => {
    it.each([
      [30, 3000],
      [27.75, 2775],
      [0.1 + 0.2, 30],
      [36.15, 3615],
      [0, 0],
      [0.004, 0],
      [-100, -10000],
    ])('takes %p as %p cents', (feeTotalGross, cents) => {
      expect(amountInCents({ feeTotalGross })).toBe(cents);
    });

    it.each([
      ['missing', undefined],
      ['a string', '30'],
      ['NaN', NaN],
      ['Infinity', Infinity],
      ['-Infinity', -Infinity],
      ['null', null],
    ])('answers null for a fee %s', (label, feeTotalGross) => {
      expect(amountInCents({ feeTotalGross })).toBeNull();
    });

    it('reads the fee as an own property only', () => {
      expect(amountInCents(Object.create({ feeTotalGross: 30 }))).toBeNull();
    });
  });

  describe('centsOf and feeMatches', () => {
    it('takes a finite fee in francs as cents, anything else as null', () => {
      expect(centsOf(27.75)).toBe(2775);
      expect(centsOf(0.1 + 0.2)).toBe(30);
      for (const fee of [undefined, null, '30', NaN, Infinity]) {
        expect(centsOf(fee)).toBeNull();
      }
    });

    it('compares the stored fee with another to the cent', () => {
      expect(feeMatches({ feeTotalGross: 30 }, 30)).toBe(true);
      expect(feeMatches({ feeTotalGross: 0.1 + 0.2 }, 0.3)).toBe(true);
      expect(feeMatches({ feeTotalGross: 0.5 }, 30)).toBe(false);
      expect(feeMatches({ feeTotalGross: 30 }, null)).toBe(false);
      expect(feeMatches({}, null)).toBe(true);
      expect(feeMatches({}, 30)).toBe(false);
    });
  });

  describe('cardPaymentEntry', () => {
    const arrival = {
      feeTotalGross: 30, email: 'pilot@example.com', immatriculation: 'HBPIV', landingCount: 1,
      landingFeeSingle: 27.75, landingFeeTotal: 27.75,
    };

    it('builds the terminal payment from the stored arrival, without a return', () => {
      expect(cardPaymentEntry('-Nabc123_XYZ-def4567', arrival, { method: 'card', owner: 'kiosk', now: 1700000000000, returnTo: 'app' }))
        .toEqual({
          amount: 3000, currency: 'CHF', method: 'card', email: 'pilot@example.com', immatriculation: 'HBPIV',
          landings: 1, landingFeeSingle: 27.75, landingFeeTotal: 27.75, refNr: '4567', arrivalReference: '-Nabc123_XYZ-def4567',
          status: 'pending', timestamp: 1700000000000, owner: 'kiosk',
        });
    });

    it('builds the online payment with its return', () => {
      const options = { owner: 'login:s1', now: 1700000000000, returnTo: 'app' };
      expect(cardPaymentEntry('-Nabc123_XYZ-def4567', arrival, { ...options, method: 'checkout' }))
        .toEqual({
          amount: 3000, currency: 'CHF', method: 'checkout', email: 'pilot@example.com', immatriculation: 'HBPIV',
          landings: 1, landingFeeSingle: 27.75, landingFeeTotal: 27.75, refNr: '4567', arrivalReference: '-Nabc123_XYZ-def4567',
          status: 'pending', timestamp: 1700000000000, owner: 'login:s1', returnTo: 'app',
        });
    });

    it('carries the tariff codes of the landing fee and of go-arounds', () => {
      expect(cardPaymentEntry('k', { ...arrival, landingFeeCode: 'L1', goAroundCount: 2, goAroundFeeSingle: 5, goAroundFeeTotal: 10, goAroundFeeCode: 'G1' },
        { method: 'card', owner: 'kiosk', now: 1 }))
        .toMatchObject({ landingFeeCode: 'L1', goArounds: 2, goAroundFeeSingle: 5, goAroundFeeTotal: 10, goAroundFeeCode: 'G1' });
    });

    it('takes the amount from the arrival\'s fee only', () => {
      expect(cardPaymentEntry('k', { ...arrival, feeTotalGross: 0.1 + 0.2 }, { method: 'card', owner: 'kiosk', now: 1, amount: 1 }))
        .toMatchObject({ amount: 30 });
    });

    it.each([['cash'], ['invoice'], ['card_external'], [undefined], ['']])('throws for the method %p', method => {
      expect(() => cardPaymentEntry('k', arrival, { method, owner: 'kiosk', now: 1 })).toThrow(TypeError);
    });
  });
});
