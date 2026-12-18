import type {ArrivalPayment, PaymentOption} from './remote';

export const ARRIVAL_PAYMENT_LOAD = 'ARRIVAL_PAYMENT_LOAD' as const;
export const ARRIVAL_PAYMENT_LOADED = 'ARRIVAL_PAYMENT_LOADED' as const;
export const ARRIVAL_PAYMENT_LOAD_FAILED = 'ARRIVAL_PAYMENT_LOAD_FAILED' as const;
export const ARRIVAL_PAYMENT_UNAVAILABLE = 'ARRIVAL_PAYMENT_UNAVAILABLE' as const;
export const ARRIVAL_PAYMENT_SELECT = 'ARRIVAL_PAYMENT_SELECT' as const;
export const ARRIVAL_PAYMENT_CHOOSE = 'ARRIVAL_PAYMENT_CHOOSE' as const;
export const ARRIVAL_PAYMENT_CHOSEN = 'ARRIVAL_PAYMENT_CHOSEN' as const;
export const ARRIVAL_PAYMENT_CHOOSE_FAILED = 'ARRIVAL_PAYMENT_CHOOSE_FAILED' as const;
export const ARRIVAL_PAYMENT_CHOOSE_UNKNOWN = 'ARRIVAL_PAYMENT_CHOOSE_UNKNOWN' as const;
export const ARRIVAL_PAYMENT_SET_METHOD = 'ARRIVAL_PAYMENT_SET_METHOD' as const;
export const ARRIVAL_PAYMENT_SET_STEP = 'ARRIVAL_PAYMENT_SET_STEP' as const;
export const ARRIVAL_PAYMENT_SET_CARD_PAYMENT_ID = 'ARRIVAL_PAYMENT_SET_CARD_PAYMENT_ID' as const;
export const ARRIVAL_PAYMENT_CARD_PAYMENT_SETTLED = 'ARRIVAL_PAYMENT_CARD_PAYMENT_SETTLED' as const;
export const ARRIVAL_PAYMENT_CANCEL_CARD_PAYMENT = 'ARRIVAL_PAYMENT_CANCEL_CARD_PAYMENT' as const;
export const ARRIVAL_PAYMENT_CARD_PAYMENT_CANCEL_FAILED = 'ARRIVAL_PAYMENT_CARD_PAYMENT_CANCEL_FAILED' as const;
export const ARRIVAL_PAYMENT_RESET = 'ARRIVAL_PAYMENT_RESET' as const;

// What the user is told on the options step after a choice or a card
// payment did not complete (locale keys arrival.payment.<notice>).
export type PaymentNotice = 'failure' | 'noAnswer' | 'cancelFailed' | 'chooseFailed' | 'locked' | 'unknown'
  | 'unknownChoice' | 'feeNotComputable';

// How a card payment ended without success: cancelled by the user, failed
// at the terminal, or no answer from the terminal (given up and cancelled).
export type CardPaymentOutcome = 'cancelled' | 'failure' | 'noAnswer';

export type ArrivalPaymentAction =
  | { type: typeof ARRIVAL_PAYMENT_LOAD; payload: { key: string } }
  | { type: typeof ARRIVAL_PAYMENT_LOADED; payload: { key: string; payment: ArrivalPayment } }
  | { type: typeof ARRIVAL_PAYMENT_LOAD_FAILED; payload: { key: string } }
  | { type: typeof ARRIVAL_PAYMENT_UNAVAILABLE; payload: { key: string } }
  | { type: typeof ARRIVAL_PAYMENT_SELECT; payload: { value: string | null } }
  | { type: typeof ARRIVAL_PAYMENT_CHOOSE; payload: { key: string; option: PaymentOption } }
  | { type: typeof ARRIVAL_PAYMENT_CHOSEN; payload: { method: string } }
  | { type: typeof ARRIVAL_PAYMENT_CHOOSE_FAILED; payload: { notice: PaymentNotice | null } }
  | { type: typeof ARRIVAL_PAYMENT_CHOOSE_UNKNOWN; payload: { key: string; method: string } }
  | { type: typeof ARRIVAL_PAYMENT_SET_METHOD; payload: { method: string | null } }
  | { type: typeof ARRIVAL_PAYMENT_SET_STEP; payload: { step: string } }
  | { type: typeof ARRIVAL_PAYMENT_SET_CARD_PAYMENT_ID; payload: { id: string } }
  | { type: typeof ARRIVAL_PAYMENT_CARD_PAYMENT_SETTLED; payload: { status: CardPaymentOutcome } }
  | { type: typeof ARRIVAL_PAYMENT_CANCEL_CARD_PAYMENT }
  | { type: typeof ARRIVAL_PAYMENT_CARD_PAYMENT_CANCEL_FAILED }
  | { type: typeof ARRIVAL_PAYMENT_RESET };

// Loads how the landing fee of the arrival may be paid (GET .../payment).
export const loadPayment = (key: string) => ({
  type: ARRIVAL_PAYMENT_LOAD,
  payload: {key}
});

export const paymentLoaded = (key: string, payment: ArrivalPayment) => ({
  type: ARRIVAL_PAYMENT_LOADED,
  payload: {key, payment}
});

export const loadPaymentFailed = (key: string) => ({
  type: ARRIVAL_PAYMENT_LOAD_FAILED,
  payload: {key}
});

// Nothing to pay here for the caller (not found, or not the caller's).
export const paymentUnavailable = (key: string) => ({
  type: ARRIVAL_PAYMENT_UNAVAILABLE,
  payload: {key}
});

// value: the index of the selected option in payment.options, as a string.
export const selectOption = (value: string | null) => ({
  type: ARRIVAL_PAYMENT_SELECT,
  payload: {value}
});

// Chooses one of the offered options (POST .../payment).
export const choosePayment = (key: string, option: PaymentOption) => ({
  type: ARRIVAL_PAYMENT_CHOOSE,
  payload: {key, option}
});

export const paymentChosen = (method: string) => ({
  type: ARRIVAL_PAYMENT_CHOSEN,
  payload: {method}
});

export const choosePaymentFailed = (notice: PaymentNotice | null) => ({
  type: ARRIVAL_PAYMENT_CHOOSE_FAILED,
  payload: {notice}
});

// The choice of `method` got no answer in time: whether the server
// recorded it is unknown.
export const choosePaymentUnknown = (key: string, method: string) => ({
  type: ARRIVAL_PAYMENT_CHOOSE_UNKNOWN,
  payload: {key, method}
});

export const setMethod = (method: string | null) => ({
  type: ARRIVAL_PAYMENT_SET_METHOD,
  payload: {method}
});

export const setStep = (step: string) => ({
  type: ARRIVAL_PAYMENT_SET_STEP,
  payload: {step}
});

export const setCardPaymentId = (id: string) => ({
  type: ARRIVAL_PAYMENT_SET_CARD_PAYMENT_ID,
  payload: {id}
});

export const cardPaymentSettled = (status: CardPaymentOutcome) => ({
  type: ARRIVAL_PAYMENT_CARD_PAYMENT_SETTLED,
  payload: {status}
});

export const cancelCardPayment = () => ({
  type: ARRIVAL_PAYMENT_CANCEL_CARD_PAYMENT
});

// The cancel of a running card payment got no answer: the payment may
// still go through, so it stays in view and is followed further.
export const cardPaymentCancelFailed = () => ({
  type: ARRIVAL_PAYMENT_CARD_PAYMENT_CANCEL_FAILED
});

export const reset = () => ({
  type: ARRIVAL_PAYMENT_RESET
});
