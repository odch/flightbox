// The landing fee payment of an arrival through the app API
// (functions/movements/http/arrivalPaymentRoutes.js): how it may be paid,
// choosing a method, and the status and the cancel of a card payment. The
// server decides the options and the amount, records the method and starts
// terminal and online payments; the app never touches the card payments in
// the database. Every answer is checked here before the app uses it.

import {appApiRequest, AppApiError} from '../../../util/appApi';
import {getIdToken} from '../../../util/firebase';

export type PaymentState = 'open' | 'pending' | 'paid' | 'arranged';

export interface PaymentOption {
  method: string;
  // The payment methods (by Stripe's names) an online payment is limited to
  paymentMethodTypes?: string[];
  invoiceRecipientName?: string;
}

export interface ArrivalPayment {
  due: boolean;
  amount: number | null;
  currency: string;
  options: PaymentOption[];
  state: PaymentState;
}

export interface PaymentChoice {
  method: string;
  invoiceRecipientName?: string;
  paymentId?: string;
  checkoutUrl?: string | null;
}

export type CardPaymentStatus = 'pending' | 'success' | 'failure' | 'cancelled';

export interface CardPaymentView {
  status: CardPaymentStatus;
  method: 'card' | 'checkout';
  checkoutUrl?: string;
}

// As the server checks them: the characters of push keys, and the push id
// of a card payment.
export const MOVEMENT_KEY = /^[-0-9A-Za-z_]{1,128}$/;
export const PAYMENT_ID = /^[-0-9A-Za-z_]{20}$/;

const MAX_CHECKOUT_URL_LENGTH = 2048;

const LOAD_TIMEOUT_MS = 30000;
// Above the server's wait for the checkout URL (10 s) plus a cold start.
// The choice is never sent again after it expired: the server may have
// recorded it and started a payment.
const CHOOSE_TIMEOUT_MS = 90000;
const STATUS_TIMEOUT_MS = 15000;

const STATES: PaymentState[] = ['open', 'pending', 'paid', 'arranged'];
const STATUSES: CardPaymentStatus[] = ['pending', 'success', 'failure', 'cancelled'];

const isPlainObject = (value: unknown): value is Record<string, any> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const malformed = () => new Error('Malformed payment answer');

// Mirror of the server's safeCheckoutUrl: an https URL without
// credentials, at most 2048 characters. Taken as it is (Stripe's URLs carry
// a fragment).
export function isSafeCheckoutUrl(url: unknown): url is string {
  if (typeof url !== 'string' || url.length > MAX_CHECKOUT_URL_LENGTH) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch (e) {
    return false;
  }
  return parsed.protocol === 'https:' && parsed.username === '' && parsed.password === '';
}

// Nothing to pay here for the caller: the arrival is unknown or not the
// caller's (404 not-found), or the caller may not pay it (403).
export const isPaymentUnavailable = (e: unknown) =>
  e instanceof AppApiError && ((e.status === 404 && e.reason === 'not-found') || e.status === 403);

// A request whose timeout expired (the AbortError of the fetch).
export const isRequestTimeout = (e: unknown) =>
  (e instanceof Error || (typeof DOMException !== 'undefined' && e instanceof DOMException))
  && (e as Error).name === 'AbortError';

function paymentPath(key: string, paymentId?: string) {
  if (!MOVEMENT_KEY.test(key)) {
    throw new Error('Invalid movement key');
  }
  const path = `app/movements/arrivals/${encodeURIComponent(key)}/payment`;
  if (paymentId === undefined) {
    return path;
  }
  if (!PAYMENT_ID.test(paymentId)) {
    throw new Error('Invalid payment id');
  }
  return `${path}/${encodeURIComponent(paymentId)}`;
}

function optionOf(value: unknown): PaymentOption | null {
  if (!isPlainObject(value) || typeof value.method !== 'string') {
    return null;
  }
  if (value.method === 'checkout' && Array.isArray(value.paymentMethodTypes)) {
    return {method: 'checkout', paymentMethodTypes: value.paymentMethodTypes.filter(type => typeof type === 'string')};
  }
  if (value.method !== 'invoice') {
    return {method: value.method};
  }
  return typeof value.invoiceRecipientName === 'string'
    ? {method: 'invoice', invoiceRecipientName: value.invoiceRecipientName}
    : null;
}

function paymentOf(answer: unknown): ArrivalPayment {
  if (!isPlainObject(answer)
    || typeof answer.due !== 'boolean'
    || !(answer.amount === null || (typeof answer.amount === 'number' && Number.isFinite(answer.amount)))
    || !(answer.currency === undefined || typeof answer.currency === 'string')
    || !Array.isArray(answer.options)) {
    throw malformed();
  }
  return {
    due: answer.due,
    amount: answer.amount,
    currency: answer.currency === undefined ? 'CHF' : answer.currency,
    options: answer.options.map(optionOf).filter((option): option is PaymentOption => option !== null),
    state: STATES.includes(answer.state) ? answer.state : 'open',
  };
}

function choiceOf(answer: unknown): PaymentChoice {
  if (!isPlainObject(answer) || typeof answer.method !== 'string') {
    throw malformed();
  }
  const choice: PaymentChoice = {method: answer.method};
  if (answer.method === 'invoice' && typeof answer.invoiceRecipientName === 'string') {
    choice.invoiceRecipientName = answer.invoiceRecipientName;
  }
  if (typeof answer.paymentId === 'string' && PAYMENT_ID.test(answer.paymentId)) {
    choice.paymentId = answer.paymentId;
  }
  if ('checkoutUrl' in answer) {
    choice.checkoutUrl = isSafeCheckoutUrl(answer.checkoutUrl) ? answer.checkoutUrl : null;
  }
  return choice;
}

function viewOf(answer: unknown): CardPaymentView {
  if (!isPlainObject(answer) || (answer.method !== 'card' && answer.method !== 'checkout')) {
    throw malformed();
  }
  const view: CardPaymentView = {
    status: STATUSES.includes(answer.status) ? answer.status : 'pending',
    method: answer.method,
  };
  if (isSafeCheckoutUrl(answer.checkoutUrl)) {
    view.checkoutUrl = answer.checkoutUrl;
  }
  return view;
}

// How the caller may pay the landing fee of the arrival.
export async function loadPayment(key: string): Promise<ArrivalPayment> {
  const path = paymentPath(key);
  const token = await getIdToken();
  return paymentOf(await appApiRequest('GET', path, token, undefined, {timeoutMs: LOAD_TIMEOUT_MS}));
}

// Chooses one of the offered options. Only what names the option is sent (the
// method, an invoice's recipient, the payment methods an online payment is
// limited to): the server takes the amount from the arrival.
export async function choosePayment(key: string, option: PaymentOption): Promise<PaymentChoice> {
  const path = paymentPath(key);
  const token = await getIdToken();
  const body: PaymentOption = {method: option.method};
  if (option.method === 'invoice') {
    body.invoiceRecipientName = option.invoiceRecipientName;
  } else if (option.method === 'checkout' && option.paymentMethodTypes) {
    body.paymentMethodTypes = option.paymentMethodTypes;
  }
  return choiceOf(await appApiRequest('POST', path, token, body, {timeoutMs: CHOOSE_TIMEOUT_MS}));
}

// The status of the caller's card payment of the arrival.
export async function loadPaymentStatus(key: string, paymentId: string): Promise<CardPaymentView> {
  const path = paymentPath(key, paymentId);
  const token = await getIdToken();
  return viewOf(await appApiRequest('GET', path, token, undefined, {timeoutMs: STATUS_TIMEOUT_MS}));
}

// Cancels the caller's pending card payment; answers its status after the
// cancel (a success or failure that came first wins).
export async function cancelPayment(key: string, paymentId: string): Promise<CardPaymentView> {
  const path = `${paymentPath(key, paymentId)}/cancel`;
  const token = await getIdToken();
  return viewOf(await appApiRequest('POST', path, token, undefined, {timeoutMs: STATUS_TIMEOUT_MS}));
}
