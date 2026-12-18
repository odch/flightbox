'use strict';

const { onValueWritten } = require('firebase-functions/v2/database');
const { logger } = require('firebase-functions/v2');
const { defineString } = require('firebase-functions/params');
const { getDatabase } = require('firebase-admin/database');
const { computeServerFees, readFeeStrategy, normalizeRegistration } = require('./serverFees');
const { loadProjectConfig } = require('../projectConfig');

const RTDB_INSTANCE = defineString('RTDB_INSTANCE');
const RTDB_REGION = defineString('RTDB_REGION', { default: 'europe-west1' });

const instanceOpt = `{{ params.${RTDB_INSTANCE.name} }}`;
const regionOpt = `{{ params.${RTDB_REGION.name} }}`;

// Fee fields the server owns. On every recompute they are set to the computed
// value or cleared (null) so a stale field can never linger.
const FEE_FIELDS = [
  'landingFeeSingle', 'landingFeeCode', 'landingFeeTotal',
  'goAroundFeeSingle', 'goAroundFeeCode', 'goAroundFeeTotal',
  'feeTotalNet', 'feeVat', 'feeRoundingDifference', 'feeTotalGross',
];

/**
 * A pilot may only bill an invoice recipient they are authorized for — one
 * whose configured `emails` include the arrival author's authenticated e-mail.
 * The client only offers authorized recipients, but a direct database writer
 * could name any recipient and misattribute the bill (SEC-03). On the trusted
 * write path, clear an invoice recipient the author is not authorized for.
 *
 * `settings/invoiceRecipients` is an array of `{ name, emails }`, which the
 * security rules cannot search — hence this server-side check.
 */
async function authorizeInvoiceRecipient(after, arrival, db) {
  const pm = arrival.paymentMethod;
  if (!pm || pm.method !== 'invoice' || !pm.invoiceRecipientName) {
    return;
  }

  const authEmail = arrival.createdBy;
  const raw = (await db.ref('/settings/invoiceRecipients').once('value')).val();
  const recipients = Array.isArray(raw) ? raw : Object.values(raw || {});
  const authorized = authEmail
    ? recipients
        .filter(r => r && Array.isArray(r.emails) && r.emails.includes(authEmail))
        .map(r => r.name)
    : [];

  if (!authorized.includes(pm.invoiceRecipientName)) {
    await after.ref.child('paymentMethod/invoiceRecipientName').remove();
    logger.warn(`Cleared unauthorized invoiceRecipientName on arrival ${after.ref.key}`);
  }
}

/**
 * Recompute the authoritative fee for an arrival and write it back.
 *
 * Gated per project by `/settings/landingFeesStrategy`: absent → no-op (the
 * project is not on server-owned fees). Only strategies ported into
 * functions/fees are honoured, `default` with the fee tables of the project
 * config (`feeTables`); an unrecognised strategy, or `default` without a
 * landing fee table, fails closed (logs, writes nothing). The computation
 * itself is serverFees.js, shared with the payment of the fee.
 */
async function recomputeArrivalFees(event, { loadConfig = loadProjectConfig } = {}) {
  const after = event.data.after;
  if (!after.exists()) {
    return; // deleted
  }
  const arrival = after.val();
  if (arrival.anonymized) {
    return; // PII stripped by retention job; nothing to price
  }

  const db = getDatabase();

  // Authorize the declared invoice recipient where the server owns the
  // fees (independent of the fee recompute, so the fee change-guard below
  // can never skip it).
  if (await readFeeStrategy(db) !== null) {
    await authorizeInvoiceRecipient(after, arrival, db);
  }

  let computed;
  try {
    computed = await computeServerFees(arrival, db, { loadConfig });
  } catch (e) {
    logger.error(`Fee computation failed for arrival ${after.ref.key}:`, e);
    return; // fail closed — never write a guessed fee
  }
  if (computed === null) {
    return; // project not on server-owned fees
  }
  const { aircraftDataSource, fees } = computed;

  const update = { aircraftDataSource };
  FEE_FIELDS.forEach(field => {
    update[field] = Object.prototype.hasOwnProperty.call(fees, field) ? fees[field] : null;
  });

  // Loop guard: onValueWritten fires again on our own write, so only write when
  // something actually changed.
  const changed = Object.keys(update).some(key => (arrival[key] === undefined ? null : arrival[key]) !== update[key]);
  if (!changed) {
    return;
  }

  await after.ref.update(update);
  logger.info(`Recomputed fees for arrival ${after.ref.key} (source: ${aircraftDataSource}, gross: ${update.feeTotalGross})`);
}

exports.computeArrivalFeesOnWrite = onValueWritten(
  { region: regionOpt, instance: instanceOpt, ref: '/arrivals/{arrivalId}' },
  recomputeArrivalFees
);

exports._test = { recomputeArrivalFees, authorizeInvoiceRecipient, normalizeRegistration, FEE_FIELDS };
