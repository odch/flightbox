import * as actions from './actions';
import {ArrivalPaymentAction, PaymentNotice} from './actions';
import type {PaymentOption, PaymentState} from './remote';
import reducer from '../../../util/reducer';

export const Step = {
  OPTIONS: 'options',
  CONFIRMED: 'confirmed',
  COMPLETED: 'completed'
};

// The payment of the arrival on the finish page, as the API answered it
// (GET .../payment), for the arrival `key`.
export type PaymentInfo =
  | { status: 'idle' }
  | { status: 'loading'; key: string }
  | { status: 'failed'; key: string }
  | { status: 'unavailable'; key: string }
  | {
    status: 'loaded';
    key: string;
    due: boolean;
    amount: number | null;
    currency: string;
    options: PaymentOption[];
    state: PaymentState;
  };

interface ArrivalPaymentState {
  payment: PaymentInfo;
  // The index of the selected option in payment.options, as a string
  selected: string | null;
  method: string | null;
  step: string;
  // A choice or a cancel is on its way to the server
  submitting: boolean;
  notice: PaymentNotice | null;
  cardPaymentId: string | null;
  // The arrival for which a method was chosen on this page. The only
  // option is chosen automatically once per arrival: never again after a
  // reload, which could start a second payment.
  autoChosenFor: string | null;
}

const INITIAL_STATE: ArrivalPaymentState = {
  payment: {status: 'idle'},
  selected: null,
  method: null,
  step: Step.OPTIONS,
  submitting: false,
  notice: null,
  cardPaymentId: null,
  autoChosenFor: null,
};

type Handled<T extends ArrivalPaymentAction['type']> = Extract<ArrivalPaymentAction, { type: T }>;

const isFor = (state: ArrivalPaymentState, key: string) =>
  state.payment.status !== 'idle' && state.payment.key === key;

// A reload keeps the notice of a refusal or a timeout. The selection goes:
// it is an index, and the next list may differ.
const load = (state: ArrivalPaymentState, action: Handled<typeof actions.ARRIVAL_PAYMENT_LOAD>) => ({
  ...state,
  payment: {status: 'loading' as const, key: action.payload.key},
  selected: null,
});

// Answers for another arrival than the one being shown come too late and
// are ignored.
const setPayment = (state: ArrivalPaymentState, key: string, payment: PaymentInfo) =>
  (isFor(state, key) ? {...state, payment, selected: null} : state);

const loaded = (state: ArrivalPaymentState, action: Handled<typeof actions.ARRIVAL_PAYMENT_LOADED>) =>
  setPayment(state, action.payload.key, {status: 'loaded', key: action.payload.key, ...action.payload.payment});

const loadFailed = (state: ArrivalPaymentState, action: Handled<typeof actions.ARRIVAL_PAYMENT_LOAD_FAILED>) =>
  setPayment(state, action.payload.key, {status: 'failed', key: action.payload.key});

const unavailable = (state: ArrivalPaymentState, action: Handled<typeof actions.ARRIVAL_PAYMENT_UNAVAILABLE>) =>
  setPayment(state, action.payload.key, {status: 'unavailable', key: action.payload.key});

const select = (state: ArrivalPaymentState, action: Handled<typeof actions.ARRIVAL_PAYMENT_SELECT>) => ({
  ...state,
  selected: action.payload.value,
  notice: null,
});

const isCardPayment = (method: string) => method === 'card' || method === 'checkout';

const choose = (state: ArrivalPaymentState, action: Handled<typeof actions.ARRIVAL_PAYMENT_CHOOSE>) => ({
  ...state,
  submitting: true,
  notice: null,
  method: action.payload.option.method,
  cardPaymentId: null,
  step: isCardPayment(action.payload.option.method) ? Step.CONFIRMED : state.step,
  autoChosenFor: action.payload.key,
});

const chosen = (state: ArrivalPaymentState, action: Handled<typeof actions.ARRIVAL_PAYMENT_CHOSEN>) => ({
  ...state,
  submitting: false,
  method: action.payload.method,
});

const backToOptions = (state: ArrivalPaymentState, notice: PaymentNotice | null) => ({
  ...state,
  submitting: false,
  method: null,
  step: Step.OPTIONS,
  notice,
});

const chooseFailed = (state: ArrivalPaymentState, action: Handled<typeof actions.ARRIVAL_PAYMENT_CHOOSE_FAILED>) =>
  backToOptions(state, action.payload.notice);

// Only a terminal payment has a card reader to look at; after any other
// method the reloaded payment shows what the server recorded.
const chooseUnknown = (state: ArrivalPaymentState, action: Handled<typeof actions.ARRIVAL_PAYMENT_CHOOSE_UNKNOWN>) =>
  backToOptions(state, action.payload.method === 'card' ? 'unknown' : 'unknownChoice');

const setMethod = (state: ArrivalPaymentState, action: Handled<typeof actions.ARRIVAL_PAYMENT_SET_METHOD>) => ({
  ...state,
  method: action.payload.method,
});

// A completed payment ends whatever was being sent (e.g. a cancellation
// that the terminal's success overtook).
const setStep = (state: ArrivalPaymentState, action: Handled<typeof actions.ARRIVAL_PAYMENT_SET_STEP>) => ({
  ...state,
  step: action.payload.step,
  ...(action.payload.step === Step.COMPLETED ? {submitting: false} : {}),
});

const setCardPaymentId = (state: ArrivalPaymentState, action: Handled<typeof actions.ARRIVAL_PAYMENT_SET_CARD_PAYMENT_ID>) => ({
  ...state,
  cardPaymentId: action.payload.id,
});

// A cancellation the user asked for needs no notice.
const cardPaymentSettled = (state: ArrivalPaymentState, action: Handled<typeof actions.ARRIVAL_PAYMENT_CARD_PAYMENT_SETTLED>) => ({
  ...backToOptions(state, action.payload.status === 'cancelled' ? null : action.payload.status),
  cardPaymentId: null,
});

// A cancellation of a running terminal payment is on its way: Cancel is
// disabled until the server answers (settled, failed or completed).
const cancelCardPayment = (state: ArrivalPaymentState) =>
  (state.step === Step.CONFIRMED && state.cardPaymentId ? {...state, submitting: true} : state);

// The payment stays in view (step, method and id) with the notice, and
// the user may cancel again.
const cardPaymentCancelFailed = (state: ArrivalPaymentState) => ({
  ...state,
  submitting: false,
  notice: 'cancelFailed' as const,
});

const reset = (): ArrivalPaymentState => ({
  ...INITIAL_STATE
});

const ACTION_HANDLERS = {
  [actions.ARRIVAL_PAYMENT_LOAD]: load,
  [actions.ARRIVAL_PAYMENT_LOADED]: loaded,
  [actions.ARRIVAL_PAYMENT_LOAD_FAILED]: loadFailed,
  [actions.ARRIVAL_PAYMENT_UNAVAILABLE]: unavailable,
  [actions.ARRIVAL_PAYMENT_SELECT]: select,
  [actions.ARRIVAL_PAYMENT_CHOOSE]: choose,
  [actions.ARRIVAL_PAYMENT_CHOSEN]: chosen,
  [actions.ARRIVAL_PAYMENT_CHOOSE_FAILED]: chooseFailed,
  [actions.ARRIVAL_PAYMENT_CHOOSE_UNKNOWN]: chooseUnknown,
  [actions.ARRIVAL_PAYMENT_SET_METHOD]: setMethod,
  [actions.ARRIVAL_PAYMENT_SET_STEP]: setStep,
  [actions.ARRIVAL_PAYMENT_SET_CARD_PAYMENT_ID]: setCardPaymentId,
  [actions.ARRIVAL_PAYMENT_CARD_PAYMENT_SETTLED]: cardPaymentSettled,
  [actions.ARRIVAL_PAYMENT_CANCEL_CARD_PAYMENT]: cancelCardPayment,
  [actions.ARRIVAL_PAYMENT_CARD_PAYMENT_CANCEL_FAILED]: cardPaymentCancelFailed,
  [actions.ARRIVAL_PAYMENT_RESET]: reset,
};

export type {ArrivalPaymentState};
export default reducer<ArrivalPaymentState, ArrivalPaymentAction>(INITIAL_STATE, ACTION_HANDLERS);
