'use strict';

const { getArrivalPayment, payArrival, FEE_WAIT } = require('./payArrival');
const { FeeNotComputableError } = require('../../fees');
const { loadVariant } = require('../domain/testing/projectPolicies');
const { stored, LOCK_DATE, LOCK_DATE_ISO, BEFORE_LOCK } = require('../domain/testing/movementCases');

const KEY = '-Nabc123_XYZ-def4567';
const PAYMENT_ID = '-Npay1aaaaaaaaaaaaaa';
// A token of the central login: its address is always verified (loginActor).
const PILOT = { uid: 'login:s1', email: 'pilot@example.com', emailVerified: true, isAdmin: false, isGuest: false, isKiosk: false, scopes: ['movements:write'] };
// Firebase ID tokens of the web app.
const WEB_PILOT = { uid: 'firebase-uid-1', email: 'pilot@example.com', emailVerified: true, isAdmin: false, isGuest: false, isKiosk: false };
const KIOSK = { uid: 'kiosk', email: null, isAdmin: false, isGuest: false, isKiosk: true };
const GUEST = { uid: 'guest', email: null, isAdmin: false, isGuest: true, isKiosk: false };

const NO_LOCK = { lockDate: null, lockDateIso: null, customsBaseUrl: null };

// In-memory ports. The repository's recordPaymentMethodIf runs `decide` as
// the adapter's transaction does: first on null (nothing cached), then on
// the stored value (or `storedAtRecord`, a change between the load and the
// record), and writes paymentMethod iff the last decision allows it.
// `expected`: the fee the server computes for the arrival (only asked where
// the facts say that it computes the fees), or a function of the arrival.
function repositoryWith({ arrival, facts = {}, feeLater, settings = NO_LOCK, storedAtRecord, expected } = {}) {
  let current = arrival;
  let reads = 0;
  const repository = {
    get stored() {
      return current;
    },
    findMovement: jest.fn(async () => {
      reads += 1;
      if (feeLater && reads > feeLater.after) {
        current = { ...current, feeTotalGross: feeLater.fee };
      }
      return current;
    }),
    loadWriteSettings: jest.fn(async () => settings),
    expectedFeeTotalGross: jest.fn(async stored => (typeof expected === 'function' ? expected(stored) : expected)),
    loadPaymentFacts: jest.fn(async () => ({ invoiceRecipientNames: [], isHomeBase: false, ...facts })),
    recordPaymentMethodIf: jest.fn(async (key, decide) => {
      if (storedAtRecord !== undefined) {
        current = storedAtRecord;
      }
      let decision = decide(null);
      if (current !== null) {
        decision = decide(JSON.parse(JSON.stringify(current)));
      }
      if (!decision.ok) {
        return decision;
      }
      current = { ...current, paymentMethod: decision.paymentMethod };
      return { ...decision, arrival: current };
    }),
    // Ports the payment must not use: it writes only through the transaction.
    updateMovementIf: jest.fn(async () => { throw new Error('no movement update expected'); }),
    createMovement: jest.fn(async () => 'x'),
  };
  return repository;
}

function cardPaymentsWith({ checkout = { url: 'https://pay.example.com/c/1' } } = {}) {
  return {
    create: jest.fn(async () => PAYMENT_ID),
    waitForCheckout: jest.fn(async () => checkout),
  };
}

describe('functions', () => {
  describe('movements/application/payArrival', () => {
    const { policy } = loadVariant('lsze'); // checkout (notKiosk), card_external (kiosk), invoice; homebasePayment
    const kioskCard = loadVariant('lszt').policy; // card and cash for the kiosk; no homebasePayment
    const shared = loadVariant('lspv').policy;
    const arrival = (overrides = {}, onPolicy = policy) => ({
      ...stored('arrival', onPolicy, { createdBy: PILOT.email }),
      landingFeeSingle: 27.75, landingFeeTotal: 27.75, feeTotalGross: 30, ...overrides,
    });
    const ownerless = (overrides = {}, onPolicy = kioskCard) => {
      const movement = { ...stored('arrival', onPolicy, {}), landingFeeSingle: 27.75, landingFeeTotal: 27.75, feeTotalGross: 30, ...overrides };
      return movement;
    };
    const sleep = jest.fn(async () => undefined);
    const run = (useCase, repository, props = {}) => useCase({
      repository, cardPayments: props.cardPayments || cardPaymentsWith(), policy, actor: PILOT, key: KEY, sleep,
      now: () => 1700000000000, ...props,
    });

    beforeEach(() => sleep.mockClear());

    describe('getArrivalPayment', () => {
      it('offers the pilot what the app would: online payment, invoice to their recipients', async () => {
        const repository = repositoryWith({ arrival: arrival(), facts: { invoiceRecipientNames: ['Fluggruppe A'] } });

        expect(await run(getArrivalPayment, repository)).toEqual({
          ok: true, due: true, amount: 30, currency: 'CHF', state: 'open',
          options: [{ method: 'checkout' }, { method: 'invoice', invoiceRecipientName: 'Fluggruppe A' }],
        });
        expect(repository.loadPaymentFacts).toHaveBeenCalledWith(PILOT, expect.objectContaining({ feeTotalGross: 30 }));
      });

      it('waits briefly for the fee the server computes after the write', async () => {
        const repository = repositoryWith({
          arrival: arrival({ feeTotalGross: undefined }), facts: { serverComputesFees: true }, feeLater: { after: 2, fee: 30 },
          expected: 30,
        });

        expect((await run(getArrivalPayment, repository)).amount).toBe(30);
        expect(sleep).toHaveBeenCalledTimes(2);
        expect(sleep).toHaveBeenCalledWith(FEE_WAIT.intervalMs);
      });

      it('gives up waiting for the fee after the configured attempts', async () => {
        const repository = repositoryWith({
          arrival: arrival({ feeTotalGross: undefined }), facts: { serverComputesFees: true }, expected: 30,
        });

        expect(await run(getArrivalPayment, repository)).toMatchObject({ ok: true, due: false, amount: null });
        expect(sleep).toHaveBeenCalledTimes(FEE_WAIT.attempts);
      });

      it('answers at once where no server computes the fee (no landing fee strategy)', async () => {
        for (const facts of [{ serverComputesFees: false }, {}]) {
          const repository = repositoryWith({ arrival: arrival({ feeTotalGross: undefined }), facts, feeLater: { after: 1, fee: 30 } });

          expect(await run(getArrivalPayment, repository)).toEqual({
            ok: true, due: false, amount: null, currency: 'CHF', options: [], state: 'open',
          });
          expect(repository.findMovement).toHaveBeenCalledTimes(1);
        }
        expect(sleep).not.toHaveBeenCalled();
      });

      it('waits while the stored fee is not yet the one the server computes (the wizard\'s own fee)', async () => {
        const repository = repositoryWith({
          arrival: arrival({ feeTotalGross: 25 }), facts: { serverComputesFees: true }, feeLater: { after: 2, fee: 30 }, expected: 30,
        });

        expect((await run(getArrivalPayment, repository)).amount).toBe(30);
        expect(sleep).toHaveBeenCalledTimes(2);
        expect(repository.expectedFeeTotalGross).toHaveBeenCalledWith(expect.objectContaining({ feeTotalGross: 30 }));
      });

      it('answers at once when the stored fee is the one the server computes', async () => {
        const repository = repositoryWith({ arrival: arrival(), facts: { serverComputesFees: true }, expected: 30 });

        expect((await run(getArrivalPayment, repository)).amount).toBe(30);
        expect(sleep).not.toHaveBeenCalled();
        expect(repository.findMovement).toHaveBeenCalledTimes(1);
      });

      it('asks for no computed fee where no server computes it', async () => {
        const repository = repositoryWith({ arrival: arrival(), expected: 99 });

        expect((await run(getArrivalPayment, repository)).amount).toBe(30);
        expect(repository.expectedFeeTotalGross).not.toHaveBeenCalled();
      });

      it('does not wait for a fee that is never asked for (home-base aircraft without homebasePayment)', async () => {
        const repository = repositoryWith({ arrival: arrival({ feeTotalGross: undefined }, kioskCard), facts: { isHomeBase: true } });

        expect(await run(getArrivalPayment, repository, { policy: kioskCard }))
          .toEqual({ ok: true, due: false, amount: null, currency: 'CHF', options: [], state: 'open' });
        expect(sleep).not.toHaveBeenCalled();
        // The facts come first: they decide whether to wait at all.
        expect(repository.loadPaymentFacts).toHaveBeenCalledTimes(1);
      });

      it('answers a Firebase pilot not found for another pilot\'s arrival, the central login not-owner', async () => {
        const foreign = arrival({ createdBy: 'other@example.com' });
        expect(await run(getArrivalPayment, repositoryWith({ arrival: foreign }), { actor: WEB_PILOT }))
          .toEqual({ ok: false, code: 'not-found', reason: 'not-found' });
        expect(await run(getArrivalPayment, repositoryWith({ arrival: foreign })))
          .toEqual({ ok: false, code: 'permission-denied', reason: 'not-owner' });
      });

      it('lets the kiosk and the guest load ownerless arrivals, not owned ones', async () => {
        expect(await run(getArrivalPayment, repositoryWith({ arrival: ownerless() }), { actor: KIOSK, policy: kioskCard }))
          .toEqual({ ok: true, due: true, amount: 30, currency: 'CHF', state: 'open', options: [{ method: 'card' }, { method: 'cash' }] });
        expect(await run(getArrivalPayment, repositoryWith({ arrival: arrival({}, kioskCard) }), { actor: KIOSK, policy: kioskCard }))
          .toEqual({ ok: false, code: 'not-found', reason: 'not-found' });
        expect((await run(getArrivalPayment, repositoryWith({ arrival: ownerless({}, policy) }), { actor: GUEST })).ok).toBe(true);
      });

      it('answers not found for no arrival', async () => {
        expect(await run(getArrivalPayment, repositoryWith({ arrival: null })))
          .toEqual({ ok: false, code: 'not-found', reason: 'not-found' });
      });

      it('shows a terminal payment not completed as open', async () => {
        const repository = repositoryWith({ arrival: ownerless({ paymentMethod: { method: 'card', status: 'pending' } }) });

        expect(await run(getArrivalPayment, repository, { actor: KIOSK, policy: kioskCard })).toMatchObject({ ok: true, state: 'open' });
      });
    });

    describe('payArrival', () => {
      it('starts an online payment: method pending, then the entry from the recorded arrival, the checkout URL', async () => {
        const repository = repositoryWith({ arrival: arrival() });
        const cardPayments = cardPaymentsWith();

        expect(await run(payArrival, repository, { cardPayments, choice: { method: 'checkout' } }))
          .toEqual({ ok: true, method: 'checkout', checkoutUrl: 'https://pay.example.com/c/1', paymentId: PAYMENT_ID });
        expect(repository.stored.paymentMethod).toEqual({ method: 'checkout', status: 'pending' });
        expect(repository.recordPaymentMethodIf).toHaveBeenCalledWith(KEY, expect.any(Function));
        expect(cardPayments.create).toHaveBeenCalledTimes(1);
        expect(cardPayments.create.mock.calls[0]).toEqual([{
          amount: 3000, currency: 'CHF', method: 'checkout', email: 'pilot@example.com',
          immatriculation: repository.stored.immatriculation, landings: repository.stored.landingCount,
          landingFeeSingle: 27.75, landingFeeTotal: 27.75, refNr: '4567', arrivalReference: KEY, status: 'pending',
          timestamp: 1700000000000, owner: 'login:s1', returnTo: 'app',
        }]);
        expect(cardPayments.waitForCheckout).toHaveBeenCalledWith(PAYMENT_ID);
        // The method is recorded before the payment exists, so a paid payment always finds it pending.
        expect(repository.recordPaymentMethodIf.mock.invocationCallOrder[0])
          .toBeLessThan(cardPayments.create.mock.invocationCallOrder[0]);
        expect(repository.updateMovementIf).not.toHaveBeenCalled();
      });

      it('sends only a pilot of the pilot app back to the pilot app from the checkout', async () => {
        const repository = repositoryWith({ arrival: arrival() });
        const cardPayments = cardPaymentsWith();

        expect((await run(payArrival, repository, { cardPayments, actor: WEB_PILOT, choice: { method: 'checkout' } })).ok).toBe(true);
        expect(cardPayments.create.mock.calls[0][0]).not.toHaveProperty('returnTo');
        expect(cardPayments.create.mock.calls[0][0].owner).toBe('firebase-uid-1');
      });

      it('builds the entry from the arrival the transaction committed', async () => {
        const repository = repositoryWith({ arrival: arrival(), storedAtRecord: arrival({ feeTotalGross: 36.15 }) });
        const cardPayments = cardPaymentsWith();

        expect((await run(payArrival, repository, { cardPayments, choice: { method: 'checkout' } })).ok).toBe(true);
        expect(cardPayments.create.mock.calls[0][0].amount).toBe(3615);
      });

      it('starts a terminal payment of the kiosk for an ownerless arrival without waiting for an answer', async () => {
        const repository = repositoryWith({ arrival: ownerless() });
        const cardPayments = cardPaymentsWith();

        expect(await run(payArrival, repository, { cardPayments, actor: KIOSK, policy: kioskCard, choice: { method: 'card' } }))
          .toEqual({ ok: true, method: 'card', paymentId: PAYMENT_ID });
        expect(repository.stored.paymentMethod).toEqual({ method: 'card', status: 'pending' });
        const entry = cardPayments.create.mock.calls[0][0];
        expect(entry).toMatchObject({ amount: 3000, method: 'card', owner: 'kiosk', arrivalReference: KEY, status: 'pending' });
        expect(entry).not.toHaveProperty('returnTo');
        expect(cardPayments.waitForCheckout).not.toHaveBeenCalled();
      });

      it('marks an online payment started at the kiosk, and no other', async () => {
        const kioskOnline = loadVariant('lszo').policy;
        const entryOf = async (actor, stored) => {
          const cardPayments = cardPaymentsWith();
          await run(payArrival, repositoryWith({ arrival: stored }), { cardPayments, actor, policy: kioskOnline, choice: { method: 'checkout' } });
          return cardPayments.create.mock.calls[0][0];
        };

        expect(await entryOf(KIOSK, ownerless({}, kioskOnline))).toMatchObject({ method: 'checkout', owner: 'kiosk', kiosk: true });
        expect(await entryOf(GUEST, ownerless({}, kioskOnline))).not.toHaveProperty('kiosk');
        expect(await entryOf(WEB_PILOT, arrival({}, kioskOnline))).not.toHaveProperty('kiosk');
      });

      it('starts the online payment the kiosk chose among those limited to some payment methods', async () => {
        const limited = {
          ...kioskCard,
          paymentMethods: [
            { name: 'card' },
            { name: 'checkout', authCondition: 'kiosk', paymentMethodTypes: ['twint'] },
            { name: 'checkout', authCondition: 'kiosk', paymentMethodTypes: ['paypal'] },
          ],
        };
        const pay = async paymentMethodTypes => {
          const repository = repositoryWith({ arrival: ownerless() });
          const cardPayments = cardPaymentsWith();
          const result = await run(payArrival, repository, {
            cardPayments, actor: KIOSK, policy: limited, choice: { method: 'checkout', paymentMethodTypes },
          });
          return { result, stored: repository.stored.paymentMethod, entries: cardPayments.create.mock.calls.map(([entry]) => entry) };
        };

        const paypal = await pay(['paypal']);
        expect(paypal.result).toEqual({ ok: true, method: 'checkout', checkoutUrl: 'https://pay.example.com/c/1', paymentId: PAYMENT_ID });
        expect(paypal.stored).toEqual({ method: 'checkout', status: 'pending' });
        expect(paypal.entries).toEqual([expect.objectContaining({ method: 'checkout', paymentMethodTypes: { paypal: true }, kiosk: true })]);

        // Only what the project offers: never every method, nor another one.
        for (const types of [undefined, [], ['card'], ['twint', 'paypal']]) {
          const refused = await pay(types);
          expect(refused.result).toEqual({ ok: false, code: 'invalid-argument', reason: 'method-not-offered' });
          expect(refused.stored).toBeUndefined();
          expect(refused.entries).toEqual([]);
        }
      });

      it('refuses the kiosk an owned arrival and lets the guest pay an ownerless one online', async () => {
        const owned = repositoryWith({ arrival: arrival({}, kioskCard) });
        const cardPayments = cardPaymentsWith();
        expect(await run(payArrival, owned, { cardPayments, actor: KIOSK, policy: kioskCard, choice: { method: 'card' } }))
          .toEqual({ ok: false, code: 'not-found', reason: 'not-found' });
        expect(owned.recordPaymentMethodIf).not.toHaveBeenCalled();
        expect(cardPayments.create).not.toHaveBeenCalled();

        const guestPays = repositoryWith({ arrival: ownerless({}, policy) });
        expect(await run(payArrival, guestPays, { actor: GUEST, choice: { method: 'checkout' } }))
          .toMatchObject({ ok: true, method: 'checkout' });
        expect(guestPays.stored.paymentMethod).toEqual({ method: 'checkout', status: 'pending' });
      });

      it('records an invoice to an offered recipient only', async () => {
        const repository = repositoryWith({ arrival: arrival(), facts: { invoiceRecipientNames: ['Fluggruppe A'] } });
        const cardPayments = cardPaymentsWith();

        expect(await run(payArrival, repository, { cardPayments, choice: { method: 'invoice', invoiceRecipientName: 'Fremde AG' } }))
          .toEqual({ ok: false, code: 'invalid-argument', reason: 'method-not-offered' });
        expect(await run(payArrival, repository, { cardPayments, choice: { method: 'card_external' } }))
          .toEqual({ ok: false, code: 'invalid-argument', reason: 'method-not-offered' });
        expect(repository.recordPaymentMethodIf).not.toHaveBeenCalled();
        expect(await run(payArrival, repository, { cardPayments, choice: { method: 'invoice', invoiceRecipientName: 'Fluggruppe A' } }))
          .toEqual({ ok: true, method: 'invoice', invoiceRecipientName: 'Fluggruppe A' });
        expect(repository.stored.paymentMethod).toEqual({ method: 'invoice', invoiceRecipientName: 'Fluggruppe A' });
        expect(cardPayments.create).not.toHaveBeenCalled();
      });

      it('refuses on the loaded arrival what the domain refuses, before the transaction', async () => {
        const longName = 'A'.repeat(201);
        const repository = repositoryWith({ arrival: arrival(), facts: { invoiceRecipientNames: [longName] } });

        expect(await run(payArrival, repository, { choice: { method: 'invoice', invoiceRecipientName: longName } }))
          .toEqual({ ok: false, code: 'invalid-argument', reason: 'method-not-offered' });
        expect(repository.recordPaymentMethodIf).not.toHaveBeenCalled();
        expect(repository.stored.paymentMethod).toBeUndefined();
      });

      it('records cash on site without a card payment', async () => {
        const repository = repositoryWith({ arrival: ownerless() });
        const cardPayments = cardPaymentsWith();

        expect(await run(payArrival, repository, { cardPayments, actor: KIOSK, policy: kioskCard, choice: { method: 'cash' } }))
          .toEqual({ ok: true, method: 'cash' });
        expect(repository.stored.paymentMethod).toEqual({ method: 'cash' });
        expect(cardPayments.create).not.toHaveBeenCalled();
      });

      it('never offers the terminal to a pilot', async () => {
        const repository = repositoryWith({ arrival: arrival({}, kioskCard) });
        const cardPayments = cardPaymentsWith();

        expect(await run(payArrival, repository, { cardPayments, policy: kioskCard, choice: { method: 'card' } }))
          .toEqual({ ok: false, code: 'invalid-argument', reason: 'method-not-offered' });
        expect(cardPayments.create).not.toHaveBeenCalled();
      });

      it('refuses what cannot be paid: another pilot\'s, paid, or nothing due, without recording', async () => {
        const cases = [
          [arrival({ createdBy: 'other@example.com' }), PILOT, { ok: false, code: 'permission-denied', reason: 'not-owner' }],
          [arrival({ createdBy: 'other@example.com' }), WEB_PILOT, { ok: false, code: 'not-found', reason: 'not-found' }],
          [arrival({ paymentMethod: { method: 'invoice', invoiceRecipientName: 'A' } }), PILOT,
            { ok: false, code: 'failed-precondition', reason: 'already-paid' }],
          [arrival({ feeTotalGross: 0 }), PILOT, { ok: false, code: 'failed-precondition', reason: 'no-payment-due' }],
          [null, PILOT, { ok: false, code: 'not-found', reason: 'not-found' }],
        ];
        for (const [stored, actor, expected] of cases) {
          const repository = repositoryWith({ arrival: stored });
          const cardPayments = cardPaymentsWith();
          expect(await run(payArrival, repository, { cardPayments, actor, choice: { method: 'checkout' } })).toEqual(expected);
          expect(repository.recordPaymentMethodIf).not.toHaveBeenCalled();
          expect(cardPayments.create).not.toHaveBeenCalled();
        }
      });

      describe('where the server computes the fees', () => {
        const computing = { serverComputesFees: true };

        it('refuses a payment of a stored fee lowered below the computed one, creating nothing', async () => {
          const cases = [
            [arrival({ feeTotalGross: 0.5 }), { choice: { method: 'checkout' } }],
            [ownerless({ feeTotalGross: 0.5 }), { actor: KIOSK, policy: kioskCard, choice: { method: 'card' } }],
          ];
          for (const [stored, props] of cases) {
            sleep.mockClear();
            const repository = repositoryWith({ arrival: stored, facts: computing, expected: 30 });
            const cardPayments = cardPaymentsWith();

            expect(await run(payArrival, repository, { cardPayments, ...props }))
              .toEqual({ ok: false, code: 'failed-precondition', reason: 'fee-pending' });
            expect(repository.stored.paymentMethod).toBeUndefined();
            expect(repository.recordPaymentMethodIf).not.toHaveBeenCalled();
            expect(cardPayments.create).not.toHaveBeenCalled();
            expect(sleep).toHaveBeenCalledTimes(FEE_WAIT.attempts);
          }
        });

        it('refuses a fee lowered between the load and the transaction, creating nothing', async () => {
          const repository = repositoryWith({
            arrival: arrival(), facts: computing, expected: 30, storedAtRecord: arrival({ feeTotalGross: 0.5 }),
          });
          const cardPayments = cardPaymentsWith();

          expect(await run(payArrival, repository, { cardPayments, choice: { method: 'checkout' } }))
            .toEqual({ ok: false, code: 'failed-precondition', reason: 'fee-pending' });
          expect(repository.stored.paymentMethod).toBeUndefined();
          expect(cardPayments.create).not.toHaveBeenCalled();
        });

        it('refuses where the server computes no fee although one is stored', async () => {
          const repository = repositoryWith({ arrival: arrival(), facts: computing, expected: null });
          const cardPayments = cardPaymentsWith();

          expect(await run(payArrival, repository, { cardPayments, choice: { method: 'checkout' } }))
            .toEqual({ ok: false, code: 'failed-precondition', reason: 'fee-pending' });
          expect(cardPayments.create).not.toHaveBeenCalled();
        });

        it('waits for the fee function when the wizard wrote another fee, then charges the computed one', async () => {
          const repository = repositoryWith({
            arrival: arrival({ feeTotalGross: 25 }), facts: computing, feeLater: { after: 2, fee: 30 }, expected: 30,
          });
          const cardPayments = cardPaymentsWith();

          expect(await run(payArrival, repository, { cardPayments, choice: { method: 'checkout' } }))
            .toMatchObject({ ok: true, method: 'checkout' });
          expect(cardPayments.create.mock.calls[0][0].amount).toBe(3000);
          expect(sleep).toHaveBeenCalledTimes(2);
        });

        it('records cash and invoices without comparing fees (nothing is charged)', async () => {
          const repository = repositoryWith({ arrival: ownerless({ feeTotalGross: 25 }), facts: computing, expected: 30 });

          expect(await run(payArrival, repository, { actor: KIOSK, policy: kioskCard, choice: { method: 'cash' } }))
            .toEqual({ ok: true, method: 'cash' });
        });

        describe('when reading what the fee depends on fails (e.g. the database)', () => {
          const broken = options => {
            const repository = repositoryWith(options);
            repository.expectedFeeTotalGross.mockRejectedValue(new Error('database down'));
            return repository;
          };

          it('fails the payment, as any other read does, and reports no fee problem', async () => {
            const reportFeeError = jest.fn();
            await expect(run(getArrivalPayment, broken({ arrival: arrival(), facts: computing }), { reportFeeError }))
              .rejects.toThrow('database down');

            const repository = broken({ arrival: ownerless(), facts: computing });
            const cardPayments = cardPaymentsWith();
            await expect(run(payArrival, repository, {
              cardPayments, actor: KIOSK, policy: kioskCard, choice: { method: 'cash' }, reportFeeError,
            })).rejects.toThrow('database down');
            expect(repository.recordPaymentMethodIf).not.toHaveBeenCalled();
            expect(cardPayments.create).not.toHaveBeenCalled();
            expect(reportFeeError).not.toHaveBeenCalled();
          });
        });

        describe('when the server cannot compute its fee (a strategy it does not have)', () => {
          const failing = options => {
            const repository = repositoryWith(options);
            repository.expectedFeeTotalGross.mockRejectedValue(new FeeNotComputableError('Unknown landing-fee strategy'));
            return repository;
          };

          it('still answers the payment with the stored fee, reports the failure once and does not wait', async () => {
            const reportFeeError = jest.fn();
            const repository = failing({
              arrival: arrival({ feeTotalGross: 25 }), facts: { ...computing, invoiceRecipientNames: ['Fluggruppe A'] },
            });

            expect(await run(getArrivalPayment, repository, { reportFeeError })).toEqual({
              ok: true, due: true, amount: 25, currency: 'CHF', state: 'open',
              options: [{ method: 'invoice', invoiceRecipientName: 'Fluggruppe A' }],
            });
            expect(reportFeeError).toHaveBeenCalledTimes(1);
            expect(reportFeeError).toHaveBeenCalledWith();
            expect(sleep).not.toHaveBeenCalled();
          });

          it('offers no card or online payment, which would be refused', async () => {
            const kiosk = failing({ arrival: ownerless(), facts: computing });
            expect((await run(getArrivalPayment, kiosk, { actor: KIOSK, policy: kioskCard })).options)
              .toEqual([{ method: 'cash' }]);

            const onlyOnline = failing({ arrival: arrival(), facts: computing });
            expect(await run(getArrivalPayment, onlyOnline)).toEqual({
              ok: true, due: true, amount: 30, currency: 'CHF', state: 'open', options: [],
            });
          });

          it('offers card and online payments where the fee is computed', async () => {
            const kiosk = repositoryWith({ arrival: ownerless(), facts: computing, expected: 30 });
            expect((await run(getArrivalPayment, kiosk, { actor: KIOSK, policy: kioskCard })).options)
              .toEqual([{ method: 'card' }, { method: 'cash' }]);
          });

          it('stops waiting when the computation fails on a later attempt', async () => {
            const reportFeeError = jest.fn();
            let calls = 0;
            const repository = repositoryWith({
              arrival: arrival({ feeTotalGross: 25 }), facts: computing,
              expected: () => {
                calls += 1;
                if (calls > 1) throw new FeeNotComputableError('Unknown landing-fee strategy');
                return 30;
              },
            });

            expect(await run(getArrivalPayment, repository, { reportFeeError })).toMatchObject({ ok: true, amount: 25 });
            expect(reportFeeError).toHaveBeenCalledTimes(1);
            expect(sleep).toHaveBeenCalledTimes(1);
          });

          it('records cash and an invoice (nothing is charged)', async () => {
            const kiosk = failing({ arrival: ownerless(), facts: computing });
            expect(await run(payArrival, kiosk, { actor: KIOSK, policy: kioskCard, choice: { method: 'cash' } }))
              .toEqual({ ok: true, method: 'cash' });
            expect(kiosk.stored.paymentMethod).toEqual({ method: 'cash' });

            const pilot = failing({ arrival: arrival(), facts: { ...computing, invoiceRecipientNames: ['Fluggruppe A'] } });
            expect(await run(payArrival, pilot, { choice: { method: 'invoice', invoiceRecipientName: 'Fluggruppe A' } }))
              .toEqual({ ok: true, method: 'invoice', invoiceRecipientName: 'Fluggruppe A' });
          });

          it('refuses a card or online payment, recording and creating nothing', async () => {
            const cases = [
              [arrival(), { choice: { method: 'checkout' } }],
              [ownerless(), { actor: KIOSK, policy: kioskCard, choice: { method: 'card' } }],
            ];
            for (const [stored, props] of cases) {
              const repository = failing({ arrival: stored, facts: computing });
              const cardPayments = cardPaymentsWith();

              expect(await run(payArrival, repository, { cardPayments, ...props }))
                .toEqual({ ok: false, code: 'failed-precondition', reason: 'fee-not-computable' });
              expect(repository.stored.paymentMethod).toBeUndefined();
              expect(repository.recordPaymentMethodIf).not.toHaveBeenCalled();
              expect(cardPayments.create).not.toHaveBeenCalled();
            }
          });
        });
      });

      it('refuses a stored fee below one cent for an online payment', async () => {
        const repository = repositoryWith({ arrival: arrival({ feeTotalGross: 0.004 }) });
        const cardPayments = cardPaymentsWith();

        expect(await run(payArrival, repository, { cardPayments, choice: { method: 'checkout' } }))
          .toEqual({ ok: false, code: 'failed-precondition', reason: 'no-payment-due' });
        expect(repository.stored.paymentMethod).toBeUndefined();
        expect(cardPayments.create).not.toHaveBeenCalled();
      });

      it('refuses an account with the owner\'s address unverified where logins are personal, without writing', async () => {
        const unverified = { uid: 'firebase-uid-2', email: 'pilot@example.com', emailVerified: false, isAdmin: false, isGuest: false, isKiosk: false };
        const guestWithEmail = { uid: 'guest', email: 'pilot@example.com', emailVerified: false, isAdmin: false, isGuest: true, isKiosk: false };
        const unverifiedCentral = { ...PILOT, emailVerified: false };
        for (const [actor, expected] of [
          [unverified, { ok: false, code: 'not-found', reason: 'not-found' }],
          [guestWithEmail, { ok: false, code: 'not-found', reason: 'not-found' }],
          [unverifiedCentral, { ok: false, code: 'permission-denied', reason: 'not-owner' }],
        ]) {
          const repository = repositoryWith({ arrival: arrival() });
          const cardPayments = cardPaymentsWith();
          expect(await run(getArrivalPayment, repository, { actor })).toEqual(expected);
          expect(await run(payArrival, repository, { cardPayments, actor, choice: { method: 'checkout' } })).toEqual(expected);
          expect(repository.recordPaymentMethodIf).not.toHaveBeenCalled();
          expect(cardPayments.create).not.toHaveBeenCalled();
        }
      });

      it('lets a login with an unverified address pay its arrival where access is shared', async () => {
        const unverified = { uid: 'firebase-uid-2', email: 'pilot@example.com', emailVerified: false, isAdmin: false, isGuest: false, isKiosk: false };
        const repository = repositoryWith({ arrival: { ...stored('arrival', shared, { createdBy: PILOT.email }), feeTotalGross: 30 } });

        expect((await run(getArrivalPayment, repository, { actor: unverified, policy: shared })).ok).toBe(true);
        expect(await run(payArrival, repository, { actor: unverified, policy: shared, choice: { method: 'cash' } }))
          .toEqual({ ok: true, method: 'cash' });
      });

      it('lets a pending online payment be started again, and reports a failed or slow one', async () => {
        const pending = arrival({ paymentMethod: { method: 'checkout', status: 'pending' } });
        expect((await run(payArrival, repositoryWith({ arrival: pending }), { choice: { method: 'checkout' } })).ok).toBe(true);
        expect(await run(payArrival, repositoryWith({ arrival: arrival() }), {
          cardPayments: cardPaymentsWith({ checkout: { failed: true } }), choice: { method: 'checkout' },
        })).toEqual({ ok: false, code: 'failed-precondition', reason: 'checkout-failed' });
        expect(await run(payArrival, repositoryWith({ arrival: arrival() }), {
          cardPayments: cardPaymentsWith({ checkout: { pending: true } }), choice: { method: 'checkout' },
        })).toEqual({ ok: true, method: 'checkout', checkoutUrl: null, paymentId: PAYMENT_ID });
      });

      it('answers no checkout URL that is not https', async () => {
        expect(await run(payArrival, repositoryWith({ arrival: arrival() }), {
          cardPayments: cardPaymentsWith({ checkout: { url: 'http://pay.example.com/c/1' } }), choice: { method: 'checkout' },
        })).toEqual({ ok: true, method: 'checkout', checkoutUrl: null, paymentId: PAYMENT_ID });
        expect(await run(payArrival, repositoryWith({ arrival: arrival() }), {
          cardPayments: cardPaymentsWith({ checkout: { url: 'javascript:alert(1)' } }), choice: { method: 'checkout' },
        })).toMatchObject({ checkoutUrl: null });
      });

      it('lets a terminal payment that failed or was cancelled be paid otherwise', async () => {
        const repository = repositoryWith({ arrival: ownerless({ paymentMethod: { method: 'card', status: 'pending' } }) });

        expect(await run(payArrival, repository, { actor: KIOSK, policy: kioskCard, choice: { method: 'cash' } }))
          .toEqual({ ok: true, method: 'cash' });
        expect(repository.stored.paymentMethod).toEqual({ method: 'cash' });
      });

      it('refuses an arrival in the locked period without creating a payment', async () => {
        const locked = arrival({ dateTime: BEFORE_LOCK, negativeTimestamp: -Date.parse(BEFORE_LOCK) });
        const repository = repositoryWith({ arrival: locked, settings: { lockDate: LOCK_DATE, lockDateIso: LOCK_DATE_ISO, customsBaseUrl: null } });
        const cardPayments = cardPaymentsWith();

        expect(await run(payArrival, repository, { cardPayments, choice: { method: 'checkout' } }))
          .toEqual({ ok: false, code: 'failed-precondition', reason: 'movement-locked' });
        expect(repository.stored.paymentMethod).toBeUndefined();
        expect(cardPayments.create).not.toHaveBeenCalled();
      });

      it('decides again in the transaction: paid meanwhile answers already-paid, nothing created', async () => {
        const repository = repositoryWith({
          arrival: arrival(),
          storedAtRecord: arrival({ paymentMethod: { method: 'checkout', status: 'completed' } }),
        });
        const cardPayments = cardPaymentsWith();

        expect(await run(payArrival, repository, { cardPayments, choice: { method: 'checkout' } }))
          .toEqual({ ok: false, code: 'failed-precondition', reason: 'already-paid' });
        expect(repository.stored.paymentMethod).toEqual({ method: 'checkout', status: 'completed' });
        expect(cardPayments.create).not.toHaveBeenCalled();
      });

      it('decides again in the transaction: owned by another pilot meanwhile answers not found, nothing created', async () => {
        const repository = repositoryWith({ arrival: arrival(), storedAtRecord: arrival({ createdBy: 'other@example.com' }) });
        const cardPayments = cardPaymentsWith();

        expect(await run(payArrival, repository, { cardPayments, actor: WEB_PILOT, choice: { method: 'checkout' } }))
          .toEqual({ ok: false, code: 'not-found', reason: 'not-found' });
        expect(repository.stored.paymentMethod).toBeUndefined();
        expect(cardPayments.create).not.toHaveBeenCalled();
      });

      it('decides again in the transaction: locked meanwhile answers movement-locked, nothing created', async () => {
        const repository = repositoryWith({
          arrival: arrival(),
          storedAtRecord: arrival({ dateTime: BEFORE_LOCK, negativeTimestamp: -Date.parse(BEFORE_LOCK) }),
          settings: { lockDate: LOCK_DATE, lockDateIso: LOCK_DATE_ISO, customsBaseUrl: null },
        });
        const cardPayments = cardPaymentsWith();

        expect(await run(payArrival, repository, { cardPayments, choice: { method: 'checkout' } }))
          .toEqual({ ok: false, code: 'failed-precondition', reason: 'movement-locked' });
        expect(repository.stored.paymentMethod).toBeUndefined();
        expect(cardPayments.create).not.toHaveBeenCalled();
      });

      it('decides again in the transaction: deleted meanwhile answers not found', async () => {
        const repository = repositoryWith({ arrival: arrival(), storedAtRecord: null });
        const cardPayments = cardPaymentsWith();

        expect(await run(payArrival, repository, { cardPayments, choice: { method: 'checkout' } }))
          .toEqual({ ok: false, code: 'not-found', reason: 'not-found' });
        expect(cardPayments.create).not.toHaveBeenCalled();
      });

      it('passes a failing card payment store on', async () => {
        const cardPayments = { create: jest.fn(async () => { throw new Error('push failed'); }), waitForCheckout: jest.fn() };

        await expect(run(payArrival, repositoryWith({ arrival: arrival() }), { cardPayments, choice: { method: 'checkout' } }))
          .rejects.toThrow('push failed');
      });
    });
  });
});
