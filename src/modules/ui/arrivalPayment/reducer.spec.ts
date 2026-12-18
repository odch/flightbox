import reducer, {Step} from './reducer';
import * as actions from './actions';

const INITIAL_STATE = {
  payment: {status: 'idle'},
  selected: null,
  method: null,
  step: Step.OPTIONS,
  submitting: false,
  notice: null,
  cardPaymentId: null,
  autoChosenFor: null,
};

const PAYMENT = {
  due: true,
  amount: 30,
  currency: 'CHF',
  options: [{method: 'cash'}, {method: 'invoice', invoiceRecipientName: 'Club'}],
  state: 'open' as const,
};

const OTHER_PAYMENT = {
  due: true,
  amount: 30,
  currency: 'CHF',
  options: [{method: 'invoice', invoiceRecipientName: 'Other'}, {method: 'cash'}],
  state: 'open' as const,
};

const state = (fields: Record<string, unknown> = {}): any => ({...INITIAL_STATE, ...fields});

const loaded = (key: string, payment = PAYMENT) => ({status: 'loaded', key, ...payment});

describe('modules', () => {
  describe('ui', () => {
    describe('arrivalPayment', () => {
      describe('reducer', () => {
        it('starts without a payment, on the options', () => {
          expect(reducer(undefined, {} as any)).toEqual(INITIAL_STATE);
        });

        describe('ARRIVAL_PAYMENT_LOAD', () => {
          it('loads the payment of the arrival and clears the selection', () => {
            expect(reducer(state({selected: '1'}), actions.loadPayment('-Nk'))).toEqual(state({
              payment: {status: 'loading', key: '-Nk'},
              selected: null,
            }));
          });

          it('keeps the notice of a refusal or a timeout', () => {
            const refused = reducer(state({submitting: true}), actions.choosePaymentFailed('chooseFailed'));
            expect(reducer(refused, actions.loadPayment('-Nk')).notice).toBe('chooseFailed');

            const unknown = reducer(state({submitting: true}), actions.choosePaymentUnknown('-Nk', 'card'));
            expect(reducer(unknown, actions.loadPayment('-Nk')).notice).toBe('unknown');
          });
        });

        describe('ARRIVAL_PAYMENT_LOADED', () => {
          it('stores the answer for the arrival being loaded', () => {
            expect(reducer(state({payment: {status: 'loading', key: '-Nk'}}),
              actions.paymentLoaded('-Nk', PAYMENT))).toEqual(state({payment: loaded('-Nk')}));
          });

          it('ignores a late answer for another arrival', () => {
            const before = state({payment: {status: 'loading', key: '-Nk'}});
            expect(reducer(before, actions.paymentLoaded('-Nother', PAYMENT))).toEqual(before);
          });

          it('clears a selection that named an option of the previous list', () => {
            let current = reducer(state({payment: {status: 'loading', key: '-Nk'}}),
              actions.paymentLoaded('-Nk', PAYMENT));
            current = reducer(current, actions.selectOption('1'));
            expect(current.selected).toBe('1');

            current = reducer(current, actions.loadPayment('-Nk'));
            expect(current.selected).toBeNull();
            current = reducer(current, actions.selectOption('1'));
            current = reducer(current, actions.paymentLoaded('-Nk', OTHER_PAYMENT));

            expect(current.selected).toBeNull();
            expect(current.payment).toEqual(loaded('-Nk', OTHER_PAYMENT));
          });
        });

        describe('ARRIVAL_PAYMENT_LOAD_FAILED', () => {
          it('marks the payment of the arrival as failed and clears the selection', () => {
            expect(reducer(state({payment: {status: 'loading', key: '-Nk'}, selected: '0'}),
              actions.loadPaymentFailed('-Nk'))).toEqual(state({payment: {status: 'failed', key: '-Nk'}}));
          });

          it('ignores a failure for another arrival', () => {
            const before = state({payment: loaded('-Nk'), selected: '0'});
            expect(reducer(before, actions.loadPaymentFailed('-Nother'))).toEqual(before);
          });
        });

        describe('ARRIVAL_PAYMENT_UNAVAILABLE', () => {
          it('marks the payment of the arrival as unavailable and clears the selection', () => {
            expect(reducer(state({payment: loaded('-Nk'), selected: '1'}),
              actions.paymentUnavailable('-Nk'))).toEqual(state({payment: {status: 'unavailable', key: '-Nk'}}));
          });

          it('ignores it for another arrival', () => {
            const before = state({payment: loaded('-Nk'), selected: '1'});
            expect(reducer(before, actions.paymentUnavailable('-Nother'))).toEqual(before);
          });
        });

        describe('ARRIVAL_PAYMENT_SELECT', () => {
          it('selects an option by its index and clears the notice', () => {
            expect(reducer(state({payment: loaded('-Nk'), notice: 'failure'}), actions.selectOption('1')))
              .toEqual(state({payment: loaded('-Nk'), selected: '1'}));
          });

          it('clears the selection with null', () => {
            expect(reducer(state({selected: '1'}), actions.selectOption(null)).selected).toBeNull();
          });
        });

        describe('ARRIVAL_PAYMENT_CHOOSE', () => {
          it.each(['card', 'checkout'])('submits %s and waits on the confirmed step', method => {
            expect(reducer(state({payment: loaded('-Nk'), notice: 'failure', cardPaymentId: '-Nold'}),
              actions.choosePayment('-Nk', {method}))).toEqual(state({
              payment: loaded('-Nk'),
              submitting: true,
              method,
              step: Step.CONFIRMED,
              autoChosenFor: '-Nk',
            }));
          });

          it.each(['cash', 'invoice', 'twint_external', 'card_external'])('submits %s on the options step', method => {
            expect(reducer(state({payment: loaded('-Nk'), notice: 'chooseFailed'}),
              actions.choosePayment('-Nk', {method}))).toEqual(state({
              payment: loaded('-Nk'),
              submitting: true,
              method,
              autoChosenFor: '-Nk',
            }));
          });

          it('remembers the arrival through reloads and refusals, until a reset', () => {
            let current = reducer(state({payment: loaded('-Nk')}), actions.choosePayment('-Nk', {method: 'checkout'}));
            for (const action of [
              actions.choosePaymentUnknown('-Nk', 'checkout'),
              actions.loadPayment('-Nk'),
              actions.paymentLoaded('-Nk', PAYMENT),
              actions.choosePaymentFailed('chooseFailed'),
              actions.cardPaymentSettled('failure'),
              actions.paymentChosen('cash'),
            ]) {
              current = reducer(current, action as any);
              expect(current.autoChosenFor).toBe('-Nk');
            }
            expect(reducer(current, actions.reset()).autoChosenFor).toBeNull();
          });
        });

        describe('ARRIVAL_PAYMENT_CHOSEN', () => {
          it('stops submitting and keeps the recorded method', () => {
            expect(reducer(state({submitting: true, method: 'cash'}), actions.paymentChosen('cash')))
              .toEqual(state({method: 'cash'}));
          });
        });

        describe('ARRIVAL_PAYMENT_CHOOSE_FAILED', () => {
          it('returns to the options with the notice', () => {
            expect(reducer(state({submitting: true, method: 'card', step: Step.CONFIRMED}),
              actions.choosePaymentFailed('locked'))).toEqual(state({notice: 'locked'}));
          });

          it('returns to the options without a notice', () => {
            expect(reducer(state({submitting: true, method: 'cash'}), actions.choosePaymentFailed(null)))
              .toEqual(state());
          });
        });

        describe('ARRIVAL_PAYMENT_CHOOSE_UNKNOWN', () => {
          it('returns to the options and asks to check the card reader after a terminal payment', () => {
            expect(reducer(state({submitting: true, method: 'card', step: Step.CONFIRMED}),
              actions.choosePaymentUnknown('-Nk', 'card'))).toEqual(state({notice: 'unknown'}));
          });

          it('names no card reader after any other method', () => {
            for (const method of ['checkout', 'cash', 'invoice', 'card_external']) {
              expect(reducer(state({submitting: true, method, step: Step.CONFIRMED}),
                actions.choosePaymentUnknown('-Nk', method))).toEqual(state({notice: 'unknownChoice'}));
            }
          });
        });

        describe('ARRIVAL_PAYMENT_SET_STEP', () => {
          it('sets the step', () => {
            expect(reducer(state(), actions.setStep(Step.COMPLETED)).step).toBe(Step.COMPLETED);
          });
        });

        describe('ARRIVAL_PAYMENT_SET_METHOD', () => {
          it('sets the method', () => {
            expect(reducer(state(), actions.setMethod('checkout')).method).toBe('checkout');
            expect(reducer(state({method: 'card'}), actions.setMethod(null)).method).toBeNull();
          });
        });

        describe('ARRIVAL_PAYMENT_SET_CARD_PAYMENT_ID', () => {
          it('stores the payment id', () => {
            expect(reducer(state(), actions.setCardPaymentId('-Nabc123_XYZ-def4568')))
              .toEqual(state({cardPaymentId: '-Nabc123_XYZ-def4568'}));
          });
        });

        describe('ARRIVAL_PAYMENT_CARD_PAYMENT_SETTLED', () => {
          const running = state({
            payment: loaded('-Nk'),
            method: 'card',
            step: Step.CONFIRMED,
            submitting: true,
            cardPaymentId: '-Nabc123_XYZ-def4568',
          });

          it.each(['failure', 'noAnswer'])('returns to the options with the notice %s', status => {
            expect(reducer(running, actions.cardPaymentSettled(status as any)))
              .toEqual(state({payment: loaded('-Nk'), notice: status}));
          });

          it('returns to the options without a notice after a cancellation', () => {
            expect(reducer({...running, notice: 'failure'}, actions.cardPaymentSettled('cancelled')))
              .toEqual(state({payment: loaded('-Nk')}));
          });
        });

        describe('ARRIVAL_PAYMENT_CARD_PAYMENT_CANCEL_FAILED', () => {
          it('keeps the running payment in view with the notice', () => {
            const running = state({
              payment: loaded('-Nk'),
              method: 'card',
              step: Step.CONFIRMED,
              submitting: true,
              cardPaymentId: '-Nabc123_XYZ-def4568',
            });
            expect(reducer(running, actions.cardPaymentCancelFailed())).toEqual({
              ...running, submitting: false, notice: 'cancelFailed',
            });
          });
        });

        describe('ARRIVAL_PAYMENT_CANCEL_CARD_PAYMENT', () => {
          it('marks the cancellation of a running terminal payment as being sent', () => {
            const running = state({method: 'card', step: Step.CONFIRMED, cardPaymentId: '-Nabc123_XYZ-def4568'});
            expect(reducer(running, actions.cancelCardPayment())).toEqual({...running, submitting: true});
          });

          it('keeps the notice of a failed cancellation until the next answer', () => {
            const running = state({
              method: 'card', step: Step.CONFIRMED, cardPaymentId: '-Nabc123_XYZ-def4568', notice: 'cancelFailed',
            });
            expect(reducer(running, actions.cancelCardPayment())).toEqual({...running, submitting: true});
          });

          it('leaves the state alone while no terminal payment runs', () => {
            const choosing = state({method: 'card', step: Step.CONFIRMED, submitting: true});
            expect(reducer(choosing, actions.cancelCardPayment())).toEqual(choosing);
            const options = state({payment: loaded('-Nk')});
            expect(reducer(options, actions.cancelCardPayment())).toEqual(options);
          });

          it('is answered by the settlement, which ends the sending', () => {
            const cancelling = reducer(
              state({method: 'card', step: Step.CONFIRMED, cardPaymentId: '-Nabc123_XYZ-def4568'}),
              actions.cancelCardPayment());
            expect(reducer(cancelling, actions.cardPaymentSettled('cancelled')).submitting).toBe(false);
            expect(reducer(cancelling, actions.cardPaymentCancelFailed()).submitting).toBe(false);
            expect(reducer(cancelling, actions.setStep(Step.COMPLETED)).submitting).toBe(false);
          });
        });

        describe('ARRIVAL_PAYMENT_RESET', () => {
          it('returns to the initial state', () => {
            expect(reducer(state({
              payment: loaded('-Nk'),
              selected: '1',
              method: 'card',
              step: Step.COMPLETED,
              submitting: true,
              notice: 'failure',
              cardPaymentId: '-Nabc123_XYZ-def4568',
            }), actions.reset())).toEqual(INITIAL_STATE);
          });
        });
      });

      describe('actions', () => {
        it('creates the actions with their payloads', () => {
          expect(actions.loadPayment('-Nk')).toEqual({type: 'ARRIVAL_PAYMENT_LOAD', payload: {key: '-Nk'}});
          expect(actions.paymentLoaded('-Nk', PAYMENT)).toEqual({
            type: 'ARRIVAL_PAYMENT_LOADED', payload: {key: '-Nk', payment: PAYMENT},
          });
          expect(actions.loadPaymentFailed('-Nk')).toEqual({type: 'ARRIVAL_PAYMENT_LOAD_FAILED', payload: {key: '-Nk'}});
          expect(actions.paymentUnavailable('-Nk')).toEqual({type: 'ARRIVAL_PAYMENT_UNAVAILABLE', payload: {key: '-Nk'}});
          expect(actions.selectOption('0')).toEqual({type: 'ARRIVAL_PAYMENT_SELECT', payload: {value: '0'}});
          expect(actions.choosePayment('-Nk', {method: 'cash'})).toEqual({
            type: 'ARRIVAL_PAYMENT_CHOOSE', payload: {key: '-Nk', option: {method: 'cash'}},
          });
          expect(actions.paymentChosen('cash')).toEqual({type: 'ARRIVAL_PAYMENT_CHOSEN', payload: {method: 'cash'}});
          expect(actions.choosePaymentFailed('locked')).toEqual({
            type: 'ARRIVAL_PAYMENT_CHOOSE_FAILED', payload: {notice: 'locked'},
          });
          expect(actions.choosePaymentUnknown('-Nk', 'checkout')).toEqual({
            type: 'ARRIVAL_PAYMENT_CHOOSE_UNKNOWN', payload: {key: '-Nk', method: 'checkout'},
          });
          expect(actions.cardPaymentSettled('noAnswer')).toEqual({
            type: 'ARRIVAL_PAYMENT_CARD_PAYMENT_SETTLED', payload: {status: 'noAnswer'},
          });
          expect(actions.cancelCardPayment()).toEqual({type: 'ARRIVAL_PAYMENT_CANCEL_CARD_PAYMENT'});
          expect(actions.reset()).toEqual({type: 'ARRIVAL_PAYMENT_RESET'});
          expect(actions.setStep(Step.COMPLETED)).toEqual({type: 'ARRIVAL_PAYMENT_SET_STEP', payload: {step: 'completed'}});
          expect(actions.setMethod('checkout')).toEqual({type: 'ARRIVAL_PAYMENT_SET_METHOD', payload: {method: 'checkout'}});
          expect(actions.setCardPaymentId('-Nx')).toEqual({type: 'ARRIVAL_PAYMENT_SET_CARD_PAYMENT_ID', payload: {id: '-Nx'}});
        });

        it('no longer creates card payments in the client', () => {
          expect((actions as any).createCardPayment).toBeUndefined();
          expect((actions as any).cardPaymentFailure).toBeUndefined();
          expect((actions as any).ARRIVAL_PAYMENT_CREATE_CARD_PAYMENT).toBeUndefined();
          expect((actions as any).ARRIVAL_PAYMENT_CARD_PAYMENT_FAILURE).toBeUndefined();
        });

        it('exports what the components use from the module', () => {
          const module = require('./index');
          for (const name of ['loadPayment', 'selectOption', 'choosePayment', 'cancelCardPayment',
            'setMethod', 'setStep', 'reset']) {
            expect(module[name]).toBe((actions as any)[name]);
          }
          expect(module.Step).toBe(Step);
          expect(typeof module.sagas).toBe('function');
          expect(typeof module.default).toBe('function');
          expect(module.createCardPayment).toBeUndefined();
        });
      });
    });
  });
});
