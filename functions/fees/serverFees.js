'use strict';

// The fee the server computes for an arrival, where it owns the fees: a
// landing fee strategy is set in /settings/landingFeesStrategy (per
// environment, in the console). The fee function (computeArrivalFees.js)
// writes it back after every write of an arrival; the payment API and the
// completion of a card payment (updateArrivalPaymentStatus.js) compare the
// stored fee with it, because clients can still write the stored fee.
//
// MTOW and category come from the aircraft registry when the registration
// is known there, otherwise from the pilot's values (flagged 'manual'); the
// club and home-base aircraft of the aerodrome get their origin.

const { computeFees, getAircraftOrigin } = require('./index');
const { loadProjectConfig } = require('../projectConfig');

// Characters a database key cannot hold: such a registration is in no
// registry entry, and must never become part of a path.
const INVALID_KEY_CHARS = /[.#$[\]/]/;

// Aircraft registry keys are stored without a dash and upper-cased (see
// updateAircraftList), so normalize before the registry lookup: a cosmetic
// variant must not dodge the registry override.
const normalizeRegistration = (immatriculation) =>
  String(immatriculation || '').replace(/[-\s]/g, '').toUpperCase();

async function readValue(db, path) {
  return (await db.ref(path).once('value')).val();
}

/** Whether a stored strategy value makes the server compute the fees. */
const isFeeStrategy = strategy => typeof strategy === 'string' && strategy !== '';

/** The landing fee strategy of the project, or null where none is set. */
async function readFeeStrategy(db) {
  const strategy = await readValue(db, '/settings/landingFeesStrategy');
  return isFeeStrategy(strategy) ? strategy : null;
}

/**
 * The fees the server computes for `arrival`: null where no strategy is
 * set, else {aircraftDataSource, fees} (fees as computeFees answers them,
 * {} when a fee-determining input is missing). Throws when the strategy
 * cannot be computed here (unknown, or `default` without fee tables).
 */
async function computeServerFees(arrival, db, { loadConfig = loadProjectConfig } = {}) {
  const strategy = await readFeeStrategy(db);
  if (strategy === null) {
    return null;
  }

  // The record's own mtow/aircraftCategory are never rewritten; the
  // registry's values only price the fee.
  const reg = normalizeRegistration(arrival.immatriculation);
  let mtow = arrival.mtow;
  let aircraftCategory = arrival.aircraftCategory;
  let aircraftDataSource = 'manual';
  if (reg && !INVALID_KEY_CHARS.test(reg)) {
    const registryEntry = await readValue(db, `/aircrafts/${reg}`);
    if (registryEntry) {
      if (typeof registryEntry.mtow === 'number') {
        mtow = registryEntry.mtow;
      }
      if (registryEntry.category) {
        aircraftCategory = registryEntry.category;
      }
      aircraftDataSource = 'registry';
    }
  }

  const [club, homeBase] = await Promise.all([
    readValue(db, '/settings/aircrafts/club').then(value => value || {}),
    readValue(db, '/settings/aircrafts/homeBase').then(value => value || {}),
  ]);
  const aircraftOrigin = getAircraftOrigin(arrival.immatriculation, { club, homeBase });

  const fees = computeFees({
    strategy,
    feeTables: loadConfig().feeTables,
    mtow,
    flightType: arrival.flightType,
    aircraftOrigin,
    aircraftCategory,
    landingCount: arrival.landingCount || 0,
    goAroundCount: arrival.goAroundCount || 0,
  });
  return { aircraftDataSource, fees };
}

/**
 * The gross fee the server computes for `arrival`: undefined where no
 * strategy is set (the stored fee is the only one), null where it computes
 * none (an input is missing), else the amount in francs. Throws as
 * computeServerFees does.
 */
async function expectedFeeTotalGross(arrival, db, options) {
  const computed = await computeServerFees(arrival, db, options);
  if (computed === null) {
    return undefined;
  }
  const fee = computed.fees.feeTotalGross;
  return typeof fee === 'number' && Number.isFinite(fee) ? fee : null;
}

module.exports = {
  computeServerFees, expectedFeeTotalGross, readFeeStrategy, isFeeStrategy, normalizeRegistration,
};
