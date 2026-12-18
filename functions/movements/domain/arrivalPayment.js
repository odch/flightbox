'use strict';

// Who may pay the landing fee of an arrival, and what the server records
// when a payment method is chosen. Pure: the use cases load the arrival and
// the facts, the repository runs decidePaymentRecord inside the transaction
// on the arrival, so the decision always sees the stored state.

const { REASONS, CODES } = require('./reasons');
const { isPlainObject } = require('./normalize');
const { mayActAsWriter, checkWriteAccess } = require('./checkWriteAccess');
const { isOwnMovement } = require('./readView');
const { CENTRAL_LOGIN_UID_PREFIX } = require('./fullView');
const { paymentOptions, paymentCaller, amountInCents, feeMatches } = require('./paymentOptions');
const { hasOwn } = require('./normalize');

/** Whether the actor signed in through the central login (its uid has the login prefix). */
const isCentralLoginActor = actor => typeof actor.uid === 'string' && actor.uid.startsWith(CENTRAL_LOGIN_UID_PREFIX);

/**
 * Pure. Whether `actor` may see and pay the fee of the stored `arrival`.
 * A central-login pilot pays its own arrivals (or any as an app admin);
 * where access is personal its address must be verified. Every other
 * caller pays what it may write, so the guest and the kiosk pay owner-less
 * arrivals as before.
 */
function mayPayArrival({ actor, arrival, policy }) {
  if (!isPlainObject(arrival)) return false;
  if (isCentralLoginActor(actor)) {
    return actor.isAdmin === true || ((!policy.personalAccess || actor.emailVerified === true) && isOwnMovement(arrival, actor.email));
  }
  return mayActAsWriter({ actor, movement: arrival, policy });
}

/**
 * The answer to a caller that may not pay. The central login learns that
 * the arrival is not its own, as in the movement API; a session of the app
 * learns nothing about arrivals it may not touch.
 */
function payerRefusal(actor) {
  return isCentralLoginActor(actor)
    ? { ok: false, code: CODES.PERMISSION_DENIED, reason: REASONS.NOT_OWNER }
    : { ok: false, code: CODES.NOT_FOUND, reason: REASONS.NOT_FOUND };
}

const reject = (code, reason) => ({ ok: false, code, reason });

/**
 * Pure. Decides the payment method to record on the stored `arrival` for
 * the caller's `choice`, or the refusal. Runs inside the transaction, so it
 * repeats the checks the use case made on the loaded arrival: payer, state
 * (open or a pending online payment), fee due, method offered, a positive
 * amount for card and online payments, and the write lock of the day.
 * Card and online payments are recorded as pending; the payment service
 * completes them. Where the server computes the fees, `facts` carries its
 * fee (expectedFeeTotalGross, francs or null): clients can still write the
 * stored fee, so a card or online payment is refused (fee-pending) unless
 * the stored fee, which the payment entry charges, is exactly that one.
 * Where the server could not compute its fee (`facts.feeUncomputable`, a
 * misconfigured strategy) a card or online payment is refused
 * (fee-not-computable); cash and invoices charge nothing and stay possible.
 */
function decidePaymentRecord({ actor, policy, settings, arrival, facts, choice }) {
  if (!isPlainObject(arrival)) return reject(CODES.NOT_FOUND, REASONS.NOT_FOUND);
  if (!mayPayArrival({ actor, arrival, policy })) return payerRefusal(actor);
  const payment = paymentOptions({
    arrival, policy, caller: paymentCaller(actor), isHomeBase: facts.isHomeBase, invoiceRecipientNames: facts.invoiceRecipientNames,
  });
  if (payment.state !== 'open' && payment.state !== 'pending') return reject(CODES.FAILED_PRECONDITION, REASONS.ALREADY_PAID);
  if (!payment.due) return reject(CODES.FAILED_PRECONDITION, REASONS.NO_PAYMENT_DUE);
  const offered = payment.options.find(option => option.method === choice.method
    && (option.method !== 'invoice' || option.invoiceRecipientName === choice.invoiceRecipientName));
  if (!offered) return reject(CODES.INVALID_ARGUMENT, REASONS.METHOD_NOT_OFFERED);
  const paymentMethod = { method: offered.method };
  if (offered.method === 'invoice') {
    const name = offered.invoiceRecipientName;
    if (typeof name !== 'string' || name === '' || name.length > 200) return reject(CODES.INVALID_ARGUMENT, REASONS.METHOD_NOT_OFFERED);
    paymentMethod.invoiceRecipientName = name;
  } else if (offered.method === 'checkout' || offered.method === 'card') {
    paymentMethod.status = 'pending';
    const cents = amountInCents(arrival);
    if (cents === null || cents < 1) return reject(CODES.FAILED_PRECONDITION, REASONS.NO_PAYMENT_DUE);
    if (facts.feeUncomputable === true) return reject(CODES.FAILED_PRECONDITION, REASONS.FEE_NOT_COMPUTABLE);
    if (hasOwn(facts, 'expectedFeeTotalGross') && !feeMatches(arrival, facts.expectedFeeTotalGross)) {
      return reject(CODES.FAILED_PRECONDITION, REASONS.FEE_PENDING);
    }
  }
  const access = checkWriteAccess({ actor, existing: arrival, next: { ...arrival, paymentMethod }, policy, settings });
  if (!access.ok) return reject(access.code, access.reason);
  return {
    ok: true, paymentMethod, method: offered.method,
    ...(offered.method === 'invoice' ? { invoiceRecipientName: offered.invoiceRecipientName } : {}),
    payment,
  };
}

module.exports = { mayPayArrival, payerRefusal, decidePaymentRecord, isCentralLoginActor };
