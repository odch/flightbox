'use strict';

const {
  isPaymentId, safeCheckoutUrl, cardPaymentView, mayAccessCardPayment, PAYMENT_ID, CARD_PAYMENT_STATUSES,
  MAX_CHECKOUT_URL_LENGTH,
} = require('./cardPayment');

const ID = '-Nabc123_XYZ-def4568';
const STRIPE_URL = 'https://checkout.stripe.com/c/pay/cs_test_1#fid';

describe('movement domain', () => {
  describe('cardPayment', () => {
    it('names the push ids, the statuses and the URL limit', () => {
      expect(PAYMENT_ID.test(ID)).toBe(true);
      expect(CARD_PAYMENT_STATUSES).toEqual(['pending', 'success', 'failure', 'cancelled']);
      expect(MAX_CHECKOUT_URL_LENGTH).toBe(2048);
    });

    describe('isPaymentId', () => {
      it('accepts a push id of 20 characters', () => {
        expect(ID).toHaveLength(20);
        expect(isPaymentId(ID)).toBe(true);
        expect(isPaymentId('-Ncypress00000000001')).toBe(true);
      });

      it.each([
        ['19 characters', ID.slice(1)],
        ['21 characters', `${ID}a`],
        ['a dot', '-Nabc123_XYZ-def456.'],
        ['a slash', '-Nabc123_XYZ-def456/'],
        ['a dollar', '-Nabc123_XYZ-def456$'],
        ['a hash', '-Nabc123_XYZ-def456#'],
        ['a bracket', '-Nabc123_XYZ-def456['],
        ['a space', '-Nabc123_XYZ-def456 '],
        ['an empty string', ''],
        ['a number', 12345678901234567890],
        ['null', null],
        ['undefined', undefined],
        ['an object', { id: ID }],
        ['an array', [ID]],
      ])('refuses %s', (label, value) => {
        expect(isPaymentId(value)).toBe(false);
      });
    });

    describe('safeCheckoutUrl', () => {
      it('returns an https URL unchanged, its fragment included', () => {
        expect(safeCheckoutUrl(STRIPE_URL)).toBe(STRIPE_URL);
        expect(safeCheckoutUrl('https://pay.example.com/c/1')).toBe('https://pay.example.com/c/1');
      });

      it('accepts 2048 characters', () => {
        const base = 'https://pay.example.com/';
        const url = base + 'a'.repeat(2048 - base.length);
        expect(url).toHaveLength(2048);
        expect(safeCheckoutUrl(url)).toBe(url);
      });

      it.each([
        ['http', 'http://checkout.stripe.com/c/pay/cs_test_1'],
        ['javascript', 'javascript:alert(1)'],
        ['data', 'data:text/html,<script>alert(1)</script>'],
        ['protocol-relative', '//evil.example.com'],
        ['user and password', 'https://u:p@x.com'],
        ['a user', 'https://user@x.com'],
        ['2049 characters', `https://pay.example.com/${'a'.repeat(2049 - 'https://pay.example.com/'.length)}`],
        ['an invalid URL', 'https://'],
        ['an empty string', ''],
        ['a relative path', '/checkout'],
        ['a number', 42],
        ['null', null],
        ['undefined', undefined],
        ['an object', { href: STRIPE_URL }],
      ])('refuses %s', (label, value) => {
        expect(safeCheckoutUrl(value)).toBeNull();
      });
    });

    describe('cardPaymentView', () => {
      it.each(['pending', 'success', 'failure', 'cancelled'])('answers the status %s as it is', status => {
        expect(cardPaymentView({ status, method: 'card' })).toEqual({ status, method: 'card' });
      });

      it.each([
        ['inprogress', 'inprogress'],
        ['missing', undefined],
        ['unknown', 'garbage'],
        ['not a string', 1],
      ])('answers a %s status as pending', (label, status) => {
        expect(cardPaymentView({ status, method: 'card' })).toEqual({ status: 'pending', method: 'card' });
      });

      it.each([
        ['card', 'card'],
        ['checkout', 'checkout'],
        [undefined, 'checkout'],
        ['other', 'checkout'],
      ])('answers the method %p as %s', (method, expected) => {
        expect(cardPaymentView({ status: 'success', method }).method).toBe(expected);
      });

      it('adds the checkout URL only to a pending online payment with a safe URL', () => {
        expect(cardPaymentView({ status: 'pending', method: 'checkout', data: STRIPE_URL }))
          .toEqual({ status: 'pending', method: 'checkout', checkoutUrl: STRIPE_URL });
        expect(Object.keys(cardPaymentView({ status: 'pending', method: 'checkout', data: 'http://pay.example.com/c/1' })))
          .toEqual(['status', 'method']);
        expect(Object.keys(cardPaymentView({ status: 'success', method: 'checkout', data: STRIPE_URL })))
          .toEqual(['status', 'method']);
        expect(Object.keys(cardPaymentView({ status: 'pending', method: 'card', data: STRIPE_URL })))
          .toEqual(['status', 'method']);
        expect(Object.keys(cardPaymentView({ status: 'pending', method: 'checkout' })))
          .toEqual(['status', 'method']);
      });

      it('never answers anything else of the entry', () => {
        const entry = {
          amount: 3000, currency: 'CHF', method: 'checkout', email: 'pilot@example.com', immatriculation: 'HBKOF',
          refNr: '4567', arrivalReference: 'k', status: 'pending', timestamp: 1, owner: 'pilot-uid', returnTo: 'app',
          data: STRIPE_URL,
        };
        expect(Object.keys(cardPaymentView(entry)).sort()).toEqual(['checkoutUrl', 'method', 'status']);
        expect(JSON.stringify(cardPaymentView(entry))).not.toMatch(/pilot@example\.com|HBKOF|3000|pilot-uid|4567/);
      });

      it('reads own properties only', () => {
        const entry = Object.create({ status: 'success', method: 'card', data: STRIPE_URL });
        expect(cardPaymentView(entry)).toEqual({ status: 'pending', method: 'checkout' });
        const inheritedUrl = Object.assign(Object.create({ data: STRIPE_URL }), { status: 'pending', method: 'checkout' });
        expect(cardPaymentView(inheritedUrl)).toEqual({ status: 'pending', method: 'checkout' });
      });
    });

    describe('mayAccessCardPayment', () => {
      const PILOT = { uid: 'pilot-uid', email: 'pilot@example.com', emailVerified: true, isAdmin: false };
      const ADMIN = { uid: 'admin-uid', email: 'admin@example.com', emailVerified: true, isAdmin: true };
      const entry = (overrides = {}) => ({ arrivalReference: 'arr1', owner: 'pilot-uid', status: 'pending', ...overrides });

      it.each([
        ['the owner, entry of this arrival', PILOT, entry(), true],
        ['another uid', { ...PILOT, uid: 'other-uid' }, entry(), false],
        ['the owner, entry of another arrival', PILOT, entry({ arrivalReference: 'arr2' }), false],
        ['an admin, any owner', ADMIN, entry({ owner: 'someone' }), true],
        ['an admin, entry of another arrival', ADMIN, entry({ arrivalReference: 'arr2' }), false],
        ['an admin, legacy entry without owner', ADMIN, entry({ owner: undefined }), true],
        ['the pilot, legacy entry without owner', PILOT, entry({ owner: undefined }), false],
        ['an empty owner', { ...PILOT, uid: '' }, entry({ owner: '' }), false],
        ['an owner that is not a string', { ...PILOT, uid: 1 }, entry({ owner: 1 }), false],
        ['isAdmin not exactly true', { ...PILOT, uid: 'x', isAdmin: 'true' }, entry(), false],
        ['the kiosk, its own entry', { uid: 'kiosk', email: null, isKiosk: true, isAdmin: false }, entry({ owner: 'kiosk' }), true],
        ['the guest, the kiosk\'s entry', { uid: 'guest', email: null, isGuest: true, isAdmin: false }, entry({ owner: 'kiosk' }), false],
        ['an arrival reference that is not a string', PILOT, entry({ arrivalReference: ['arr1'] }), false],
      ])('%s', (label, actor, stored, expected) => {
        expect(mayAccessCardPayment({ actor, entry: stored, key: 'arr1' })).toBe(expected);
      });

      it.each([
        ['null', null],
        ['undefined', undefined],
        ['an array', [entry()]],
        ['a string', 'entry'],
      ])('refuses %s as entry, also to an admin', (label, stored) => {
        expect(mayAccessCardPayment({ actor: PILOT, entry: stored, key: 'arr1' })).toBe(false);
        expect(mayAccessCardPayment({ actor: ADMIN, entry: stored, key: 'arr1' })).toBe(false);
      });

      it('reads the owner and the arrival reference as own properties only', () => {
        const inherited = Object.create({ arrivalReference: 'arr1', owner: 'pilot-uid' });
        expect(mayAccessCardPayment({ actor: PILOT, entry: inherited, key: 'arr1' })).toBe(false);
        expect(mayAccessCardPayment({ actor: ADMIN, entry: inherited, key: 'arr1' })).toBe(false);
      });
    });
  });
});
