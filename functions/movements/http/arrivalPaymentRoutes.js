'use strict';

// The app API's landing fee routes: the methods offered for an arrival,
// the chosen method, and the status and cancel of a card or online
// payment. /card-payments itself is closed to clients.

const { getAuth } = require('firebase-admin/auth');
const { getDatabase } = require('firebase-admin/database');
const logger = require('firebase-functions/logger');
const { requestId } = require('../../api/http/requestId');
const { noStore } = require('../../api/http/noStore');
const { authModeOf } = require('../../api/http/authMode');
const { createAppUsers } = require('../../api/appUser');
const { appAuth, requireScope } = require('../../api/http/appAuth');
const { createLoginTokenVerifier } = require('../../api/http/loginTokens');
const { asyncRoute } = require('../../api/http/asyncRoute');
const { ApiError, validationError } = require('../../api/http/errors');
const { jsonBody } = require('../../api/http/jsonBody');
const { getArrivalPayment, payArrival } = require('../application/payArrival');
const { getCardPaymentStatus, cancelCardPayment } = require('../application/cardPaymentStatus');
const { createRtdbMovementRepository } = require('../adapters/rtdbMovementRepository');
const { createRtdbCardPaymentStore } = require('../adapters/rtdbCardPaymentStore');
const { REASONS, CODES } = require('../domain');
const { isCentralLoginActor } = require('../domain/arrivalPayment');
const { isPaymentId } = require('../domain/cardPayment');
const { lazyPolicy, movementKeyOf, inputOf, MOVEMENT_KEY, BODY_LIMIT_BYTES } = require('./routeSupport');
const { loggableUid } = require('../../api/sessionIdentity');

const PAYMENT_PATHS = ['/app/movements/arrivals/:key/payment', '/api/app/movements/arrivals/:key/payment'];
const PAYMENT_STATUS_PATHS = ['/app/movements/arrivals/:key/payment/:paymentId', '/api/app/movements/arrivals/:key/payment/:paymentId'];
const PAYMENT_CANCEL_PATHS = ['/app/movements/arrivals/:key/payment/:paymentId/cancel', '/api/app/movements/arrivals/:key/payment/:paymentId/cancel'];

const PAYMENT_MESSAGES = Object.freeze({
  [REASONS.NOT_FOUND]: 'Movement not found',
  [REASONS.NOT_OWNER]: 'Not allowed to pay this movement',
  [REASONS.ALREADY_PAID]: 'The landing fee is already paid or its payment arranged',
  [REASONS.NO_PAYMENT_DUE]: 'No landing fee is due for this arrival',
  [REASONS.METHOD_NOT_OFFERED]: 'This payment method is not offered for this arrival',
  [REASONS.CHECKOUT_FAILED]: 'The online payment could not be started',
  [REASONS.FEE_PENDING]: 'The landing fee is being computed, please try again',
  [REASONS.FEE_NOT_COMPUTABLE]: 'The landing fee cannot be computed, please choose another payment method',
  [REASONS.MOVEMENT_LOCKED]: 'Movement is locked',
});
const paymentRejection = result => new ApiError(result.code, PAYMENT_MESSAGES[result.reason] || 'Payment not possible', { reason: result.reason });
// A fee the server cannot compute is a misconfiguration (a strategy the
// functions do not have, a tariff without a fee for the arrival): logged
// without the error, whose text may name the arrival's details. Any other
// error (e.g. a failing read) answers 500 as usual.
const feeErrorReporter = (req, key) => () => logger.error('Landing fee cannot be computed', { requestId: req.requestId, key });
const paymentNotFound = () => new ApiError(CODES.NOT_FOUND, 'Payment not found', { reason: REASONS.NOT_FOUND });

function paymentChoiceOf(req) {
  const body = inputOf(req);
  const errors = [];
  if (typeof body.method !== 'string' || body.method === '') errors.push({ field: 'method', reason: 'required' });
  if (body.invoiceRecipientName !== undefined && typeof body.invoiceRecipientName !== 'string') {
    errors.push({ field: 'invoiceRecipientName', reason: 'not-a-string' });
  }
  if (body.paymentMethodTypes !== undefined
    && !(Array.isArray(body.paymentMethodTypes) && body.paymentMethodTypes.every(type => typeof type === 'string'))) {
    errors.push({ field: 'paymentMethodTypes', reason: 'not-a-list-of-strings' });
  }
  Object.keys(body).filter(field => !['method', 'invoiceRecipientName', 'paymentMethodTypes'].includes(field))
    .forEach(field => errors.push({ field, reason: 'unknown-field' }));
  if (errors.length > 0) throw validationError(errors);
  return { method: body.method, invoiceRecipientName: body.invoiceRecipientName, paymentMethodTypes: body.paymentMethodTypes };
}

function paymentRefOf(req) {
  const { key, paymentId } = req.params;
  if (!MOVEMENT_KEY.test(key) || !isPaymentId(paymentId)) throw paymentNotFound();
  return { key, paymentId };
}

/**
 * Registers the landing fee routes on every project:
 *  - GET  .../arrivals/:key/payment: the state and the methods offered;
 *  - POST .../arrivals/:key/payment: records the chosen method; answers
 *    the payment id of a terminal payment, and the checkout URL of an
 *    online payment (with its id for sessions of the app only);
 *  - GET  .../arrivals/:key/payment/:paymentId: status of a card or online
 *    payment the caller started;
 *  - POST .../arrivals/:key/payment/:paymentId/cancel: cancels it while
 *    it is pending.
 * GET and POST payment take Firebase ID tokens and central-login tokens
 * with movements:write; status and cancel Firebase ID tokens only.
 */
function registerArrivalPaymentRoutes(app, config, {
  auth = getAuth, db = getDatabase,
  authMode = authModeOf(config), sessions,
  repository = createRtdbMovementRepository({ db, appUsers: createAppUsers({ authMode, auth }) }),
  cardPayments = createRtdbCardPaymentStore({ db }),
  loginTokens = createLoginTokenVerifier(config.centralLogin),
  policy = lazyPolicy(config),
  now = Date.now,
  sleep,
} = {}) {
  const authenticate = appAuth({ auth, db, loginTokens, authMode, sessions, now });
  const webAppOnly = appAuth({ auth, db, authMode, sessions, now });
  const body = jsonBody({ limit: BODY_LIMIT_BYTES });
  const write = [requestId, noStore, authenticate, requireScope('movements:write')];
  const sleepOpt = sleep ? { sleep } : {};
  app.get(PAYMENT_PATHS, ...write, asyncRoute(async (req, res) => {
    const key = movementKeyOf(req);
    const result = await getArrivalPayment({
      repository, policy: policy(), actor: req.actor, key, reportFeeError: feeErrorReporter(req, key), ...sleepOpt,
    });
    if (!result.ok) throw paymentRejection(result);
    const { due, amount, currency, options, state } = result;
    res.status(200).json({ due, amount, currency, options, state });
  }));
  app.post(PAYMENT_PATHS, ...write, body, asyncRoute(async (req, res) => {
    const key = movementKeyOf(req);
    const log = { requestId: req.requestId, uid: loggableUid(req.actor.uid), key };
    let choice;
    try {
      choice = paymentChoiceOf(req);
    } catch (error) {
      logger.info('Arrival payment refused', { ...log, reason: 'validation-failed' });
      throw error;
    }
    const result = await payArrival({
      repository, cardPayments, policy: policy(), actor: req.actor, key, choice, now, reportFeeError: feeErrorReporter(req, key), ...sleepOpt,
    });
    if (!result.ok) {
      logger.info('Arrival payment refused', { ...log, reason: result.reason });
      throw paymentRejection(result);
    }
    logger.info('Arrival payment recorded', { ...log, method: result.method, ...(result.paymentId ? { paymentId: result.paymentId } : {}) });
    const answer = { method: result.method };
    if (result.method === 'invoice') answer.invoiceRecipientName = result.invoiceRecipientName;
    if (result.method === 'card') answer.paymentId = result.paymentId;
    if (result.method === 'checkout') {
      answer.checkoutUrl = result.checkoutUrl;
      // The central login cannot use the status route (Firebase ID tokens
      // only), so it gets no id it could not use.
      if (!isCentralLoginActor(req.actor)) answer.paymentId = result.paymentId;
    }
    res.status(200).json(answer);
  }));
  app.get(PAYMENT_STATUS_PATHS, requestId, noStore, webAppOnly, asyncRoute(async (req, res) => {
    const { key, paymentId } = paymentRefOf(req);
    const result = await getCardPaymentStatus({ repository, cardPayments, policy: policy(), actor: req.actor, key, paymentId });
    if (!result.ok) throw paymentNotFound();
    res.status(200).json(result.view);
  }));
  app.post(PAYMENT_CANCEL_PATHS, requestId, noStore, webAppOnly, asyncRoute(async (req, res) => {
    const { key, paymentId } = paymentRefOf(req);
    const result = await cancelCardPayment({ repository, cardPayments, policy: policy(), actor: req.actor, key, paymentId });
    if (!result.ok) throw paymentNotFound();
    logger.info('Card payment cancel answered', { requestId: req.requestId, uid: loggableUid(req.actor.uid), key, paymentId, status: result.view.status });
    res.status(200).json(result.view);
  }));
}
module.exports = { registerArrivalPaymentRoutes, PAYMENT_PATHS, PAYMENT_STATUS_PATHS, PAYMENT_CANCEL_PATHS };
