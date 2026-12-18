/**
 * @jest-environment-options {"url": "https://flightbox.example.com/"}
 */
import {runSaga, stdChannel} from 'redux-saga';
import rootSaga, {
  redirectToCheckout, FIRST_POLL_MS, POLL_MS, MAX_BACKOFF_MS, TERMINAL_TIMEOUT_MS, CHECKOUT_POLL_MS,
  CHECKOUT_WAIT_MS
} from './sagas';
import * as actions from './actions';
import * as remote from './remote';
import reducer, {Step} from './reducer';
import {AppApiError} from '../../../util/appApi';
import {REFRESH_MOVEMENTS} from '../../movements/actions';

jest.mock('../../../util/firebase');
// The requests of the payment are mocked; the checks of the answers
// (unavailable, timeout, safe URL) are the real ones.
jest.mock('./remote', () => ({
  ...jest.requireActual('./remote'),
  // The real check, replaceable in a test
  isSafeCheckoutUrl: jest.fn(jest.requireActual('./remote').isSafeCheckoutUrl),
  loadPayment: jest.fn(),
  choosePayment: jest.fn(),
  loadPaymentStatus: jest.fn(),
  cancelPayment: jest.fn(),
}));

/**
 * The payment sagas under the real root saga, with the real reducer and
 * fake timers: the polling is timed by its delays, so the tests advance
 * the clock and look at what was requested and dispatched.
 */

const KEY = '-Nk';
const ID = '-Nabc123_XYZ-def4568';
const SAME_ORIGIN_CHECKOUT = 'https://flightbox.example.com/#checkout-';

const PAYMENT = {due: true, amount: 30, currency: 'CHF', options: [{method: 'cash'}], state: 'open'};

const loadPayment = remote.loadPayment as jest.Mock;
const choosePayment = remote.choosePayment as jest.Mock;
const loadPaymentStatus = remote.loadPaymentStatus as jest.Mock;
const cancelPayment = remote.cancelPayment as jest.Mock;

const refusal = (status: number, reason: string | null) => new AppApiError(`Failed: ${status}`, status, reason);

const abortError = () => {
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
};

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {promise, resolve, reject};
}

let checkoutCount = 0;
// A checkout URL on the page's own origin: jsdom follows it (a hash
// change), so the test sees the exact URL the saga went to.
const sameOriginCheckout = () => `${SAME_ORIGIN_CHECKOUT}${++checkoutCount}`;

function start() {
  const channel = stdChannel();
  const dispatched: any[] = [];
  let state: any = {ui: {arrivalPayment: reducer(undefined, {} as any)}};
  const dispatch = (action: any) => {
    dispatched.push(action);
    state = {...state, ui: {arrivalPayment: reducer(state.ui.arrivalPayment, action)}};
    channel.put(action);
  };
  const task = runSaga({channel, dispatch, getState: () => state}, rootSaga);
  const after = (action: any) => dispatched.slice(dispatched.indexOf(action) + 1);
  return {
    dispatch,
    task,
    dispatched,
    after,
    types: () => dispatched.map(a => a.type),
    paymentState: () => state.ui.arrivalPayment,
  };
}

const advance = (ms: number) => jest.advanceTimersByTimeAsync(ms);
const flush = () => jest.advanceTimersByTimeAsync(0);

describe('modules', () => {
  describe('ui', () => {
    describe('arrivalPayment', () => {
      describe('sagas', () => {
        let running: ReturnType<typeof start> | null = null;

        const run = () => {
          running = start();
          return running;
        };

        // Chooses the option and lets the answer of the POST arrive
        const choose = async (option: any) => {
          const saga = running!;
          const action = actions.choosePayment(KEY, option);
          saga.dispatch(action);
          await flush();
          return action;
        };

        beforeEach(() => {
          jest.useFakeTimers();
          jest.clearAllMocks();
          loadPayment.mockResolvedValue(PAYMENT);
        });

        afterEach(() => {
          if (running) {
            running.task.cancel();
            running = null;
          }
          jest.useRealTimers();
          jest.restoreAllMocks();
        });

        it('names its timings', () => {
          expect(FIRST_POLL_MS).toBe(1000);
          expect(POLL_MS).toBe(2000);
          expect(MAX_BACKOFF_MS).toBe(5000);
          expect(TERMINAL_TIMEOUT_MS).toBe(300000);
          expect(CHECKOUT_POLL_MS).toBe(1500);
          expect(CHECKOUT_WAIT_MS).toBe(30000);
        });

        describe('loading the payment', () => {
          it('stores the answer of the API', async () => {
            const saga = run();
            const load = actions.loadPayment(KEY);
            saga.dispatch(load);
            await flush();

            expect(loadPayment).toHaveBeenCalledTimes(1);
            expect(loadPayment).toHaveBeenCalledWith(KEY);
            expect(saga.after(load)).toEqual([actions.paymentLoaded(KEY, PAYMENT as any)]);
          });

          it.each([
            ['404 not-found', refusal(404, 'not-found')],
            ['403', refusal(403, 'forbidden')],
          ])('marks the payment as unavailable on %s', async (label, error) => {
            loadPayment.mockRejectedValue(error);
            const saga = run();
            const load = actions.loadPayment(KEY);
            saga.dispatch(load);
            await flush();

            expect(saga.after(load)).toEqual([actions.paymentUnavailable(KEY)]);
          });

          it.each([
            ['500', refusal(500, 'internal')],
            ['a network error', new TypeError('Failed to fetch')],
            ['404 without reason', refusal(404, null)],
            ['a timeout', abortError()],
          ])('marks the load as failed on %s', async (label, error) => {
            loadPayment.mockRejectedValue(error);
            const saga = run();
            const load = actions.loadPayment(KEY);
            saga.dispatch(load);
            await flush();

            expect(saga.after(load)).toEqual([actions.loadPaymentFailed(KEY)]);
          });
        });

        describe('choosing a method that needs no payment process', () => {
          it.each([
            [{method: 'cash'}],
            [{method: 'invoice', invoiceRecipientName: 'Club'}],
            [{method: 'twint_external'}],
            [{method: 'card_external'}],
          ])('completes %p only after the API accepted it', async (option: any) => {
            const post = deferred<any>();
            choosePayment.mockReturnValue(post.promise);
            const saga = run();
            const action = await choose(option);

            expect(choosePayment).toHaveBeenCalledTimes(1);
            expect(choosePayment).toHaveBeenCalledWith(KEY, option);
            expect(saga.after(action)).toEqual([]);
            expect(saga.paymentState().step).toBe(Step.OPTIONS);
            expect(saga.paymentState().submitting).toBe(true);

            post.resolve({method: option.method, ...(option.invoiceRecipientName
              ? {invoiceRecipientName: option.invoiceRecipientName} : {})});
            await flush();

            expect(saga.after(action)).toEqual([
              actions.paymentChosen(option.method),
              {type: REFRESH_MOVEMENTS},
              actions.setStep(Step.COMPLETED),
            ]);
            expect(saga.paymentState()).toMatchObject({step: Step.COMPLETED, method: option.method, submitting: false});
          });
        });

        describe('a refused choice', () => {
          it.each([
            ['404 not-found', refusal(404, 'not-found')],
            ['403', refusal(403, 'forbidden')],
          ])('marks the payment as unavailable on %s', async (label, error) => {
            choosePayment.mockRejectedValue(error);
            const saga = run();
            const action = await choose({method: 'cash'});

            expect(saga.after(action)).toEqual([
              actions.paymentUnavailable(KEY),
              actions.choosePaymentFailed(null),
            ]);
          });

          it.each([
            ['already-paid'],
            ['no-payment-due'],
          ])('reloads the payment when it is settled (409 %s)', async reason => {
            choosePayment.mockRejectedValue(refusal(409, reason));
            const saga = run();
            const action = await choose({method: 'cash'});

            expect(saga.after(action)).toEqual([
              actions.choosePaymentFailed(null),
              actions.loadPayment(KEY),
              actions.paymentLoaded(KEY, PAYMENT as any),
            ]);
            expect(loadPayment).toHaveBeenCalledWith(KEY);
          });

          it('asks to choose again and reloads the amount while the fee is being computed (409 fee-pending)', async () => {
            choosePayment.mockRejectedValue(refusal(409, 'fee-pending'));
            const saga = run();
            const action = await choose({method: 'checkout'});

            expect(saga.after(action)).toEqual([
              actions.choosePaymentFailed('chooseFailed'),
              actions.loadPayment(KEY),
              actions.paymentLoaded(KEY, PAYMENT as any),
            ]);
            expect(saga.paymentState()).toMatchObject({step: Step.OPTIONS, method: null, notice: 'chooseFailed'});
          });

          it('asks for another method where the server cannot compute the fee (409 fee-not-computable)', async () => {
            choosePayment.mockRejectedValue(refusal(409, 'fee-not-computable'));
            const saga = run();
            const action = await choose({method: 'checkout'});

            // The reloaded options no longer list the refused method.
            expect(saga.after(action)).toEqual([
              actions.choosePaymentFailed('feeNotComputable'),
              actions.loadPayment(KEY),
              actions.paymentLoaded(KEY, PAYMENT as any),
            ]);
            expect(saga.paymentState()).toMatchObject({step: Step.OPTIONS, method: null, notice: 'feeNotComputable'});
          });

          it('says that a locked arrival can no longer be paid', async () => {
            choosePayment.mockRejectedValue(refusal(409, 'movement-locked'));
            const saga = run();
            const action = await choose({method: 'cash'});

            expect(saga.after(action)).toEqual([actions.choosePaymentFailed('locked')]);
            expect(loadPayment).not.toHaveBeenCalled();
          });

          it('shows a failure when the checkout could not be started', async () => {
            choosePayment.mockRejectedValue(refusal(409, 'checkout-failed'));
            const saga = run();
            const action = await choose({method: 'checkout'});

            expect(saga.after(action)).toEqual([actions.choosePaymentFailed('failure')]);
            expect(saga.paymentState()).toMatchObject({step: Step.OPTIONS, method: null, notice: 'failure'});
          });

          it('reloads the options when the method is no longer offered', async () => {
            choosePayment.mockRejectedValue(refusal(400, 'method-not-offered'));
            const saga = run();
            const action = await choose({method: 'invoice', invoiceRecipientName: 'Gone'});

            expect(saga.after(action)).toEqual([
              actions.choosePaymentFailed('chooseFailed'),
              actions.loadPayment(KEY),
              actions.paymentLoaded(KEY, PAYMENT as any),
            ]);
          });

          it.each([
            ['500', refusal(500, 'internal')],
            ['400 validation-failed', refusal(400, 'validation-failed')],
            ['409 with another reason', refusal(409, 'conflict')],
            ['a network error', new TypeError('Failed to fetch')],
          ])('says that the choice could not be saved on %s', async (label, error) => {
            choosePayment.mockRejectedValue(error);
            const saga = run();
            const action = await choose({method: 'cash'});

            expect(saga.after(action)).toEqual([actions.choosePaymentFailed('chooseFailed')]);
            expect(loadPayment).not.toHaveBeenCalled();
          });

          it('never refreshes the movements after a refusal', async () => {
            for (const error of [refusal(404, 'not-found'), refusal(409, 'already-paid'), refusal(500, null)]) {
              choosePayment.mockRejectedValueOnce(error);
            }
            const saga = run();
            await choose({method: 'cash'});
            await choose({method: 'cash'});
            await choose({method: 'cash'});

            expect(saga.types()).not.toContain(REFRESH_MOVEMENTS);
          });
        });

        describe('a choice without an answer', () => {
          it('reloads the payment, says that the outcome is unknown and never posts again', async () => {
            choosePayment.mockRejectedValue(abortError());
            const saga = run();
            const action = await choose({method: 'card'});

            expect(saga.after(action)).toEqual([
              actions.choosePaymentUnknown(KEY, 'card'),
              actions.loadPayment(KEY),
              actions.paymentLoaded(KEY, PAYMENT as any),
            ]);
            expect(saga.paymentState()).toMatchObject({step: Step.OPTIONS, method: null, notice: 'unknown'});

            await advance(TERMINAL_TIMEOUT_MS * 2);
            expect(choosePayment).toHaveBeenCalledTimes(1);
            expect(loadPaymentStatus).not.toHaveBeenCalled();
            expect(cancelPayment).not.toHaveBeenCalled();
            expect(saga.types()).not.toContain(REFRESH_MOVEMENTS);
          });

          it.each([['checkout'], ['cash'], ['invoice']])(
            'does not send a pilot who chose %s to the card reader', async method => {
              choosePayment.mockRejectedValue(abortError());
              const saga = run();
              const action = await choose({method});

              expect(saga.after(action)).toEqual([
                actions.choosePaymentUnknown(KEY, method),
                actions.loadPayment(KEY),
                actions.paymentLoaded(KEY, PAYMENT as any),
              ]);
              expect(saga.paymentState()).toMatchObject({step: Step.OPTIONS, method: null, notice: 'unknownChoice'});

              await advance(CHECKOUT_WAIT_MS * 2);
              expect(choosePayment).toHaveBeenCalledTimes(1);
              expect(loadPaymentStatus).not.toHaveBeenCalled();
            });
        });

        describe('a terminal payment', () => {
          const startCard = async () => {
            choosePayment.mockResolvedValue({method: 'card', paymentId: ID});
            const saga = run();
            const action = await choose({method: 'card'});
            return {saga, action};
          };

          it('remembers the payment id and polls its status after 1 s, then every 2 s', async () => {
            loadPaymentStatus.mockResolvedValue({status: 'pending', method: 'card'});
            const {saga, action} = await startCard();

            expect(choosePayment).toHaveBeenCalledWith(KEY, {method: 'card'});
            expect(saga.after(action)).toEqual([
              actions.paymentChosen('card'),
              {type: REFRESH_MOVEMENTS},
              actions.setCardPaymentId(ID),
            ]);
            expect(saga.paymentState()).toMatchObject({step: Step.CONFIRMED, method: 'card', cardPaymentId: ID});

            await advance(FIRST_POLL_MS - 1);
            expect(loadPaymentStatus).not.toHaveBeenCalled();
            await advance(1);
            expect(loadPaymentStatus).toHaveBeenCalledTimes(1);
            expect(loadPaymentStatus).toHaveBeenCalledWith(KEY, ID);

            await advance(POLL_MS - 1);
            expect(loadPaymentStatus).toHaveBeenCalledTimes(1);
            await advance(1);
            expect(loadPaymentStatus).toHaveBeenCalledTimes(2);
            await advance(POLL_MS);
            expect(loadPaymentStatus).toHaveBeenCalledTimes(3);
          });

          it('completes when the terminal reports success', async () => {
            loadPaymentStatus
              .mockResolvedValueOnce({status: 'pending', method: 'card'})
              .mockResolvedValueOnce({status: 'success', method: 'card'});
            const {saga, action} = await startCard();
            await advance(FIRST_POLL_MS + POLL_MS);

            const settled = saga.after(action).slice(3);
            expect(settled).toContainEqual(actions.setStep(Step.COMPLETED));
            expect(settled).toContainEqual({type: REFRESH_MOVEMENTS});
            expect(settled).toHaveLength(2);
            expect(saga.paymentState()).toMatchObject({step: Step.COMPLETED, method: 'card'});

            await advance(60000);
            expect(loadPaymentStatus).toHaveBeenCalledTimes(2);
            expect(cancelPayment).not.toHaveBeenCalled();
          });

          it.each([
            ['failure', 'failure'],
            ['cancelled', 'cancelled'],
          ])('settles a %s of the terminal', async (status, settledAs) => {
            loadPaymentStatus.mockResolvedValue({status, method: 'card'});
            const {saga, action} = await startCard();
            await advance(FIRST_POLL_MS);

            expect(saga.after(action).slice(3)).toEqual([actions.cardPaymentSettled(settledAs as any)]);
            expect(saga.types()).not.toContain(actions.ARRIVAL_PAYMENT_SET_STEP);
            await advance(60000);
            expect(loadPaymentStatus).toHaveBeenCalledTimes(1);
          });

          it('fails without a payment id and polls nothing', async () => {
            choosePayment.mockResolvedValue({method: 'card'});
            const saga = run();
            const action = await choose({method: 'card'});

            expect(saga.after(action)).toEqual([
              actions.paymentChosen('card'),
              {type: REFRESH_MOVEMENTS},
              actions.cardPaymentSettled('failure'),
            ]);
            await advance(60000);
            expect(loadPaymentStatus).not.toHaveBeenCalled();
          });

          it('backs off after network errors (4, 5, 5 s) and returns to 2 s after an answer', async () => {
            loadPaymentStatus
              .mockRejectedValueOnce(new TypeError('Failed to fetch'))
              .mockRejectedValueOnce(new TypeError('Failed to fetch'))
              .mockRejectedValueOnce(refusal(500, null))
              .mockResolvedValue({status: 'pending', method: 'card'});
            await startCard();

            await advance(FIRST_POLL_MS);
            expect(loadPaymentStatus).toHaveBeenCalledTimes(1);      // t = 1 s, error
            await advance(3999);
            expect(loadPaymentStatus).toHaveBeenCalledTimes(1);
            await advance(1);
            expect(loadPaymentStatus).toHaveBeenCalledTimes(2);      // t = 5 s, error
            await advance(4999);
            expect(loadPaymentStatus).toHaveBeenCalledTimes(2);
            await advance(1);
            expect(loadPaymentStatus).toHaveBeenCalledTimes(3);      // t = 10 s, error
            await advance(4999);
            expect(loadPaymentStatus).toHaveBeenCalledTimes(3);
            await advance(1);
            expect(loadPaymentStatus).toHaveBeenCalledTimes(4);      // t = 15 s, pending
            await advance(1999);
            expect(loadPaymentStatus).toHaveBeenCalledTimes(4);
            await advance(1);
            expect(loadPaymentStatus).toHaveBeenCalledTimes(5);      // t = 17 s
          });

          it.each([
            ['404', refusal(404, 'not-found')],
            ['403', refusal(403, 'forbidden')],
            ['401', refusal(401, 'unauthenticated')],
          ])('fails when the status answers %s', async (label, error) => {
            loadPaymentStatus.mockRejectedValue(error);
            const {saga, action} = await startCard();
            await advance(FIRST_POLL_MS);

            expect(saga.after(action).slice(3)).toEqual([actions.cardPaymentSettled('failure')]);
            await advance(60000);
            expect(loadPaymentStatus).toHaveBeenCalledTimes(1);
            expect(cancelPayment).not.toHaveBeenCalled();
          });

          describe('without an answer of the terminal for 5 minutes', () => {
            const pendingUntilTimeout = async () => {
              loadPaymentStatus.mockResolvedValue({status: 'pending', method: 'card'});
              const started = await startCard();
              await advance(TERMINAL_TIMEOUT_MS - 1);
              expect(cancelPayment).not.toHaveBeenCalled();
              await advance(POLL_MS + 1);
              return started;
            };

            it('cancels the payment and says that the terminal did not answer', async () => {
              cancelPayment.mockResolvedValue({status: 'cancelled', method: 'card'});
              const {saga, action} = await pendingUntilTimeout();

              expect(cancelPayment).toHaveBeenCalledTimes(1);
              expect(cancelPayment).toHaveBeenCalledWith(KEY, ID);
              expect(saga.after(action).slice(3)).toEqual([actions.cardPaymentSettled('noAnswer')]);

              const polls = loadPaymentStatus.mock.calls.length;
              await advance(60000);
              expect(loadPaymentStatus).toHaveBeenCalledTimes(polls);
            });

            it('completes when the payment succeeded meanwhile', async () => {
              cancelPayment.mockResolvedValue({status: 'success', method: 'card'});
              const {saga, action} = await pendingUntilTimeout();

              const settled = saga.after(action).slice(3);
              expect(settled).toContainEqual(actions.setStep(Step.COMPLETED));
              expect(settled).toContainEqual({type: REFRESH_MOVEMENTS});
              expect(settled).toHaveLength(2);
            });

            it('fails when the payment failed meanwhile', async () => {
              cancelPayment.mockResolvedValue({status: 'failure', method: 'card'});
              const {saga, action} = await pendingUntilTimeout();

              expect(saga.after(action).slice(3)).toEqual([actions.cardPaymentSettled('failure')]);
            });

            it('says that the terminal did not answer when the cancellation fails', async () => {
              cancelPayment.mockRejectedValue(new TypeError('Failed to fetch'));
              const {saga, action} = await pendingUntilTimeout();

              expect(saga.after(action).slice(3)).toEqual([actions.cardPaymentSettled('noAnswer')]);
            });
          });

          describe('cancelled by the user', () => {
            const cancelWhilePolling = async () => {
              loadPaymentStatus.mockResolvedValue({status: 'pending', method: 'card'});
              const started = await startCard();
              await advance(FIRST_POLL_MS + 500);
              expect(loadPaymentStatus).toHaveBeenCalledTimes(1);
              started.saga.dispatch(actions.cancelCardPayment());
              await flush();
              return started;
            };

            it('cancels the payment once and stops polling', async () => {
              cancelPayment.mockResolvedValue({status: 'cancelled', method: 'card'});
              const {saga, action} = await cancelWhilePolling();

              expect(cancelPayment).toHaveBeenCalledTimes(1);
              expect(cancelPayment).toHaveBeenCalledWith(KEY, ID);
              expect(saga.after(action).slice(3)).toEqual([
                actions.cancelCardPayment(),
                actions.cardPaymentSettled('cancelled'),
              ]);
              expect(saga.paymentState()).toMatchObject({
                step: Step.OPTIONS, method: null, notice: null, cardPaymentId: null,
              });

              await advance(60000);
              expect(loadPaymentStatus).toHaveBeenCalledTimes(1);
              expect(cancelPayment).toHaveBeenCalledTimes(1);
            });

            it('completes when the payment succeeded before the cancellation', async () => {
              cancelPayment.mockResolvedValue({status: 'success', method: 'card'});
              const {saga, action} = await cancelWhilePolling();

              const settled = saga.after(action).slice(4);
              expect(settled).toContainEqual(actions.setStep(Step.COMPLETED));
              expect(settled).toContainEqual({type: REFRESH_MOVEMENTS});
              expect(settled).toHaveLength(2);
            });

            it('keeps following the payment when the cancellation fails, and completes on its success', async () => {
              cancelPayment.mockRejectedValue(refusal(500, null));
              const {saga, action} = await cancelWhilePolling();

              expect(saga.after(action).slice(4)).toEqual([actions.cardPaymentCancelFailed()]);
              expect(saga.paymentState()).toMatchObject({
                step: Step.CONFIRMED, method: 'card', cardPaymentId: ID, notice: 'cancelFailed', submitting: false,
              });

              await advance(FIRST_POLL_MS);
              expect(loadPaymentStatus).toHaveBeenCalledTimes(2);
              loadPaymentStatus.mockResolvedValue({status: 'success', method: 'card'});
              await advance(POLL_MS);
              expect(saga.paymentState().step).toBe(Step.COMPLETED);
              expect(saga.dispatched).toContainEqual({type: REFRESH_MOVEMENTS});
            });

            it('returns to the options only once the server answers a cancel or a failure', async () => {
              cancelPayment.mockRejectedValueOnce(abortError()).mockResolvedValue({status: 'cancelled', method: 'card'});
              const {saga} = await cancelWhilePolling();
              expect(saga.paymentState()).toMatchObject({step: Step.CONFIRMED, cardPaymentId: ID});

              saga.dispatch(actions.cancelCardPayment());
              await flush();
              expect(cancelPayment).toHaveBeenCalledTimes(2);
              expect(saga.paymentState()).toMatchObject({
                step: Step.OPTIONS, method: null, notice: null, cardPaymentId: null,
              });
              await advance(60000);
              expect(loadPaymentStatus).toHaveBeenCalledTimes(1);
            });

            it('returns to the options when the terminal fails after a failed cancellation', async () => {
              cancelPayment.mockRejectedValue(refusal(500, null));
              const {saga} = await cancelWhilePolling();

              loadPaymentStatus.mockResolvedValue({status: 'failure', method: 'card'});
              await advance(FIRST_POLL_MS);
              expect(saga.paymentState()).toMatchObject({
                step: Step.OPTIONS, method: null, notice: 'failure', cardPaymentId: null,
              });
            });
          });

          it('stops polling on a reset and sends nothing more', async () => {
            loadPaymentStatus.mockResolvedValue({status: 'pending', method: 'card'});
            const {saga} = await startCard();
            await advance(FIRST_POLL_MS);
            expect(loadPaymentStatus).toHaveBeenCalledTimes(1);

            saga.dispatch(actions.reset());
            await advance(TERMINAL_TIMEOUT_MS * 2);

            expect(loadPaymentStatus).toHaveBeenCalledTimes(1);
            expect(cancelPayment).not.toHaveBeenCalled();
            expect(saga.types()).not.toContain(actions.ARRIVAL_PAYMENT_CARD_PAYMENT_SETTLED);
          });

          it('drops the answer of a choice that arrives after a reset', async () => {
            const answer = deferred<any>();
            choosePayment.mockReturnValue(answer.promise);
            loadPaymentStatus.mockResolvedValue({status: 'pending', method: 'card'});
            const saga = run();
            const action = await choose({method: 'card'});
            expect(choosePayment).toHaveBeenCalledTimes(1);

            const reset = actions.reset();
            saga.dispatch(reset);
            answer.resolve({method: 'card', paymentId: ID});
            await advance(TERMINAL_TIMEOUT_MS * 2);

            expect(saga.after(action)).toEqual([reset]);
            expect(saga.paymentState()).toEqual(reducer(undefined, {} as any));
            expect(loadPaymentStatus).not.toHaveBeenCalled();
            expect(cancelPayment).not.toHaveBeenCalled();
            expect(choosePayment).toHaveBeenCalledTimes(1);
          });

          it('sends no cancellation without a running payment', async () => {
            const saga = run();
            saga.dispatch(actions.cancelCardPayment());
            await advance(10000);
            expect(cancelPayment).not.toHaveBeenCalled();
          });

          it('follows only the latest choice', async () => {
            const SECOND = '-Nabc123_XYZ-def4569';
            loadPaymentStatus.mockResolvedValue({status: 'pending', method: 'card'});
            choosePayment
              .mockResolvedValueOnce({method: 'card', paymentId: ID})
              .mockResolvedValueOnce({method: 'card', paymentId: SECOND});
            run();
            await choose({method: 'card'});
            await choose({method: 'card'});
            await advance(FIRST_POLL_MS + 3 * POLL_MS);

            expect(loadPaymentStatus.mock.calls.length).toBeGreaterThan(0);
            for (const [key, id] of loadPaymentStatus.mock.calls) {
              expect([key, id]).toEqual([KEY, SECOND]);
            }
          });
        });

        describe('a checkout', () => {
          it('goes to a safe checkout URL at once', async () => {
            const url = sameOriginCheckout();
            choosePayment.mockResolvedValue({method: 'checkout', paymentId: ID, checkoutUrl: url});
            const saga = run();
            const action = await choose({method: 'checkout'});

            expect(window.location.href).toBe(url);
            expect(saga.after(action)).toEqual([
              actions.paymentChosen('checkout'),
              {type: REFRESH_MOVEMENTS},
            ]);
            expect(saga.paymentState()).toMatchObject({step: Step.CONFIRMED, method: 'checkout'});
            await advance(CHECKOUT_WAIT_MS * 2);
            expect(loadPaymentStatus).not.toHaveBeenCalled();
          });

          it('leaves the page for the payment provider', async () => {
            const navigation = jest.spyOn(console, 'error').mockImplementation(() => undefined);
            choosePayment.mockResolvedValue({
              method: 'checkout', paymentId: ID, checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_1',
            });
            run();
            await choose({method: 'checkout'});

            // jsdom reports the navigation to another document it cannot do
            expect(navigation.mock.calls.map(call => String(call[0] && (call[0].message || call[0]))))
              .toContainEqual(expect.stringContaining('Not implemented: navigation'));
          });

          it('polls for the URL when the answer has none, every 1.5 s', async () => {
            const url = sameOriginCheckout();
            choosePayment.mockResolvedValue({method: 'checkout', paymentId: ID, checkoutUrl: null});
            loadPaymentStatus
              .mockResolvedValueOnce({status: 'pending', method: 'checkout'})
              .mockResolvedValueOnce({status: 'pending', method: 'checkout', checkoutUrl: url});
            const saga = run();
            const action = await choose({method: 'checkout'});

            expect(saga.after(action)).toEqual([
              actions.paymentChosen('checkout'),
              {type: REFRESH_MOVEMENTS},
            ]);
            await advance(CHECKOUT_POLL_MS - 1);
            expect(loadPaymentStatus).not.toHaveBeenCalled();
            await advance(1);
            expect(loadPaymentStatus).toHaveBeenCalledTimes(1);
            expect(loadPaymentStatus).toHaveBeenCalledWith(KEY, ID);
            expect(window.location.href).not.toBe(url);
            await advance(CHECKOUT_POLL_MS);
            expect(loadPaymentStatus).toHaveBeenCalledTimes(2);
            expect(window.location.href).toBe(url);

            await advance(CHECKOUT_WAIT_MS);
            expect(loadPaymentStatus).toHaveBeenCalledTimes(2);
            expect(saga.types()).not.toContain(actions.ARRIVAL_PAYMENT_CARD_PAYMENT_SETTLED);
          });

          it('polls instead of following an unsafe URL', async () => {
            const before = window.location.href;
            const navigation = jest.spyOn(console, 'error').mockImplementation(() => undefined);
            choosePayment.mockResolvedValue({method: 'checkout', paymentId: ID, checkoutUrl: 'http://evil.example.com/'});
            loadPaymentStatus.mockResolvedValue({status: 'pending', method: 'checkout'});
            run();
            await choose({method: 'checkout'});
            await advance(CHECKOUT_POLL_MS);

            expect(loadPaymentStatus).toHaveBeenCalledTimes(1);
            expect(window.location.href).toBe(before);
            expect(navigation).not.toHaveBeenCalled();
          });

          it('retries errors while waiting for the URL', async () => {
            const url = sameOriginCheckout();
            choosePayment.mockResolvedValue({method: 'checkout', paymentId: ID});
            loadPaymentStatus
              .mockRejectedValueOnce(new TypeError('Failed to fetch'))
              .mockRejectedValueOnce(refusal(500, null))
              .mockResolvedValueOnce({status: 'pending', method: 'checkout', checkoutUrl: url});
            run();
            await choose({method: 'checkout'});
            await advance(3 * CHECKOUT_POLL_MS);

            expect(loadPaymentStatus).toHaveBeenCalledTimes(3);
            expect(window.location.href).toBe(url);
          });

          it('stops waiting for the URL on a reset', async () => {
            choosePayment.mockResolvedValue({method: 'checkout', paymentId: ID});
            loadPaymentStatus.mockResolvedValue({status: 'pending', method: 'checkout'});
            const saga = run();
            await choose({method: 'checkout'});
            await advance(CHECKOUT_POLL_MS);
            expect(loadPaymentStatus).toHaveBeenCalledTimes(1);

            const reset = actions.reset();
            saga.dispatch(reset);
            await advance(CHECKOUT_WAIT_MS * 2);

            expect(loadPaymentStatus).toHaveBeenCalledTimes(1);
            expect(saga.after(reset)).toEqual([]);
          });

          it('never follows a URL that arrives after a reset', async () => {
            const before = window.location.href;
            const url = sameOriginCheckout();
            const status = deferred<any>();
            choosePayment.mockResolvedValue({method: 'checkout', paymentId: ID});
            loadPaymentStatus.mockReturnValueOnce(status.promise);
            const saga = run();
            await choose({method: 'checkout'});
            await advance(CHECKOUT_POLL_MS);
            expect(loadPaymentStatus).toHaveBeenCalledTimes(1);

            const reset = actions.reset();
            saga.dispatch(reset);
            status.resolve({status: 'pending', method: 'checkout', checkoutUrl: url});
            await advance(CHECKOUT_WAIT_MS * 2);

            expect(window.location.href).toBe(before);
            expect(loadPaymentStatus).toHaveBeenCalledTimes(1);
            expect(saga.after(reset)).toEqual([]);
          });

          it('fails after 30 s without a URL', async () => {
            choosePayment.mockResolvedValue({method: 'checkout', paymentId: ID});
            loadPaymentStatus.mockResolvedValue({status: 'pending', method: 'checkout'});
            const saga = run();
            const action = await choose({method: 'checkout'});

            await advance(CHECKOUT_WAIT_MS - 1);
            expect(saga.types()).not.toContain(actions.ARRIVAL_PAYMENT_CARD_PAYMENT_SETTLED);
            await advance(1);

            expect(loadPaymentStatus).toHaveBeenCalledTimes(CHECKOUT_WAIT_MS / CHECKOUT_POLL_MS);
            expect(saga.after(action).slice(2)).toEqual([actions.cardPaymentSettled('failure')]);
            await advance(CHECKOUT_WAIT_MS);
            expect(loadPaymentStatus).toHaveBeenCalledTimes(CHECKOUT_WAIT_MS / CHECKOUT_POLL_MS);
          });

          it('completes when the checkout succeeded meanwhile', async () => {
            choosePayment.mockResolvedValue({method: 'checkout', paymentId: ID});
            loadPaymentStatus.mockResolvedValue({status: 'success', method: 'checkout'});
            const saga = run();
            const action = await choose({method: 'checkout'});
            await advance(CHECKOUT_POLL_MS);

            const settled = saga.after(action).slice(2);
            expect(settled).toContainEqual(actions.setStep(Step.COMPLETED));
          });

          it.each(['failure', 'cancelled'])('fails when the checkout ended in %s', async status => {
            choosePayment.mockResolvedValue({method: 'checkout', paymentId: ID});
            loadPaymentStatus.mockResolvedValue({status, method: 'checkout'});
            const saga = run();
            const action = await choose({method: 'checkout'});
            await advance(CHECKOUT_POLL_MS);

            expect(saga.after(action).slice(2)).toEqual([actions.cardPaymentSettled('failure')]);
            await advance(CHECKOUT_WAIT_MS);
            expect(loadPaymentStatus).toHaveBeenCalledTimes(1);
          });

          it('fails without a payment id and without a URL', async () => {
            choosePayment.mockResolvedValue({method: 'checkout', checkoutUrl: null});
            const saga = run();
            const action = await choose({method: 'checkout'});

            expect(saga.after(action)).toEqual([
              actions.paymentChosen('checkout'),
              {type: REFRESH_MOVEMENTS},
              actions.cardPaymentSettled('failure'),
            ]);
            await advance(CHECKOUT_WAIT_MS);
            expect(loadPaymentStatus).not.toHaveBeenCalled();
          });

          it('fails with an unsafe URL and no payment id, staying on the page', async () => {
            const before = window.location.href;
            choosePayment.mockResolvedValue({method: 'checkout', checkoutUrl: 'javascript:alert(1)'});
            const saga = run();
            const action = await choose({method: 'checkout'});

            expect(window.location.href).toBe(before);
            expect(saga.after(action).slice(2)).toEqual([actions.cardPaymentSettled('failure')]);
          });
        });

        describe('redirectToCheckout', () => {
          it('goes to a safe URL', () => {
            const url = sameOriginCheckout();
            redirectToCheckout(url);
            expect(window.location.href).toBe(url);
          });

          it.each([
            ['http', 'http://x'],
            ['javascript', 'javascript:alert(1)'],
            ['a user', 'https://user@flightbox.example.com/#x'],
            ['a relative path', '/#checkout'],
          ])('never goes to an unsafe URL over %s', (label, url) => {
            const before = window.location.href;
            const navigation = jest.spyOn(console, 'error').mockImplementation(() => undefined);

            expect(() => redirectToCheckout(url)).toThrow('Unsafe checkout URL');
            expect(window.location.href).toBe(before);
            expect(navigation).not.toHaveBeenCalled();
          });
        });

        describe('the root saga', () => {
          it('survives a remote function that throws at once', async () => {
            loadPayment.mockImplementationOnce(() => {
              throw new Error('boom');
            });
            choosePayment.mockImplementationOnce(() => {
              throw new Error('boom');
            });
            const saga = run();

            const failedLoad = actions.loadPayment(KEY);
            saga.dispatch(failedLoad);
            await flush();
            expect(saga.after(failedLoad)).toEqual([actions.loadPaymentFailed(KEY)]);

            const failedChoice = await choose({method: 'cash'});
            expect(saga.after(failedChoice)).toEqual([actions.choosePaymentFailed('chooseFailed')]);

            const load = actions.loadPayment(KEY);
            saga.dispatch(load);
            await flush();
            expect(saga.after(load)).toEqual([actions.paymentLoaded(KEY, PAYMENT as any)]);

            choosePayment.mockResolvedValue({method: 'cash'});
            const choice = await choose({method: 'cash'});
            expect(saga.after(choice)).toEqual([
              actions.paymentChosen('cash'),
              {type: REFRESH_MOVEMENTS},
              actions.setStep(Step.COMPLETED),
            ]);
            expect(saga.task.isRunning()).toBe(true);
          });

          it('says the payment failed when going to the checkout fails after the server recorded it', async () => {
            choosePayment.mockResolvedValue({method: 'checkout', paymentId: ID, checkoutUrl: sameOriginCheckout()});
            // Safe when the answer is read; then the redirect itself fails.
            (remote.isSafeCheckoutUrl as unknown as jest.Mock)
              .mockReturnValueOnce(true)
              .mockImplementationOnce(() => {
                throw new Error('boom');
              });
            const saga = run();
            const failed = await choose({method: 'checkout'});

            expect(saga.after(failed)).toEqual([
              actions.paymentChosen('checkout'),
              {type: REFRESH_MOVEMENTS},
              actions.cardPaymentSettled('failure'),
            ]);
            expect(saga.paymentState()).toMatchObject({step: Step.OPTIONS, notice: 'failure'});
            expect(saga.task.isRunning()).toBe(true);

            choosePayment.mockResolvedValue({method: 'cash'});
            const next = await choose({method: 'cash'});
            expect(saga.after(next)).toEqual([
              actions.paymentChosen('cash'),
              {type: REFRESH_MOVEMENTS},
              actions.setStep(Step.COMPLETED),
            ]);
          });

          it('survives a status request that throws at once', async () => {
            choosePayment.mockResolvedValue({method: 'card', paymentId: ID});
            loadPaymentStatus.mockImplementation(() => {
              throw new Error('boom');
            });
            const saga = run();
            await choose({method: 'card'});
            await advance(FIRST_POLL_MS + POLL_MS * 3);

            expect(saga.task.isRunning()).toBe(true);
            const load = actions.loadPayment(KEY);
            saga.dispatch(load);
            await flush();
            expect(saga.after(load)).toContainEqual(actions.paymentLoaded(KEY, PAYMENT as any));
          });
        });
      });
    });
  });
});
