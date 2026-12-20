'use strict';

const { onValueWritten } = require('firebase-functions/v2/database');
const { logger } = require('firebase-functions/v2');
const { defineString } = require('firebase-functions/params');
const { getDatabase } = require('firebase-admin/database');
const { computeServerFees, normalizeRegistration } = require('./serverFees');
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

// No check of the invoice recipient here: only the payment API records a
// payment method (the movement API refuses it to every client, which
// cannot write the database at all), and it bills only recipients listed for the payer's own
// proven address, who may be an admin paying a pilot's arrival. A check
// against the arrival's author would strip such a recipient after the API
// confirmed it, and nobody would be billed.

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

  let computed;
  try {
    computed = await computeServerFees(arrival, getDatabase(), { loadConfig });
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

exports._test = { recomputeArrivalFees, normalizeRegistration, FEE_FIELDS };
