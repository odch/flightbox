'use strict';

// /card-payments through the Admin SDK. Clients can neither read nor write
// the node; the app API creates the entries, reads them back for the
// caller that started them, and cancels pending ones. The payment service
// adds the checkout URL (`data`) and the outcome.

const { getDatabase } = require('firebase-admin/database');
const { isPaymentId } = require('../domain/cardPayment');
const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// Ids reach this store from URLs; anything but a pushed key never becomes a path.
function assertPaymentId(id) {
  if (!isPaymentId(id)) throw new TypeError('Invalid card payment id');
}
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function createRtdbCardPaymentStore({ db = getDatabase, sleep = defaultSleep } = {}) {
  const read = async path => (await db().ref(path).once('value')).val();
  return {
    // One push and one set: the payment service starts on the created entry
    // only, so the entry must be complete in its first write.
    async create(entry) {
      const ref = db().ref('card-payments').push();
      await ref.set(entry);
      return ref.key;
    },
    async find(paymentId) {
      assertPaymentId(paymentId);
      const value = await read(`card-payments/${paymentId}`);
      return isObject(value) ? value : null;
    },
    // Turns a pending entry into cancelled, leaves any other as it is, and
    // answers the stored entry (null if there is none). A transaction, so a
    // payment completed meanwhile is never cancelled.
    async cancelPending(paymentId) {
      assertPaymentId(paymentId);
      const { snapshot } = await db().ref(`card-payments/${paymentId}`).transaction(current => {
        if (current === null) return null;
        if (current.status === 'pending') return { ...current, status: 'cancelled' };
        return undefined;
      }, undefined, false);
      return snapshot.val();
    },
    // Polls until the payment service answers with the checkout URL or a
    // failure; {pending: true} if it does not answer in time.
    async waitForCheckout(paymentId, { timeoutMs = 10000, intervalMs = 500 } = {}) {
      assertPaymentId(paymentId);
      for (let waited = 0; waited <= timeoutMs; waited += intervalMs) {
        const payment = await read(`card-payments/${paymentId}`);
        if (payment && typeof payment.data === 'string' && payment.data !== '') return { url: payment.data };
        if (payment && payment.status === 'failure') return { failed: true };
        await sleep(intervalMs);
      }
      return { pending: true };
    },
  };
}

module.exports = { createRtdbCardPaymentStore };
