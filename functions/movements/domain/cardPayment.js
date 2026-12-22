'use strict';

// Entries of /card-payments as the app API shows them. The node is closed
// to clients: the server writes each entry once, the payment service adds
// the checkout URL and the outcome, and the caller that started a payment
// reads it back through the API only.

const { isPlainObject, ownValue } = require('./normalize');

// The key of a pushed entry.
const PAYMENT_ID = /^[-0-9A-Za-z_]{20}$/;
const CARD_PAYMENT_STATUSES = Object.freeze(['pending', 'success', 'failure', 'cancelled']);
// Longer URLs are not passed on to the browser.
const MAX_CHECKOUT_URL_LENGTH = 2048;
const isPaymentId = value => typeof value === 'string' && PAYMENT_ID.test(value);

/**
 * The checkout URL if the browser may be sent there: https, no user name or
 * password, at most MAX_CHECKOUT_URL_LENGTH characters; otherwise null.
 */
function safeCheckoutUrl(value) {
  if (typeof value !== 'string' || value.length > MAX_CHECKOUT_URL_LENGTH) return null;
  let url;
  try { url = new URL(value); } catch (e) { return null; }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return null;
  return value;
}

/**
 * What the caller learns of an entry: its status (an unknown one counts as
 * pending), card or checkout, and the checkout URL while an online payment
 * is pending. Never the amount, the e-mail or the owner.
 */
function cardPaymentView(entry) {
  const stored = ownValue(entry, 'status');
  const status = CARD_PAYMENT_STATUSES.includes(stored) ? stored : 'pending';
  const method = ownValue(entry, 'method') === 'card' ? 'card' : 'checkout';
  const view = { status, method };
  if (method === 'checkout' && status === 'pending') {
    const url = safeCheckoutUrl(ownValue(entry, 'data'));
    if (url !== null) view.checkoutUrl = url;
  }
  return view;
}

/**
 * Whether `actor` may read or cancel the entry: it belongs to the arrival
 * `key` and the actor started it (same uid) or is an app admin.
 */
function mayAccessCardPayment({ actor, entry, key }) {
  if (!isPlainObject(entry) || ownValue(entry, 'arrivalReference') !== key || typeof key !== 'string') return false;
  if (actor.isAdmin === true) return true;
  const owner = ownValue(entry, 'owner');
  return typeof owner === 'string' && owner !== '' && owner === actor.uid;
}

module.exports = { PAYMENT_ID, CARD_PAYMENT_STATUSES, MAX_CHECKOUT_URL_LENGTH, isPaymentId, safeCheckoutUrl, cardPaymentView, mayAccessCardPayment };
