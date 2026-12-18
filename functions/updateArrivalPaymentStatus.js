const { onValueWritten } = require('firebase-functions/v2/database');
const { logger } = require('firebase-functions/v2');
const { defineString } = require('firebase-functions/params');
const { getDatabase } = require('firebase-admin/database');
const { expectedFeeTotalGross } = require('./fees/serverFees');

// Marks an arrival paid when its /card-payments entry turns to success:
// in one transaction on the arrival's payment method, only while it is a
// pending card or online payment, recording the method that was paid.
// Writes with the Admin SDK, so the closed /card-payments node and the
// server-owned paymentMethod do not stand in its way.

const RTDB_INSTANCE = defineString('RTDB_INSTANCE');
const RTDB_REGION = defineString('RTDB_REGION', { default: 'europe-west1' });

// The characters of push keys, as functions/movements checks movement keys.
const ARRIVAL_KEY = /^[-0-9A-Za-z_]{1,128}$/;
// The methods a /card-payments entry pays: the terminal and online payment.
const CARD_METHODS = ['card', 'checkout'];

const handleUpdate = async (change) => {
  if (!change.before.exists() || !change.after.exists()) {
    return null;
  }

  const cardPaymentKey = change.after.ref.key;
  const beforeValue = change.before.val();
  const afterValue = change.after.val();

  const wasSetToSuccess = beforeValue.status !== afterValue.status && afterValue.status === 'success';

  if (!wasSetToSuccess) {
    return
  }

  if (!afterValue.arrivalReference) {
    logger.info(
      `Unable to set arrival payment status for card-payment ${cardPaymentKey}, because arrivalReference is missing`
    );
    return
  }

  // The keys of /arrivals are push keys; anything else names no arrival
  // (and must never become a path).
  if (typeof afterValue.arrivalReference !== 'string' || !ARRIVAL_KEY.test(afterValue.arrivalReference)) {
    logger.warn(`Refusing to complete an arrival for card-payment ${cardPaymentKey}: invalid arrivalReference`);
    return
  }
  const arrivalKey = afterValue.arrivalReference;

  try {
    const arrivalSnapshot = await getDatabase()
      .ref('arrivals')
      .child(arrivalKey)
      .once('value');

    const arrivalValues = arrivalSnapshot.val()

    if (!arrivalValues) {
      logger.info(
        `Unable to set arrival payment status for card-payment ${cardPaymentKey}, because arrival ${arrivalKey} does not exist`
      );
      return
    }

    // Reconcile the paid amount against the fee before marking the arrival
    // paid, so a payment for an arbitrary (e.g. one cent) amount cannot
    // settle an arrival that owes more. The card-payment amount is in cents,
    // the fee in francs. Where the server computes the fees (a landing fee
    // strategy is set) the fee is the one it computes now: the stored
    // feeTotalGross can still be written by clients, and the fee function
    // puts it back only after each write. Elsewhere the stored fee is the
    // only one (client-written: not fixed here). Neither is part of the
    // transaction below: a fee changed after the entry was created already
    // makes the amounts differ.
    const paidAmount = afterValue.amount;
    const serverFee = await expectedFeeTotalGross(arrivalValues, getDatabase());
    const expectedFee = serverFee === undefined ? arrivalValues.feeTotalGross : serverFee;
    const expectedAmount = typeof expectedFee === 'number' && Number.isFinite(expectedFee)
      ? Math.round(expectedFee * 100)
      : null;

    if (expectedAmount === null || paidAmount !== expectedAmount) {
      logger.warn(
        `Refusing to complete arrival ${arrivalKey}: paid amount ${paidAmount} does not match expected fee ${expectedAmount} (card payment ${cardPaymentKey})`
      );
      return
    }

    // In a transaction on the payment method: the payment API records a
    // method chosen again (e.g. an invoice after a cancelled terminal
    // payment) in a transaction on the whole arrival, so whichever commits
    // second runs again on the other's result, and a method chosen meanwhile
    // is never overwritten. Only a card payment or online payment still
    // pending is completed, as the method that was actually paid.
    // applyLocally false: no attempt reaches this instance's cache before
    // the server accepted it.
    const paidMethod = CARD_METHODS.includes(afterValue.method) ? afterValue.method : null;
    let outcome = 'not-pending';
    const { committed } = await getDatabase()
      .ref(`arrivals/${arrivalKey}/paymentMethod`)
      .transaction(current => {
        // Nothing cached yet: null commits a no-op and the SDK runs the
        // update again with the stored value, if there is one.
        if (current === null) {
          outcome = 'no-payment-method';
          return null;
        }
        if (current.status !== 'pending' || !CARD_METHODS.includes(current.method)) {
          outcome = 'not-pending';
          return undefined;
        }
        outcome = 'completed';
        return { ...current, method: paidMethod || current.method, status: 'completed' };
      }, undefined, false);

    if (committed && outcome === 'completed') {
      logger.info(
        `Set payment status of arrival ${arrivalKey} to completed (card payment ${cardPaymentKey}, method ${paidMethod || 'stored'})`
      );
    } else {
      logger.info(
        `Arrival ${arrivalKey} not completed by card payment ${cardPaymentKey}: ${outcome}`
      );
    }
  } catch (error) {
    logger.error(
      `Failed to update payment status of arrival ${arrivalKey}`,
      error
    );
    throw error;
  }
};

const instanceOpt = `{{ params.${RTDB_INSTANCE.name} }}`;
const regionOpt = `{{ params.${RTDB_REGION.name} }}`;

exports.updateArrivalPaymentStatusOnCardPaymentUpdate = onValueWritten(
  { region: regionOpt, instance: instanceOpt, ref: '/card-payments/{paymentId}' },
  event => handleUpdate(event.data)
);
