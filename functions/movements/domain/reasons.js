'use strict';

// Stable, machine-readable reasons returned by the movement domain. API
// clients may branch on them, so existing values must not change.
const REASONS = Object.freeze({
  // validateMovement: {field, reason}
  REQUIRED: 'required',
  UNKNOWN_FIELD: 'unknown-field',
  INVALID_KEY: 'invalid-key',
  NOT_A_STRING: 'not-a-string',
  NOT_A_NUMBER: 'not-a-number',
  NOT_AN_OBJECT: 'not-an-object',
  EMPTY: 'empty',
  TOO_LONG: 'too-long',
  INVALID_FORMAT: 'invalid-format',
  INVALID_PREFIX: 'invalid-prefix',
  NOT_ALLOWED: 'not-allowed',
  CIRCUITS_NOT_LOCAL: 'circuits-not-local',
  MUST_BE_POSITIVE: 'must-be-positive',
  MUST_NOT_BE_NEGATIVE: 'must-not-be-negative',
  MUST_BE_NEGATIVE: 'must-be-negative',
  // checkAppRules: {field, reason}
  NOT_FOR_AIRCRAFT_CATEGORY: 'not-for-aircraft-category',
  // checkWriteAccess and decideDelete: {code, reason}
  UNAUTHENTICATED: 'unauthenticated',
  NOT_OWNER: 'not-owner',
  MOVEMENT_LOCKED: 'movement-locked',
  NOT_FOUND: 'not-found',
  // decideDelete: the shared guest and kiosk sessions never delete.
  SHARED_SESSION: 'shared-session',
  // decidePaymentRecord and payArrival: {code, reason}
  ALREADY_PAID: 'already-paid',
  NO_PAYMENT_DUE: 'no-payment-due',
  METHOD_NOT_OFFERED: 'method-not-offered',
  CHECKOUT_FAILED: 'checkout-failed',
  // The stored fee is not (yet) the one the server computes.
  FEE_PENDING: 'fee-pending',
  // The server could not compute its fee (a strategy it does not have).
  FEE_NOT_COMPUTABLE: 'fee-not-computable',
});

const CODES = Object.freeze({
  PERMISSION_DENIED: 'permission-denied',
  FAILED_PRECONDITION: 'failed-precondition',
  // decideDelete: none stored, or none the caller may see.
  NOT_FOUND: 'not-found',
  // decidePaymentRecord: a method the caller is not offered.
  INVALID_ARGUMENT: 'invalid-argument',
});

module.exports = { REASONS, CODES };
