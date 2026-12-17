'use strict';

// What each report receives of a stored movement: a fixed list of fields per
// report, exactly those the report prints or groups by (src/util/
// LandingsReport.ts, InvoicesReport.ts, InvoicesExcelReport.ts). The
// airstat CSV has no view: the server builds it (../airstat). There is no
// field parameter: a field reaches the browser only through these lists.
//
// A view takes an entry of the store, {key, value} with a non-empty key and
// the stored value as is, and answers {key, ...fields} or null (leave the
// entry out). Only own fields holding a string, a boolean or a finite number
// are copied; nested objects only where listed. Absent fields stay absent.

// The landings CSV.
const LANDING_FIELDS = Object.freeze(['immatriculation', 'mtow', 'landingCount']);
// The invoice recipients (PDF and Excel).
const INVOICE_FIELDS = Object.freeze([
  'dateTime', 'immatriculation', 'mtow', 'firstname', 'lastname', 'email', 'flightType', 'feeTotalNet',
  'feeVat', 'feeRoundingDifference', 'feeTotalGross', 'landingFeeTotal',
]);
// The payment methods the invoices report prints.
const INVOICED_METHODS = Object.freeze(['cash', 'checkout', 'invoice']);

const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

const isReportable = value => typeof value === 'string'
  || typeof value === 'boolean'
  || (typeof value === 'number' && Number.isFinite(value));

const isNonEmptyString = value => typeof value === 'string' && value !== '';

// Field names come only from the frozen lists above.
function copyFields(target, source, fields) {
  fields.forEach(field => {
    if (own(source, field) && isReportable(source[field])) {
      target[field] = source[field];
    }
  });
  return target;
}

const hasDateTime = value => own(value, 'dateTime') && typeof value.dateTime === 'string';

// An arrival for the landings CSV, which skips arrivals without a
// registration.
function landingArrivalView({ key, value }) {
  if (!isPlainObject(value) || !own(value, 'immatriculation') || !isNonEmptyString(value.immatriculation)) {
    return null;
  }
  return copyFields({ key }, value, LANDING_FIELDS);
}

// The method of an arrival the invoices report prints, or null: paid (not
// pending) in cash, by checkout, or by invoice to a named recipient.
function invoicedMethodOf(value) {
  if (!own(value, 'paymentMethod') || !isPlainObject(value.paymentMethod)) {
    return null;
  }
  const paymentMethod = value.paymentMethod;
  if (paymentMethod.status === 'pending' || !own(paymentMethod, 'method')) {
    return null;
  }
  const { method } = paymentMethod;
  if (!INVOICED_METHODS.includes(method)) {
    return null;
  }
  if (method === 'invoice'
    && !(own(paymentMethod, 'invoiceRecipientName') && isNonEmptyString(paymentMethod.invoiceRecipientName))) {
    return null;
  }
  return method;
}

// An arrival for the invoice recipients. The selection happens here, so the
// personal data of arrivals the report never prints (unpaid, pending, paid
// by card) is not sent.
function invoiceArrivalView({ key, value }) {
  if (!isPlainObject(value) || !hasDateTime(value)) {
    return null;
  }
  const method = invoicedMethodOf(value);
  if (method === null) {
    return null;
  }
  const entry = copyFields({ key }, value, INVOICE_FIELDS);
  entry.paymentMethod = method === 'invoice'
    ? { method, invoiceRecipientName: value.paymentMethod.invoiceRecipientName }
    : { method };
  return entry;
}

module.exports = {
  LANDING_FIELDS,
  INVOICE_FIELDS,
  INVOICED_METHODS,
  landingArrivalView,
  invoiceArrivalView,
};
