'use strict';

const { getCardPaymentStatus, cancelCardPayment } = require('./cardPaymentStatus');
const { loadVariant } = require('../domain/testing/projectPolicies');
const { stored } = require('../domain/testing/movementCases');

const KEY = '-Nabc123_XYZ-def4567';
const PAYMENT_ID = '-Npay1aaaaaaaaaaaaaa';
const NOT_FOUND = { ok: false, code: 'not-found', reason: 'not-found' };

const PILOT = { uid: 'pilot-uid', email: 'pilot@example.com', emailVerified: true, isAdmin: false, isGuest: false, isKiosk: false };
const OTHER = { uid: 'other-uid', email: 'other@example.com', emailVerified: true, isAdmin: false, isGuest: false, isKiosk: false };
const ADMIN = { uid: 'admin-uid', email: 'admin@example.com', emailVerified: true, isAdmin: true, isGuest: false, isKiosk: false };
const KIOSK = { uid: 'kiosk', email: null, isAdmin: false, isGuest: false, isKiosk: true };
const GUEST = { uid: 'guest', email: null, isAdmin: false, isGuest: true, isKiosk: false };
// Where logins are personal an address that is not verified owns nothing,
// not even an arrival with its address and an entry with its uid.
const UNVERIFIED = { uid: 'copy-uid', email: 'pilot@example.com', emailVerified: false, isAdmin: false, isGuest: false, isKiosk: false };

const { policy } = loadVariant('lsze');

function portsWith({ arrival, entry, afterCancel } = {}) {
  let current = entry;
  const repository = { findMovement: jest.fn(async () => arrival) };
  const cardPayments = {
    find: jest.fn(async () => current),
    // As the adapter's transaction: pending turns into cancelled, any other
    // status stays; `afterCancel` is what the transaction saw meanwhile.
    cancelPending: jest.fn(async () => {
      if (afterCancel !== undefined) {
        current = afterCancel;
      } else if (current && current.status === 'pending') {
        current = { ...current, status: 'cancelled' };
      }
      return current;
    }),
  };
  return { repository, cardPayments };
}

const ownArrival = () => ({ ...stored('arrival', policy, { createdBy: PILOT.email }), feeTotalGross: 30 });
const entry = (overrides = {}) => ({
  amount: 3000, currency: 'CHF', method: 'card', email: 'pilot@example.com', immatriculation: 'HBABC',
  refNr: '4567', arrivalReference: KEY, status: 'pending', timestamp: 1, owner: 'pilot-uid', ...overrides,
});

const run = (useCase, ports, actor = PILOT, props = {}) =>
  useCase({ ...ports, policy, actor, key: KEY, paymentId: PAYMENT_ID, ...props });

describe('functions', () => {
  describe('movements/application/cardPaymentStatus', () => {
    describe('getCardPaymentStatus', () => {
      it('answers the view of the caller\'s own entry, read by key and id', async () => {
        const ports = portsWith({ arrival: ownArrival(), entry: entry() });

        expect(await run(getCardPaymentStatus, ports)).toEqual({ ok: true, view: { status: 'pending', method: 'card' } });
        expect(ports.repository.findMovement).toHaveBeenCalledWith('arrival', KEY);
        expect(ports.cardPayments.find).toHaveBeenCalledWith(PAYMENT_ID);
        expect(ports.cardPayments.cancelPending).not.toHaveBeenCalled();
      });

      it('answers the checkout URL of a pending online payment', async () => {
        const url = 'https://checkout.stripe.com/c/pay/cs_test_1#fid';
        const ports = portsWith({ arrival: ownArrival(), entry: entry({ method: 'checkout', data: url }) });

        expect(await run(getCardPaymentStatus, ports))
          .toEqual({ ok: true, view: { status: 'pending', method: 'checkout', checkoutUrl: url } });
      });

      it.each([
        ['no arrival', { arrival: null, entry: entry() }, PILOT],
        ['an arrival the caller may not pay', { arrival: { ...ownArrival(), createdBy: 'other@example.com' }, entry: entry() }, PILOT],
        ['no entry', { arrival: ownArrival(), entry: null }, PILOT],
        ['an entry of another arrival', { arrival: ownArrival(), entry: entry({ arrivalReference: '-Nother' }) }, PILOT],
        ['an entry of another caller', { arrival: ownArrival(), entry: entry({ owner: 'other-uid' }) }, PILOT],
        ['a legacy entry without owner, for a pilot', { arrival: ownArrival(), entry: entry({ owner: undefined }) }, PILOT],
        ['another pilot\'s arrival and entry', { arrival: ownArrival(), entry: entry({ owner: 'other-uid' }) }, OTHER],
        ['the kiosk, an entry of the pilot', { arrival: { ...ownArrival(), createdBy: undefined }, entry: entry() }, KIOSK],
        ['the guest, an entry of the kiosk', { arrival: { ...ownArrival(), createdBy: undefined }, entry: entry({ owner: 'kiosk' }) }, GUEST],
        ['an address that is not verified, its own-looking arrival and entry', { arrival: ownArrival(), entry: entry({ owner: 'copy-uid' }) }, UNVERIFIED],
      ])('answers not found for %s', async (label, setup, actor) => {
        const ports = portsWith(setup);

        expect(await run(getCardPaymentStatus, ports, actor)).toEqual(NOT_FOUND);
        expect(ports.cardPayments.cancelPending).not.toHaveBeenCalled();
      });

      it('lets an admin see any entry of the arrival, a legacy one included', async () => {
        const ports = portsWith({ arrival: ownArrival(), entry: entry({ owner: undefined, status: 'success' }) });

        expect(await run(getCardPaymentStatus, ports, ADMIN)).toEqual({ ok: true, view: { status: 'success', method: 'card' } });
      });

      it('lets an admin see another caller\'s entry of the arrival', async () => {
        const ports = portsWith({ arrival: ownArrival(), entry: entry({ owner: 'pilot-uid', status: 'failure' }) });

        expect(await run(getCardPaymentStatus, ports, ADMIN)).toEqual({ ok: true, view: { status: 'failure', method: 'card' } });
      });

      it('lets the kiosk see its entry of an ownerless arrival', async () => {
        const arrival = { ...stored('arrival', policy, {}), feeTotalGross: 30 };
        const ports = portsWith({ arrival, entry: entry({ owner: 'kiosk' }) });

        expect(await run(getCardPaymentStatus, ports, KIOSK)).toEqual({ ok: true, view: { status: 'pending', method: 'card' } });
      });
    });

    describe('cancelCardPayment', () => {
      it('cancels a pending entry and answers its view', async () => {
        const ports = portsWith({ arrival: ownArrival(), entry: entry() });

        expect(await run(cancelCardPayment, ports)).toEqual({ ok: true, view: { status: 'cancelled', method: 'card' } });
        expect(ports.cardPayments.cancelPending).toHaveBeenCalledWith(PAYMENT_ID);
        expect(ports.cardPayments.cancelPending).toHaveBeenCalledTimes(1);
      });

      it('answers the success or failure that won over the cancel', async () => {
        const success = portsWith({ arrival: ownArrival(), entry: entry(), afterCancel: entry({ status: 'success' }) });
        expect(await run(cancelCardPayment, success)).toEqual({ ok: true, view: { status: 'success', method: 'card' } });

        const failure = portsWith({ arrival: ownArrival(), entry: entry({ status: 'failure' }) });
        expect(await run(cancelCardPayment, failure)).toEqual({ ok: true, view: { status: 'failure', method: 'card' } });
      });

      it('answers an entry cancelled before as cancelled, without changing it', async () => {
        const stored = entry({ status: 'cancelled' });
        const ports = portsWith({ arrival: ownArrival(), entry: stored });

        expect(await run(cancelCardPayment, ports)).toEqual({ ok: true, view: { status: 'cancelled', method: 'card' } });
        expect(await ports.cardPayments.find()).toEqual(stored);
      });

      it('answers not found when the entry vanished meanwhile', async () => {
        const ports = portsWith({ arrival: ownArrival(), entry: entry(), afterCancel: null });

        expect(await run(cancelCardPayment, ports)).toEqual(NOT_FOUND);
      });

      it.each([
        ['no arrival', { arrival: null, entry: entry() }, PILOT],
        ['an arrival the caller may not pay', { arrival: { ...ownArrival(), createdBy: 'other@example.com' }, entry: entry() }, PILOT],
        ['no entry', { arrival: ownArrival(), entry: null }, PILOT],
        ['an entry of another arrival', { arrival: ownArrival(), entry: entry({ arrivalReference: '-Nother' }) }, PILOT],
        ['an entry of another caller', { arrival: ownArrival(), entry: entry({ owner: 'other-uid' }) }, PILOT],
        ['a legacy entry without owner, for a pilot', { arrival: ownArrival(), entry: entry({ owner: undefined }) }, PILOT],
        ['the guest, an entry of the kiosk', { arrival: { ...ownArrival(), createdBy: undefined }, entry: entry({ owner: 'kiosk' }) }, GUEST],
        ['an address that is not verified, its own-looking arrival and entry', { arrival: ownArrival(), entry: entry({ owner: 'copy-uid' }) }, UNVERIFIED],
      ])('cancels nothing and answers not found for %s', async (label, setup, actor) => {
        const ports = portsWith(setup);

        expect(await run(cancelCardPayment, ports, actor)).toEqual(NOT_FOUND);
        expect(ports.cardPayments.cancelPending).not.toHaveBeenCalled();
      });

      it('lets an admin cancel another caller\'s pending entry of the arrival', async () => {
        const ports = portsWith({ arrival: ownArrival(), entry: entry({ owner: 'pilot-uid' }) });

        expect(await run(cancelCardPayment, ports, ADMIN)).toEqual({ ok: true, view: { status: 'cancelled', method: 'card' } });
        expect(ports.cardPayments.cancelPending).toHaveBeenCalledWith(PAYMENT_ID);
      });

      it('lets an admin cancel a legacy entry', async () => {
        const ports = portsWith({ arrival: ownArrival(), entry: entry({ owner: undefined }) });

        expect(await run(cancelCardPayment, ports, ADMIN)).toEqual({ ok: true, view: { status: 'cancelled', method: 'card' } });
      });

      it('passes failures of the store on', async () => {
        const ports = portsWith({ arrival: ownArrival(), entry: entry() });
        ports.cardPayments.cancelPending.mockRejectedValue(new Error('transaction failed'));

        await expect(run(cancelCardPayment, ports)).rejects.toThrow('transaction failed');
      });
    });
  });
});
