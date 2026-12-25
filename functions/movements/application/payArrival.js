'use strict';

// Paying the landing fee of an arrival through the app API.
//
// Ports: repository.findMovement, loadPaymentFacts, expectedFeeTotalGross
// (the fee the server computes for an arrival, where it computes fees; it
// throws a FeeNotComputableError where it cannot compute this fee, e.g. a
// strategy the server does not have, reported through reportFeeError,
// which the route logs; any other error, e.g. a failing read, fails the
// request as before),
// loadWriteSettings and recordPaymentMethodIf (a transaction on the arrival that records the
// method only if decidePaymentRecord still allows it on the stored state);
// cardPayments.create and waitForCheckout for card and online payments.
//
// Order: the method is recorded first (pending for card and online
// payments), then the /card-payments entry is written from the recorded
// arrival. So a completed payment always finds its arrival pending.
// A terminal payment (card, kiosk only) answers at once with the payment
// id; the app follows its status and may cancel it. An online payment
// waits for the checkout URL of the payment service.

const { REASONS, CODES } = require('../domain');
const {
  cardPaymentEntry, checkoutReturn, paymentCaller, paymentOptions, landingFeePayable, feeMatches, withoutChargedMethods,
} = require('../domain/paymentOptions');
const { isFeeNotComputable } = require('../../fees');
const { mayPayArrival, payerRefusal, decidePaymentRecord } = require('../domain/arrivalPayment');
const { safeCheckoutUrl } = require('../domain/cardPayment');

// Where a function computes the fee right after the arrival is written
// (a landing fee strategy is set), a payment asked for at once waits up to
// 3 s until the stored fee is the one the server computes (the wizard
// writes its own fee first, which the function may change). A card or
// online payment is refused while they differ (decidePaymentRecord).
// Elsewhere the stored fee is final.
const FEE_WAIT = Object.freeze({ attempts: 6, intervalMs: 500 });
const reject = (code, reason) => ({ ok: false, code, reason });

const FEE_FAILED = Symbol('fee computation failed');

async function expectedFeeOf(repository, arrival, reportFeeError) {
  try {
    return await repository.expectedFeeTotalGross(arrival);
  } catch (error) {
    if (!isFeeNotComputable(error)) throw error;
    reportFeeError();
    return FEE_FAILED;
  }
}

// The facts with the fee the server computes, after the brief wait for it.
// A fee the server cannot compute (a misconfigured strategy) does not cost
// the whole payment: the stored fee is shown and cash and invoices stay
// possible, while card and online payments are neither offered nor
// recorded (feeUncomputable).
async function withComputedFee({ repository, arrival, facts, key, sleep, reportFeeError }) {
  let current = arrival;
  let expected = await expectedFeeOf(repository, current, reportFeeError);
  for (let attempt = 0; expected !== FEE_FAILED && !feeMatches(current, expected) && attempt < FEE_WAIT.attempts; attempt++) {
    await sleep(FEE_WAIT.intervalMs);
    current = (await repository.findMovement('arrival', key)) || current;
    expected = await expectedFeeOf(repository, current, reportFeeError);
  }
  if (expected === FEE_FAILED) return { arrival: current, facts: { ...facts, feeUncomputable: true } };
  // undefined: the strategy was removed meanwhile, the stored fee is final.
  return { arrival: current, facts: expected === undefined ? facts : { ...facts, expectedFeeTotalGross: expected } };
}

async function loadPayment({ repository, policy, actor, key, sleep, reportFeeError }) {
  let arrival = await repository.findMovement('arrival', key);
  if (arrival === null) return { rejection: reject(CODES.NOT_FOUND, REASONS.NOT_FOUND) };
  if (!mayPayArrival({ actor, arrival, policy })) return { rejection: payerRefusal(actor) };
  let facts = await repository.loadPaymentFacts(actor, arrival);
  if (facts.serverComputesFees === true && landingFeePayable(policy, facts.isHomeBase)) {
    ({ arrival, facts } = await withComputedFee({ repository, arrival, facts, key, sleep, reportFeeError }));
  }
  const payment = paymentOptions({
    arrival, policy, caller: paymentCaller(actor), isHomeBase: facts.isHomeBase, invoiceRecipientNames: facts.invoiceRecipientNames,
  });
  // decidePaymentRecord still refuses them for a client that chooses from
  // an older list.
  return { arrival, facts, payment: facts.feeUncomputable === true ? withoutChargedMethods(payment) : payment };
}

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const ignore = () => undefined;

async function getArrivalPayment({ repository, policy, actor, key, sleep = defaultSleep, reportFeeError = ignore }) {
  const loaded = await loadPayment({ repository, policy, actor, key, sleep, reportFeeError });
  return loaded.rejection || { ok: true, ...loaded.payment };
}

async function payArrival({
  repository, cardPayments, policy, actor, key, choice, now = Date.now, sleep = defaultSleep, reportFeeError = ignore,
}) {
  const loaded = await loadPayment({ repository, policy, actor, key, sleep, reportFeeError });
  if (loaded.rejection) return loaded.rejection;
  const { lockDate, lockDateIso } = await repository.loadWriteSettings();
  const decide = arrival => decidePaymentRecord({
    actor, policy, settings: { lockDate, lockDateIso }, arrival, facts: loaded.facts, choice,
  });
  // The domain decides alone: once on the loaded arrival, so a refusal
  // writes nothing, and again in the transaction on the stored state.
  const early = decide(loaded.arrival);
  if (!early.ok) return reject(early.code, early.reason);
  const recorded = await repository.recordPaymentMethodIf(key, decide);
  if (!recorded.ok) return reject(recorded.code, recorded.reason);
  const { method } = recorded;
  if (method !== 'card' && method !== 'checkout') {
    return { ok: true, method, ...(method === 'invoice' ? { invoiceRecipientName: recorded.invoiceRecipientName } : {}) };
  }
  const entry = cardPaymentEntry(key, recorded.arrival, {
    method, owner: actor.uid, now: now(), returnTo: method === 'checkout' ? checkoutReturn(actor) : undefined,
    kiosk: actor.isKiosk === true,
    paymentMethodTypes: recorded.paymentMethodTypes,
  });
  const paymentId = await cardPayments.create(entry);
  if (method === 'card') return { ok: true, method: 'card', paymentId };
  const checkout = await cardPayments.waitForCheckout(paymentId);
  if (checkout.failed) return reject(CODES.FAILED_PRECONDITION, REASONS.CHECKOUT_FAILED);
  return { ok: true, method: 'checkout', checkoutUrl: safeCheckoutUrl(checkout.url), paymentId };
}

module.exports = { getArrivalPayment, payArrival, FEE_WAIT };
