'use strict';

// Status and cancel of a card or online payment the caller started. Every
// miss answers not-found alike (no arrival, an arrival the caller may not
// pay, no entry, an entry of another arrival or another caller), so the
// API tells nothing about payments of others.

const { REASONS, CODES } = require('../domain');
const { mayPayArrival } = require('../domain/arrivalPayment');
const { mayAccessCardPayment, cardPaymentView } = require('../domain/cardPayment');
const NOT_FOUND = Object.freeze({ ok: false, code: CODES.NOT_FOUND, reason: REASONS.NOT_FOUND });

async function findAccessible({ repository, cardPayments, policy, actor, key, paymentId }) {
  const [arrival, entry] = await Promise.all([repository.findMovement('arrival', key), cardPayments.find(paymentId)]);
  return mayPayArrival({ actor, arrival, policy }) && mayAccessCardPayment({ actor, entry, key }) ? entry : null;
}

/** Ports: repository.findMovement, cardPayments.find. */
async function getCardPaymentStatus(props) {
  const entry = await findAccessible(props);
  return entry ? { ok: true, view: cardPaymentView(entry) } : { ...NOT_FOUND };
}

/**
 * Cancels the payment while it is pending and answers its final view; a
 * completed or failed payment stays as it is. Ports: as the status, plus
 * cardPayments.cancelPending.
 */
async function cancelCardPayment(props) {
  const entry = await findAccessible(props);
  if (!entry) return { ...NOT_FOUND };
  const final = await props.cardPayments.cancelPending(props.paymentId);
  return final === null ? { ...NOT_FOUND } : { ok: true, view: cardPaymentView(final) };
}

module.exports = { getCardPaymentStatus, cancelCardPayment };
