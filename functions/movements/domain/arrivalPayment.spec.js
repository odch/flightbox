'use strict';

const {
  mayPayArrival, payerRefusal, decidePaymentRecord, isCentralLoginActor,
} = require('./arrivalPayment');
const { paymentOptions, paymentCaller } = require('./paymentOptions');
const { CENTRAL_LOGIN_UID_PREFIX } = require('./fullView');
const { loadVariant } = require('./testing/projectPolicies');
const { stored, LOCK_DATE, LOCK_DATE_ISO, BEFORE_LOCK } = require('./testing/movementCases');

const PERSONAL = loadVariant('lsze').policy; // checkout (notKiosk), card_external (kiosk), invoice; homebasePayment
const SHARED = loadVariant('lspv').policy; // cash, card_external, twint_external; shared access
const KIOSK_CARD = loadVariant('lszt').policy; // card and cash for the kiosk, checkout else; no homebasePayment

// Firebase ID tokens: the address verified unless said otherwise.
const PILOT = { uid: 'pilot-uid', email: 'pilot@example.com', emailVerified: true, isAdmin: false, isGuest: false, isKiosk: false };
const OTHER = { uid: 'other-uid', email: 'other@example.com', emailVerified: true, isAdmin: false, isGuest: false, isKiosk: false };
// A login with read access (/settings/readAccess): writes as any pilot.
const READER = { uid: 'operator-uid', email: 'operator@example.com', emailVerified: true, isAdmin: false, isGuest: false, isKiosk: false };
const ADMIN = { uid: 'admin-uid', email: 'admin@example.com', emailVerified: true, isAdmin: true, isGuest: false, isKiosk: false };
const GUEST = { uid: 'guest', email: null, isAdmin: false, isGuest: true, isKiosk: false };
const KIOSK = { uid: 'kiosk', email: null, isAdmin: false, isGuest: false, isKiosk: true };
const UNVERIFIED = { ...PILOT, uid: 'copy-uid', emailVerified: false };
const GUEST_WITH_EMAIL = { ...GUEST, email: 'pilot@example.com', emailVerified: false };
// A token of the central login: uid login:<account>, address verified.
const CENTRAL = {
  uid: `${CENTRAL_LOGIN_UID_PREFIX}s1`, email: 'pilot@example.com', emailVerified: true, isAdmin: false, isGuest: false, isKiosk: false,
};

const NOT_FOUND = { ok: false, code: 'not-found', reason: 'not-found' };
const NOT_OWNER = { ok: false, code: 'permission-denied', reason: 'not-owner' };
const ALREADY_PAID = { ok: false, code: 'failed-precondition', reason: 'already-paid' };
const NO_PAYMENT_DUE = { ok: false, code: 'failed-precondition', reason: 'no-payment-due' };
const NOT_OFFERED = { ok: false, code: 'invalid-argument', reason: 'method-not-offered' };
const LOCKED = { ok: false, code: 'failed-precondition', reason: 'movement-locked' };

const arrivalOf = (policy, { createdBy, ...overrides } = {}) => ({
  ...stored('arrival', policy, createdBy ? { createdBy } : {}),
  landingFeeSingle: 27.75, landingFeeTotal: 27.75, feeTotalGross: 30, ...overrides,
});
const own = (policy = PERSONAL, overrides = {}) => arrivalOf(policy, { createdBy: PILOT.email, ...overrides });
const foreign = (policy = PERSONAL, overrides = {}) => arrivalOf(policy, { createdBy: OTHER.email, ...overrides });
const ownerless = (policy = PERSONAL, overrides = {}) => arrivalOf(policy, overrides);

const FACTS = { invoiceRecipientNames: ['Fluggruppe A'], isHomeBase: false };
const NO_LOCK = { lockDate: null, lockDateIso: null };

const decide = ({ actor = PILOT, policy = PERSONAL, settings = NO_LOCK, arrival = own(policy), facts = FACTS, choice }) =>
  decidePaymentRecord({ actor, policy, settings, arrival, facts, choice });

describe('movement domain', () => {
  describe('arrivalPayment', () => {
    describe('mayPayArrival', () => {
      const ARRIVALS = { own, foreign, ownerless };
      // [actor, own, foreign, ownerless] on personal access.
      it.each([
        ['admin', ADMIN, true, true, true],
        ['pilot', PILOT, true, false, false],
        ['another pilot', OTHER, false, true, false],
        ['login with read access', READER, false, false, false],
        ['guest', GUEST, false, false, true],
        ['kiosk', KIOSK, false, false, true],
        ['central login', CENTRAL, true, false, false],
        ['pilot whose address is not verified', UNVERIFIED, false, false, false],
      ])('personal access: %s', (label, actor, ownExpected, foreignExpected, ownerlessExpected) => {
        expect(mayPayArrival({ actor, arrival: ARRIVALS.own(PERSONAL), policy: PERSONAL })).toBe(ownExpected);
        expect(mayPayArrival({ actor, arrival: ARRIVALS.foreign(PERSONAL), policy: PERSONAL })).toBe(foreignExpected);
        expect(mayPayArrival({ actor, arrival: ARRIVALS.ownerless(PERSONAL), policy: PERSONAL })).toBe(ownerlessExpected);
      });

      it('lets a login with read access pay its own arrival', () => {
        expect(mayPayArrival({ actor: READER, arrival: arrivalOf(PERSONAL, { createdBy: READER.email }), policy: PERSONAL }))
          .toBe(true);
      });

      it.each([
        ['admin', ADMIN], ['pilot', PILOT], ['another pilot', OTHER], ['login with read access', READER],
        ['guest', GUEST], ['kiosk', KIOSK], ['an unverified address', UNVERIFIED],
      ])('shared access: %s may pay any arrival', (label, actor) => {
        Object.values(ARRIVALS).forEach(arrival => {
          expect(mayPayArrival({ actor, arrival: arrival(SHARED), policy: SHARED })).toBe(true);
        });
      });

      it('compares the owner exactly for Firebase ID tokens, normalized for the central login', () => {
        const otherCase = arrivalOf(PERSONAL, { createdBy: 'Pilot@Example.com' });
        expect(mayPayArrival({ actor: PILOT, arrival: otherCase, policy: PERSONAL })).toBe(false);
        expect(mayPayArrival({ actor: CENTRAL, arrival: otherCase, policy: PERSONAL })).toBe(true);
      });

      it('lets an address that is not verified own nothing where logins are personal', () => {
        expect(mayPayArrival({ actor: UNVERIFIED, arrival: own(PERSONAL), policy: PERSONAL })).toBe(false);
        expect(mayPayArrival({ actor: { ...PILOT, emailVerified: undefined }, arrival: own(PERSONAL), policy: PERSONAL }))
          .toBe(false);
        expect(mayPayArrival({ actor: UNVERIFIED, arrival: own(SHARED), policy: SHARED })).toBe(true);
      });

      it('lets a guest with an unverified address pay ownerless arrivals only', () => {
        expect(mayPayArrival({ actor: GUEST_WITH_EMAIL, arrival: own(PERSONAL), policy: PERSONAL })).toBe(false);
        expect(mayPayArrival({ actor: GUEST_WITH_EMAIL, arrival: ownerless(PERSONAL), policy: PERSONAL })).toBe(true);
      });

      it('lets a central-login actor without a verified address own nothing where logins are personal', () => {
        const unverifiedCentral = { ...CENTRAL, emailVerified: false };
        expect(mayPayArrival({ actor: unverifiedCentral, arrival: own(PERSONAL), policy: PERSONAL })).toBe(false);
        expect(mayPayArrival({ actor: unverifiedCentral, arrival: own(SHARED), policy: SHARED })).toBe(true);
        expect(mayPayArrival({ actor: { ...unverifiedCentral, isAdmin: true }, arrival: own(PERSONAL), policy: PERSONAL }))
          .toBe(true);
      });

      it('never lets the central login pay ownerless arrivals as a shared session would', () => {
        expect(mayPayArrival({ actor: { ...CENTRAL, email: null }, arrival: ownerless(PERSONAL), policy: PERSONAL })).toBe(false);
      });

      it('takes an admin flag only when exactly true', () => {
        expect(mayPayArrival({ actor: { ...OTHER, isAdmin: 'true' }, arrival: own(PERSONAL), policy: PERSONAL })).toBe(false);
      });

      it('reads createdBy as an own property only', () => {
        const inherited = Object.assign(Object.create({ createdBy: PILOT.email }), ownerless(PERSONAL));
        expect(mayPayArrival({ actor: PILOT, arrival: inherited, policy: PERSONAL })).toBe(false);
      });

      it.each([
        ['null', null], ['undefined', undefined], ['an array', [own()]], ['a string', 'arrival'],
      ])('refuses %s as arrival, also to an admin and on shared access', (label, arrival) => {
        expect(mayPayArrival({ actor: ADMIN, arrival, policy: PERSONAL })).toBe(false);
        expect(mayPayArrival({ actor: PILOT, arrival, policy: SHARED })).toBe(false);
        expect(mayPayArrival({ actor: CENTRAL, arrival, policy: PERSONAL })).toBe(false);
      });
    });

    describe('payerRefusal', () => {
      it('keeps the central login\'s 403 not-owner, answers Firebase ID tokens not found', () => {
        expect(payerRefusal(CENTRAL)).toEqual(NOT_OWNER);
        expect(payerRefusal(PILOT)).toEqual(NOT_FOUND);
        expect(payerRefusal(GUEST)).toEqual(NOT_FOUND);
        expect(payerRefusal(ADMIN)).toEqual(NOT_FOUND);
      });
    });

    describe('isCentralLoginActor', () => {
      it.each([
        [{ uid: 'login:x' }, true],
        [{ uid: `${CENTRAL_LOGIN_UID_PREFIX}7f3c` }, true],
        [{ uid: 'kiosk' }, false],
        [{ uid: 'pilot-uid' }, false],
        [{ uid: 'xlogin:x' }, false],
        [{ uid: '' }, false],
        [{ uid: 7 }, false],
        [{}, false],
      ])('%j is %s', (actor, expected) => {
        expect(isCentralLoginActor(actor)).toBe(expected);
      });
    });

    describe('decidePaymentRecord', () => {
      describe('refusals, in order', () => {
        it('answers not found for no arrival', () => {
          expect(decide({ arrival: null, choice: { method: 'checkout' } })).toEqual(NOT_FOUND);
          expect(decide({ arrival: ['x'], choice: { method: 'checkout' } })).toEqual(NOT_FOUND);
        });

        it('refuses an arrival the caller may not pay: not found, for the central login not-owner', () => {
          expect(decide({ arrival: foreign(), choice: { method: 'checkout' } })).toEqual(NOT_FOUND);
          expect(decide({ actor: KIOSK, policy: KIOSK_CARD, arrival: own(KIOSK_CARD), choice: { method: 'card' } }))
            .toEqual(NOT_FOUND);
          expect(decide({ actor: CENTRAL, arrival: foreign(), choice: { method: 'checkout' } })).toEqual(NOT_OWNER);
        });

        it('refuses an arrival already paid or arranged', () => {
          expect(decide({ arrival: own(PERSONAL, { paymentMethod: { method: 'checkout', status: 'completed' } }), choice: { method: 'checkout' } }))
            .toEqual(ALREADY_PAID);
          expect(decide({ arrival: own(PERSONAL, { paymentMethod: { method: 'invoice', invoiceRecipientName: 'Fluggruppe A' } }), choice: { method: 'checkout' } }))
            .toEqual(ALREADY_PAID);
          expect(decide({ actor: KIOSK, policy: KIOSK_CARD, arrival: ownerless(KIOSK_CARD, { paymentMethod: { method: 'cash' } }), choice: { method: 'card' } }))
            .toEqual(ALREADY_PAID);
          expect(decide({ actor: KIOSK, policy: KIOSK_CARD, arrival: ownerless(KIOSK_CARD, { paymentMethod: { method: 'card', status: 'completed' } }), choice: { method: 'cash' } }))
            .toEqual(ALREADY_PAID);
        });

        it('lets a pending online payment and a pending terminal payment be chosen again', () => {
          expect(decide({ arrival: own(PERSONAL, { paymentMethod: { method: 'checkout', status: 'pending' } }), choice: { method: 'checkout' } }))
            .toMatchObject({ ok: true, method: 'checkout' });
          expect(decide({ actor: KIOSK, policy: KIOSK_CARD, arrival: ownerless(KIOSK_CARD, { paymentMethod: { method: 'card', status: 'pending' } }), choice: { method: 'cash' } }))
            .toMatchObject({ ok: true, method: 'cash', paymentMethod: { method: 'cash' } });
          expect(decide({ actor: KIOSK, policy: KIOSK_CARD, arrival: ownerless(KIOSK_CARD, { paymentMethod: { method: 'card', status: 'pending' } }), choice: { method: 'card' } }))
            .toMatchObject({ ok: true, method: 'card', paymentMethod: { method: 'card', status: 'pending' } });
        });

        it('refuses when nothing is due', () => {
          expect(decide({ arrival: own(PERSONAL, { feeTotalGross: 0 }), choice: { method: 'checkout' } })).toEqual(NO_PAYMENT_DUE);
          expect(decide({ policy: KIOSK_CARD, arrival: own(KIOSK_CARD), facts: { ...FACTS, isHomeBase: true }, choice: { method: 'checkout' } }))
            .toEqual(NO_PAYMENT_DUE);
        });

        it('refuses a method that is not offered to the caller', () => {
          expect(decide({ choice: { method: 'card_external' } })).toEqual(NOT_OFFERED);
          expect(decide({ choice: { method: 'cash' } })).toEqual(NOT_OFFERED);
          expect(decide({ choice: { method: 'bitcoin' } })).toEqual(NOT_OFFERED);
          expect(decide({ choice: { method: 'invoice', invoiceRecipientName: 'Fremde AG' } })).toEqual(NOT_OFFERED);
          expect(decide({ choice: { method: 'invoice' } })).toEqual(NOT_OFFERED);
          expect(decide({ facts: { ...FACTS, invoiceRecipientNames: [] }, choice: { method: 'invoice', invoiceRecipientName: 'Fluggruppe A' } }))
            .toEqual(NOT_OFFERED);
        });

        it('refuses an invoice recipient name that is too long, even when listed', () => {
          const name = 'x'.repeat(201);
          expect(decide({ facts: { ...FACTS, invoiceRecipientNames: [name] }, choice: { method: 'invoice', invoiceRecipientName: name } }))
            .toEqual(NOT_OFFERED);
          const longest = 'x'.repeat(200);
          expect(decide({ facts: { ...FACTS, invoiceRecipientNames: [longest] }, choice: { method: 'invoice', invoiceRecipientName: longest } }))
            .toMatchObject({ ok: true, paymentMethod: { method: 'invoice', invoiceRecipientName: longest } });
        });

        it('offers the terminal to kiosk sessions only, never to a pilot or the central login', () => {
          expect(decide({ policy: KIOSK_CARD, arrival: own(KIOSK_CARD), choice: { method: 'card' } })).toEqual(NOT_OFFERED);
          expect(decide({ actor: CENTRAL, policy: KIOSK_CARD, arrival: own(KIOSK_CARD), choice: { method: 'card' } })).toEqual(NOT_OFFERED);
          expect(decide({ actor: GUEST, policy: KIOSK_CARD, arrival: ownerless(KIOSK_CARD), choice: { method: 'card' } })).toEqual(NOT_OFFERED);
          expect(decide({ actor: KIOSK, policy: KIOSK_CARD, arrival: ownerless(KIOSK_CARD), choice: { method: 'card' } }))
            .toMatchObject({ ok: true, method: 'card' });
        });

        it.each([
          ['below one cent', 0.004],
          ['negative', -100],
          ['not a number', '30'],
          ['not finite', Infinity],
        ])('never starts a card payment for a stored fee %s', (label, feeTotalGross) => {
          expect(decide({ arrival: own(PERSONAL, { feeTotalGross }), choice: { method: 'checkout' } })).toEqual(NO_PAYMENT_DUE);
          expect(decide({ actor: KIOSK, policy: KIOSK_CARD, arrival: ownerless(KIOSK_CARD, { feeTotalGross }), choice: { method: 'card' } }))
            .toEqual(NO_PAYMENT_DUE);
        });

        describe('where the server computes the fees', () => {
          const FEE_PENDING = { ok: false, code: 'failed-precondition', reason: 'fee-pending' };
          const computed = fee => ({ ...FACTS, expectedFeeTotalGross: fee });

          it('refuses a card or online payment of a stored fee that is not the computed one', () => {
            expect(decide({ arrival: own(PERSONAL, { feeTotalGross: 0.5 }), facts: computed(30), choice: { method: 'checkout' } }))
              .toEqual(FEE_PENDING);
            expect(decide({
              actor: KIOSK, policy: KIOSK_CARD, arrival: ownerless(KIOSK_CARD, { feeTotalGross: 0.5 }),
              facts: computed(30), choice: { method: 'card' },
            })).toEqual(FEE_PENDING);
            expect(decide({ arrival: own(PERSONAL, { feeTotalGross: 30 }), facts: computed(null), choice: { method: 'checkout' } }))
              .toEqual(FEE_PENDING);
            expect(decide({ arrival: own(PERSONAL, { feeTotalGross: 30.01 }), facts: computed(30), choice: { method: 'checkout' } }))
              .toEqual(FEE_PENDING);
          });

          it('starts a card or online payment of the computed fee', () => {
            expect(decide({ arrival: own(PERSONAL, { feeTotalGross: 30 }), facts: computed(30), choice: { method: 'checkout' } }))
              .toMatchObject({ ok: true, method: 'checkout' });
            expect(decide({ arrival: own(PERSONAL, { feeTotalGross: 0.1 + 0.2 }), facts: computed(0.3), choice: { method: 'checkout' } }))
              .toMatchObject({ ok: true, method: 'checkout' });
          });

          it('records methods that charge nothing whatever the stored fee', () => {
            expect(decide({
              actor: KIOSK, policy: KIOSK_CARD, arrival: ownerless(KIOSK_CARD, { feeTotalGross: 0.5 }),
              facts: computed(30), choice: { method: 'cash' },
            })).toMatchObject({ ok: true, method: 'cash' });
            expect(decide({ arrival: own(PERSONAL, { feeTotalGross: 0.5 }), facts: computed(30), choice: { method: 'invoice', invoiceRecipientName: 'Fluggruppe A' } }))
              .toMatchObject({ ok: true, method: 'invoice' });
          });

          describe('where the server could not compute its fee', () => {
            const FEE_NOT_COMPUTABLE = { ok: false, code: 'failed-precondition', reason: 'fee-not-computable' };
            const uncomputable = { ...FACTS, feeUncomputable: true };

            it('refuses a card or online payment, whatever the stored fee', () => {
              expect(decide({ arrival: own(PERSONAL, { feeTotalGross: 30 }), facts: uncomputable, choice: { method: 'checkout' } }))
                .toEqual(FEE_NOT_COMPUTABLE);
              expect(decide({
                actor: KIOSK, policy: KIOSK_CARD, arrival: ownerless(KIOSK_CARD), facts: uncomputable, choice: { method: 'card' },
              })).toEqual(FEE_NOT_COMPUTABLE);
            });

            it('records methods that charge nothing', () => {
              expect(decide({
                actor: KIOSK, policy: KIOSK_CARD, arrival: ownerless(KIOSK_CARD), facts: uncomputable, choice: { method: 'cash' },
              })).toMatchObject({ ok: true, method: 'cash' });
              expect(decide({ facts: uncomputable, choice: { method: 'invoice', invoiceRecipientName: 'Fluggruppe A' } }))
                .toMatchObject({ ok: true, method: 'invoice' });
            });

            it('still answers the refusals that come first', () => {
              expect(decide({ arrival: own(PERSONAL, { feeTotalGross: 0.004 }), facts: uncomputable, choice: { method: 'checkout' } }))
                .toEqual(NO_PAYMENT_DUE);
              expect(decide({ facts: uncomputable, choice: { method: 'card' } })).toEqual(NOT_OFFERED);
            });
          });

          it('answers no payment due before a fee that differs', () => {
            expect(decide({ arrival: own(PERSONAL, { feeTotalGross: 0.004 }), facts: computed(30), choice: { method: 'checkout' } }))
              .toEqual(NO_PAYMENT_DUE);
          });
        });

        it('records cash for a fee below one cent (no card payment entry)', () => {
          expect(decide({ actor: KIOSK, policy: KIOSK_CARD, arrival: ownerless(KIOSK_CARD, { feeTotalGross: 0.004 }), choice: { method: 'cash' } }))
            .toMatchObject({ ok: true, method: 'cash' });
        });

        it('refuses an arrival in the locked period', () => {
          const lockedArrival = own(PERSONAL, { dateTime: BEFORE_LOCK, negativeTimestamp: -Date.parse(BEFORE_LOCK) });
          expect(decide({ arrival: lockedArrival, settings: { lockDate: LOCK_DATE, lockDateIso: LOCK_DATE_ISO }, choice: { method: 'checkout' } }))
            .toEqual(LOCKED);
          expect(decide({ actor: ADMIN, arrival: lockedArrival, settings: { lockDate: LOCK_DATE, lockDateIso: LOCK_DATE_ISO }, choice: { method: 'checkout' } }))
            .toEqual(LOCKED);
        });

        it('refuses another pilot\'s arrival before telling it is locked', () => {
          const lockedForeign = foreign(PERSONAL, { dateTime: BEFORE_LOCK, negativeTimestamp: -Date.parse(BEFORE_LOCK) });
          expect(decide({ arrival: lockedForeign, settings: { lockDate: LOCK_DATE, lockDateIso: LOCK_DATE_ISO }, choice: { method: 'checkout' } }))
            .toEqual(NOT_FOUND);
          expect(decide({ actor: CENTRAL, arrival: lockedForeign, settings: { lockDate: LOCK_DATE, lockDateIso: LOCK_DATE_ISO }, choice: { method: 'checkout' } }))
            .toEqual(NOT_OWNER);
        });

        it('refuses the central login an arrival whose owner differs in letter case, as its write would', () => {
          const otherCase = arrivalOf(PERSONAL, { createdBy: 'Pilot@Example.com' });
          expect(decide({ actor: CENTRAL, arrival: otherCase, choice: { method: 'checkout' } })).toEqual(NOT_OWNER);
        });

        it('checks the offer before the fee in cents and both before the lock', () => {
          const lockedArrival = own(PERSONAL, { dateTime: BEFORE_LOCK, negativeTimestamp: -Date.parse(BEFORE_LOCK), feeTotalGross: 0.004 });
          const settings = { lockDate: LOCK_DATE, lockDateIso: LOCK_DATE_ISO };
          expect(decide({ arrival: lockedArrival, settings, choice: { method: 'cash' } })).toEqual(NOT_OFFERED);
          expect(decide({ arrival: lockedArrival, settings, choice: { method: 'checkout' } })).toEqual(NO_PAYMENT_DUE);
          expect(decide({ arrival: own(PERSONAL, { dateTime: BEFORE_LOCK, negativeTimestamp: -Date.parse(BEFORE_LOCK), paymentMethod: { method: 'cash' } }), settings, choice: { method: 'checkout' } }))
            .toEqual(ALREADY_PAID);
        });
      });

      describe('what it records', () => {
        const expectPayment = (result, { actor, policy, arrival, facts }) => {
          expect(result.payment).toEqual(paymentOptions({
            arrival, policy, caller: paymentCaller(actor), isHomeBase: facts.isHomeBase, invoiceRecipientNames: facts.invoiceRecipientNames,
          }));
        };

        it('records cash as the method alone', () => {
          const arrival = ownerless(SHARED);
          const result = decide({ actor: GUEST, policy: SHARED, arrival, choice: { method: 'cash' } });
          expect(result).toEqual({ ok: true, paymentMethod: { method: 'cash' }, method: 'cash', payment: expect.any(Object) });
          expectPayment(result, { actor: GUEST, policy: SHARED, arrival, facts: FACTS });
        });

        it('records an invoice with its recipient', () => {
          const arrival = own();
          const result = decide({ arrival, choice: { method: 'invoice', invoiceRecipientName: 'Fluggruppe A' } });
          expect(result).toEqual({
            ok: true,
            paymentMethod: { method: 'invoice', invoiceRecipientName: 'Fluggruppe A' },
            method: 'invoice',
            invoiceRecipientName: 'Fluggruppe A',
            payment: expect.any(Object),
          });
          expectPayment(result, { actor: PILOT, policy: PERSONAL, arrival, facts: FACTS });
        });

        it('records an online payment as pending', () => {
          const arrival = own();
          const result = decide({ arrival, choice: { method: 'checkout' } });
          expect(result).toEqual({
            ok: true, paymentMethod: { method: 'checkout', status: 'pending' }, method: 'checkout', payment: expect.any(Object),
          });
          expectPayment(result, { actor: PILOT, policy: PERSONAL, arrival, facts: FACTS });
        });

        it('records a terminal payment of the kiosk as pending', () => {
          const arrival = ownerless(KIOSK_CARD);
          const result = decide({ actor: KIOSK, policy: KIOSK_CARD, arrival, choice: { method: 'card' } });
          expect(result).toEqual({
            ok: true, paymentMethod: { method: 'card', status: 'pending' }, method: 'card', payment: expect.any(Object),
          });
          expectPayment(result, { actor: KIOSK, policy: KIOSK_CARD, arrival, facts: FACTS });
        });

        it('ignores an invoice recipient sent with another method', () => {
          const online = decide({ choice: { method: 'checkout', invoiceRecipientName: 'Fluggruppe A' } });
          expect(online).toEqual({
            ok: true, paymentMethod: { method: 'checkout', status: 'pending' }, method: 'checkout', payment: expect.any(Object),
          });
          expect(online).not.toHaveProperty('invoiceRecipientName');

          const cash = decide({
            actor: KIOSK, policy: KIOSK_CARD, arrival: ownerless(KIOSK_CARD), choice: { method: 'cash', invoiceRecipientName: 'Fluggruppe A' },
          });
          expect(cash).toEqual({ ok: true, paymentMethod: { method: 'cash' }, method: 'cash', payment: expect.any(Object) });
          expect(cash).not.toHaveProperty('invoiceRecipientName');
        });

        it('takes nothing but method and recipient from the choice', () => {
          const result = decide({ choice: { method: 'checkout', status: 'completed', amount: 1, owner: 'x' } });
          expect(result.paymentMethod).toEqual({ method: 'checkout', status: 'pending' });
        });

        it('lets an admin record a payment for another pilot\'s arrival', () => {
          expect(decide({ actor: ADMIN, arrival: foreign(), choice: { method: 'checkout' } }))
            .toMatchObject({ ok: true, paymentMethod: { method: 'checkout', status: 'pending' } });
        });

        it('lets guest and kiosk pay ownerless arrivals as the write rule lets them write them', () => {
          expect(decide({ actor: GUEST, arrival: ownerless(), choice: { method: 'checkout' } }))
            .toMatchObject({ ok: true, method: 'checkout' });
          expect(decide({ actor: GUEST, arrival: own(), choice: { method: 'checkout' } })).toEqual(NOT_FOUND);
        });
      });
    });
  });
});
