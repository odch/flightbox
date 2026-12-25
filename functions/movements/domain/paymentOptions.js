'use strict';

const { PAYMENT_METHODS } = require('./validateMovement');
const { hasOwn, isPlainObject, ownValue } = require('./normalize');
const { CENTRAL_LOGIN_UID_PREFIX } = require('./fullView');
// The server's port of the app's reference number (with client parity tests,
// src/util/airstatOracles/referenceNumber.spec.js).
const { getFromItemKey: referenceNumber } = require('../../reports/airstat/referenceNumber');

// How a landing fee can be paid. The server decides it for every caller;
// the app's arrival wizard and the pilot app only show what the API
// answers (per-project checks: paymentOptions.projects.spec.js):
//  - whether to pay at all: a fee is due (feeTotalGross > 0) and the aircraft
//    is not a home-base or club aircraft, unless the aerodrome wants those to
//    pay too (homebasePayment);
//  - which methods: the aerodrome's paymentMethods whose authCondition holds
//    for the caller, the card terminal only for local sign-ins (guest and
//    kiosk), invoice only to recipients the caller's e-mail is listed for,
//    in the configured order, invoice once per recipient;
//  - an online payment (checkout) may be limited to some payment methods
//    (paymentMethodTypes, by Stripe's names), and there may be several.

const AUTH_CONDITIONS = Object.freeze({
  kiosk: caller => caller.kiosk === true,
  notKiosk: caller => caller.kiosk !== true,
});

/**
 * The caller as the app's auth data sees it. local: guest and kiosk sessions
 * (and, in the app only, a device marked as a local sign-in); a caller of the
 * central login is neither.
 */
function paymentCaller(actor) {
  const kiosk = actor.isKiosk === true;
  return { kiosk, local: kiosk || actor.isGuest === true };
}

/** The configured methods the caller may choose. */
function enabledPaymentMethods(paymentMethods, caller, invoiceRecipientNames) {
  return paymentMethods
    .filter(method => !method.authCondition || (hasOwn(AUTH_CONDITIONS, method.authCondition)
      && AUTH_CONDITIONS[method.authCondition](caller)))
    .filter(({ name }) => (name === 'card' ? caller.local === true : true))
    .filter(({ name }) => (name === 'invoice' ? invoiceRecipientNames.length > 0 : true));
}

/**
 * Where the payment of an arrival stands: 'open' (no method chosen, or a
 * terminal payment not completed: it may be cancelled and chosen again),
 * 'pending' (online payment started, not completed), 'paid' (completed) or
 * 'arranged' (any other method, e.g. cash, TWINT or invoice: settled
 * outside the app).
 */
function paymentState(arrival) {
  const payment = arrival.paymentMethod;
  if (!isPlainObject(payment) || typeof payment.method !== 'string') {
    return 'open';
  }
  if (payment.status === 'completed') {
    return 'paid';
  }
  if (payment.method === 'checkout' && payment.status === 'pending') {
    return 'pending';
  }
  if (payment.method === 'card' && payment.status === 'pending') {
    return 'open';
  }
  return 'arranged';
}

/**
 * Pure. Whether the pilot pays an arrival's landing fee in Flightbox, as
 * the app's arrival wizard decides: not for a club or home-base aircraft
 * (isHomeBase) unless the aerodrome sets homebasePayment; those fees are
 * billed otherwise, though Flightbox computes them.
 */
function landingFeePayable(policy, isHomeBase) {
  return isHomeBase !== true || policy.homebasePayment === true;
}

/**
 * Pure. {due, amount, currency, options: [{method, paymentMethodTypes?,
 * invoiceRecipientName?}], state}; options are empty when nothing is due.
 */
function paymentOptions({ arrival, policy, caller, isHomeBase, invoiceRecipientNames }) {
  const amount = typeof arrival.feeTotalGross === 'number' ? arrival.feeTotalGross : null;
  const state = paymentState(arrival);
  const due = landingFeePayable(policy, isHomeBase) && amount !== null && amount > 0;
  if (!due) {
    return { due: false, amount, currency: 'CHF', options: [], state };
  }
  const enabled = enabledPaymentMethods(policy.paymentMethods, caller, invoiceRecipientNames);
  const options = PAYMENT_METHODS
    .filter(method => method !== 'invoice')
    .flatMap(method => enabled
      .filter(({ name }) => name === method)
      .map(({ paymentMethodTypes }) => (paymentMethodTypes ? { method, paymentMethodTypes } : { method })));
  if (enabled.some(({ name }) => name === 'invoice')) {
    invoiceRecipientNames.forEach(name => options.push({ method: 'invoice', invoiceRecipientName: name }));
  }
  return { due: true, amount, currency: 'CHF', options, state };
}

const typesKey = types => (types || []).slice().sort().join(' ');

/**
 * Pure. Whether the caller's `choice` is the offered `option`: the same
 * method, for an invoice to the same recipient, for an online payment
 * limited to the same payment methods.
 */
function isChosen(option, choice) {
  return option.method === choice.method
    && (option.method !== 'invoice' || option.invoiceRecipientName === choice.invoiceRecipientName)
    && typesKey(option.paymentMethodTypes) === typesKey(choice.paymentMethodTypes);
}

/**
 * Pure. `payment` (as paymentOptions answers it) without the methods that
 * charge the stored fee (a terminal or an online payment): for an arrival
 * whose fee the server cannot check, where a choice of them is refused.
 */
function withoutChargedMethods(payment) {
  return { ...payment, options: payment.options.filter(option => option.method !== 'card' && option.method !== 'checkout') };
}

// Where the payment service sends the pilot after the checkout page:
// 'app' for a pilot of the pilot app (a token of the central login, uid
// login:<account>), whom the service sends to the pilot app's page
// (its APP_RETURN_URL); for anyone else nothing, and the service sends
// them to this instance's web app, as for a payment started there.
function checkoutReturn(actor) {
  return typeof actor.uid === 'string' && actor.uid.startsWith(CENTRAL_LOGIN_UID_PREFIX) ? 'app' : undefined;
}

/** A fee in francs in cents, or null for anything but a finite number. */
function centsOf(fee) {
  return typeof fee === 'number' && Number.isFinite(fee) ? Math.round(fee * 100) : null;
}

function amountInCents(arrival) {
  return centsOf(ownValue(arrival, 'feeTotalGross'));
}

/**
 * Pure. Whether the stored fee of `arrival` is the one the server computes
 * (`expectedFee`: francs, or null for none), to the cent.
 */
function feeMatches(arrival, expectedFee) {
  return amountInCents(arrival) === centsOf(expectedFee);
}

/**
 * Pure. The /card-payments entry of a terminal (`card`) or online
 * (`checkout`) payment. The server builds it from the stored arrival and
 * pushes it once, complete, through the card payment store
 * (rtdbCardPaymentStore.create): the payment service listening there acts
 * only on a new entry and answers in it with the checkout URL (`data`) and
 * the status. The amount is the arrival's fee in cents, which
 * updateArrivalPaymentStatus.js checks before it marks the arrival paid.
 * `returnTo` and `kiosk` (started at the kiosk: the payment service clears
 * its terminal and closes the page early) are kept for online payments only,
 * and so are `paymentMethodTypes`, stored as a set (type -> true): the
 * payment methods the checkout page offers, all active ones without it.
 */
function cardPaymentEntry(key, arrival, { method, owner, now, returnTo, kiosk, paymentMethodTypes }) {
  if (method !== 'card' && method !== 'checkout') {
    throw new TypeError('Not a card payment method');
  }
  const payment = {
    amount: amountInCents(arrival),
    currency: 'CHF',
    method,
    email: arrival.email,
    immatriculation: arrival.immatriculation,
    landings: arrival.landingCount,
    landingFeeSingle: arrival.landingFeeSingle,
    landingFeeTotal: arrival.landingFeeTotal,
    refNr: referenceNumber(key),
    arrivalReference: key,
    status: 'pending',
    timestamp: now,
  };
  if (owner) {
    payment.owner = owner;
  }
  if (returnTo && method === 'checkout') {
    payment.returnTo = returnTo;
  }
  if (kiosk && method === 'checkout') {
    payment.kiosk = true;
  }
  if (paymentMethodTypes && method === 'checkout') {
    payment.paymentMethodTypes = Object.fromEntries(paymentMethodTypes.map(type => [type, true]));
  }
  if (arrival.landingFeeCode) {
    payment.landingFeeCode = arrival.landingFeeCode;
  }
  if (arrival.goAroundCount && arrival.goAroundFeeTotal) {
    payment.goArounds = arrival.goAroundCount;
    payment.goAroundFeeSingle = arrival.goAroundFeeSingle;
    payment.goAroundFeeCode = arrival.goAroundFeeCode;
    payment.goAroundFeeTotal = arrival.goAroundFeeTotal;
  }
  return Object.fromEntries(Object.entries(payment).filter(([, value]) => value !== undefined && value !== null));
}

module.exports = {
  paymentOptions, paymentState, paymentCaller, enabledPaymentMethods, checkoutReturn, referenceNumber,
  landingFeePayable, cardPaymentEntry, amountInCents, centsOf, feeMatches, withoutChargedMethods, isChosen,
};
