import {all, call, delay, put, race, take, takeLatest} from 'redux-saga/effects';
import * as actions from './actions';
import {CardPaymentOutcome} from './actions';
import * as remote from './remote';
import {CardPaymentView, PaymentChoice} from './remote';
import {Step} from './reducer';
import {AppApiError} from '../../../util/appApi';
import {refreshMovements} from '../../movements/actions';

// Paying the landing fee of an arrival through the app API (remote.ts):
// load the options, choose one, and for a card payment follow its status
// until the terminal or the payment provider answers. The server records
// the method before it answers; the app shows "completed" only then.

// The terminal: the first status poll after 1 s, then every 2 s; network
// errors back off to at most 5 s. After 5 minutes (counted on the delays)
// without an answer the payment is cancelled: the terminal reports no
// errors, a payment it never answers stays pending.
export const FIRST_POLL_MS = 1000;
export const POLL_MS = 2000;
export const MAX_BACKOFF_MS = 5000;
export const TERMINAL_TIMEOUT_MS = 5 * 60 * 1000;
// An online payment whose checkout URL the choice did not bring yet.
export const CHECKOUT_POLL_MS = 1500;
export const CHECKOUT_WAIT_MS = 30000;

// What pollCardPayment answers when the terminal did not answer in time.
export const TIMEOUT = 'timeout';

type Settled = CardPaymentView | { status: 'failure' } | typeof TIMEOUT;

const isRefusal = (e: unknown, status: number) => e instanceof AppApiError && e.status === status;

// The refusals after which polling again cannot help (the payment is not
// the caller's, or the caller is signed out).
const isFinalRefusal = (e: unknown) =>
  e instanceof AppApiError && (e.status === 401 || e.status === 403 || e.status === 404);

export function* loadPaymentSaga({payload: {key}}: ReturnType<typeof actions.loadPayment>) {
  try {
    const payment = yield call(remote.loadPayment, key);
    yield put(actions.paymentLoaded(key, payment));
  } catch (e) {
    yield put(remote.isPaymentUnavailable(e) ? actions.paymentUnavailable(key) : actions.loadPaymentFailed(key));
  }
}

// Goes to the payment provider's checkout page, only over https.
export function redirectToCheckout(url: string) {
  if (!remote.isSafeCheckoutUrl(url)) {
    throw new Error('Unsafe checkout URL');
  }
  window.location.assign(url);
}

function* completed() {
  yield put(actions.setStep(Step.COMPLETED));
  // The trigger completes the arrival right after: show it in the list
  // without waiting for the list's next poll.
  yield put(refreshMovements());
}

function* settle(view: Settled) {
  if (view !== TIMEOUT && view.status === 'success') {
    yield call(completed);
  } else if (view !== TIMEOUT && view.status === 'cancelled') {
    yield put(actions.cardPaymentSettled('cancelled'));
  } else {
    yield put(actions.cardPaymentSettled('failure'));
  }
}

// Polls the status of a terminal payment until it is no longer pending;
// answers the last view, {status: 'failure'} for a final refusal, or
// TIMEOUT. Elapsed time counts the delays only.
export function* pollCardPayment(key: string, paymentId: string) {
  yield delay(FIRST_POLL_MS);
  let elapsed = FIRST_POLL_MS;
  let wait = POLL_MS;
  while (elapsed < TERMINAL_TIMEOUT_MS) {
    try {
      const view: CardPaymentView = yield call(remote.loadPaymentStatus, key, paymentId);
      if (view.status !== 'pending') {
        return view;
      }
      wait = POLL_MS;
    } catch (e) {
      if (isFinalRefusal(e)) {
        return {status: 'failure'};
      }
      wait = Math.min(wait * 2, MAX_BACKOFF_MS);
    }
    yield delay(wait);
    elapsed += wait;
  }
  return TIMEOUT;
}

// Cancels a terminal payment (asked by the user, or given up after the
// timeout) and settles with what the server answers: a success or failure
// that came first wins. Answers false when a cancel the user asked for got
// no answer: the payment may still go through and is followed further.
export function* cancelAndSettle(key: string, paymentId: string, {timedOut}: { timedOut: boolean }) {
  let outcome: CardPaymentOutcome;
  try {
    const view: CardPaymentView = yield call(remote.cancelPayment, key, paymentId);
    if (view.status === 'success') {
      yield call(completed);
      return true;
    }
    outcome = view.status === 'failure' ? 'failure' : (timedOut ? 'noAnswer' : 'cancelled');
  } catch (e) {
    if (!timedOut) {
      yield put(actions.cardPaymentCancelFailed());
      return false;
    }
    outcome = 'noAnswer';
  }
  yield put(actions.cardPaymentSettled(outcome));
  return true;
}

// Follows a terminal payment until it settles or a cancel is answered.
export function* watchCardPayment(key: string, paymentId: string) {
  for (;;) {
    const {result, cancel} = yield race({
      result: call(pollCardPayment, key, paymentId),
      cancel: take(actions.ARRIVAL_PAYMENT_CANCEL_CARD_PAYMENT),
    });
    if (cancel) {
      const settled: boolean = yield call(cancelAndSettle, key, paymentId, {timedOut: false});
      if (settled) {
        return;
      }
    } else if (result === TIMEOUT) {
      yield call(cancelAndSettle, key, paymentId, {timedOut: true});
      return;
    } else {
      yield call(settle, result);
      return;
    }
  }
}

// An online payment whose checkout URL is not there yet: polls for it.
export function* waitForCheckout(key: string, paymentId: string) {
  for (let waited = 0; waited < CHECKOUT_WAIT_MS; waited += CHECKOUT_POLL_MS) {
    yield delay(CHECKOUT_POLL_MS);
    try {
      const view: CardPaymentView = yield call(remote.loadPaymentStatus, key, paymentId);
      if (view.checkoutUrl !== undefined && remote.isSafeCheckoutUrl(view.checkoutUrl)) {
        yield call(redirectToCheckout, view.checkoutUrl);
        return;
      }
      if (view.status !== 'pending') {
        yield call(settle, view.status === 'success' ? view : {status: 'failure'});
        return;
      }
    } catch (e) {
      // Tried again with the next poll.
    }
  }
  yield put(actions.cardPaymentSettled('failure'));
}

// The notice for a refused choice of `method`, and whether the payment is
// reloaded (the arrival was settled meanwhile, or the options changed).
function* chooseRefused(key: string, method: string, e: unknown) {
  if (remote.isPaymentUnavailable(e)) {
    yield put(actions.paymentUnavailable(key));
    yield put(actions.choosePaymentFailed(null));
  } else if (remote.isRequestTimeout(e)) {
    // No answer: the server may have recorded the choice and started a
    // payment. Never sent again; the reloaded payment shows what is stored.
    yield put(actions.choosePaymentUnknown(key, method));
    yield put(actions.loadPayment(key));
  } else if (isRefusal(e, 409) && ['already-paid', 'no-payment-due'].includes((e as AppApiError).reason || '')) {
    yield put(actions.choosePaymentFailed(null));
    yield put(actions.loadPayment(key));
  } else if (isRefusal(e, 409) && (e as AppApiError).reason === 'movement-locked') {
    yield put(actions.choosePaymentFailed('locked'));
  } else if (isRefusal(e, 409) && (e as AppApiError).reason === 'fee-not-computable') {
    // The server cannot compute the fee to charge: methods that charge
    // nothing (cash, invoice) still work, choosing again here does not.
    // The reloaded options leave the refused methods out.
    yield put(actions.choosePaymentFailed('feeNotComputable'));
    yield put(actions.loadPayment(key));
  } else if (isRefusal(e, 409) && (e as AppApiError).reason === 'checkout-failed') {
    yield put(actions.choosePaymentFailed('failure'));
  } else if ((isRefusal(e, 400) && (e as AppApiError).reason === 'method-not-offered')
    || (isRefusal(e, 409) && (e as AppApiError).reason === 'fee-pending')) {
    // Not offered any more, or the server's fee not yet stored: the
    // reloaded payment shows the options and the amount as they are now.
    yield put(actions.choosePaymentFailed('chooseFailed'));
    yield put(actions.loadPayment(key));
  } else {
    yield put(actions.choosePaymentFailed('chooseFailed'));
  }
}

function* startCheckout(key: string, answer: PaymentChoice) {
  if (remote.isSafeCheckoutUrl(answer.checkoutUrl)) {
    yield call(redirectToCheckout, answer.checkoutUrl);
  } else if (answer.paymentId) {
    yield call(waitForCheckout, key, answer.paymentId);
  } else {
    yield put(actions.cardPaymentSettled('failure'));
  }
}

export function* choosePaymentSaga({payload: {key, option}}: ReturnType<typeof actions.choosePayment>) {
  let answer: PaymentChoice;
  try {
    answer = yield call(remote.choosePayment, key, option);
  } catch (e) {
    yield call(chooseRefused, key, option.method, e);
    return;
  }
  try {
    yield put(actions.paymentChosen(answer.method));
    // The server changed the arrival: show its payment state in the list at
    // once, without waiting for the list's next poll.
    yield put(refreshMovements());
    if (answer.method === 'card') {
      if (!answer.paymentId) {
        yield put(actions.cardPaymentSettled('failure'));
        return;
      }
      yield put(actions.setCardPaymentId(answer.paymentId));
      yield call(watchCardPayment, key, answer.paymentId);
    } else if (answer.method === 'checkout') {
      yield call(startCheckout, key, answer);
    } else {
      yield put(actions.setStep(Step.COMPLETED));
    }
  } catch (e) {
    yield put(actions.cardPaymentSettled('failure'));
  }
}

// A reset (the wizard starts again, the page goes) stops a running choice
// and its polling; a new choice replaces the previous one.
function* chooseUntilReset(action: ReturnType<typeof actions.choosePayment>) {
  yield race({
    run: call(choosePaymentSaga, action),
    reset: take(actions.ARRIVAL_PAYMENT_RESET),
  });
}

export default function* sagas() {
  yield all([
    takeLatest(actions.ARRIVAL_PAYMENT_LOAD, loadPaymentSaga),
    takeLatest(actions.ARRIVAL_PAYMENT_CHOOSE, chooseUntilReset),
  ]);
}
