'use strict';

// Authoritative, server-side fee computation. Mirrors src/util/landingFees.ts
// (orchestration + rounding) and the per-project strategies. Parity with the
// client is enforced by fees.spec.js. Only strategies ported here can be used
// server-side; a project whose strategy is not present must not be switched to
// server-owned fees.
const lspl = require('./landingFeeStrategies/lspl');
const lsze = require('./landingFeeStrategies/lsze');
const lszm = require('./landingFeeStrategies/lszm');
const lszo = require('./landingFeeStrategies/lszo');
const { tableStrategy } = require('./landingFeeStrategies/default');

const AircraftOrigin = Object.freeze({
  CLUB: 'club',
  HOME_BASE: 'homeBase',
  OTHER: 'other',
});

const strategies = {
  lspl,
  lsze,
  lszm,
  lszo,
};

// The app's tariff where the project names none: the fee tables of the
// project config (src/util/landingFeeStrategies/default.ts).
const DEFAULT_STRATEGY = 'default';

const FEE_NOT_COMPUTABLE = 'fee-not-computable';

/**
 * The fee of this arrival cannot be computed here: the strategy is not
 * available server-side (unknown, or `default` without a landing fee
 * table), or its tariff does not cover the arrival's inputs. It does not
 * go away by trying again, unlike a failing read of the database.
 */
class FeeNotComputableError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'FeeNotComputableError';
    this.code = FEE_NOT_COMPUTABLE;
  }
}

const isFeeNotComputable = error => error instanceof FeeNotComputableError;

// The strategies throw plain errors where their tariff has no fee.
const priced = (compute) => {
  try {
    return compute();
  } catch (error) {
    throw new FeeNotComputableError(error.message, { cause: error });
  }
};

const roundToFiveCents = (val) => Math.round(val * 20) / 20;
const roundToOneCent = (val) => Math.round(val * 100) / 100;

/**
 * The strategy of that name; `default` from the project's fee tables
 * (`feeTables`, the generated server config's), only where it has a
 * landing fee table. Undefined for any other name.
 */
const getStrategy = (name, feeTables) => {
  if (name === DEFAULT_STRATEGY) {
    return feeTables && feeTables.landingFees ? tableStrategy(feeTables) : undefined;
  }
  return Object.prototype.hasOwnProperty.call(strategies, name) ? strategies[name] : undefined;
};

// Mirrors src getAircraftOrigin: club/home-base from settings, otherwise OTHER.
// An unknown/absent registration yields OTHER (no discount), so a faked
// registration can only ever cost more.
const getAircraftOrigin = (immatriculation, aircraftSettings) => {
  if (!immatriculation) {
    return undefined;
  }
  const settings = aircraftSettings || {};
  const club = settings.club || {};
  const homeBase = settings.homeBase || {};
  if (club[immatriculation] === true) {
    return AircraftOrigin.CLUB;
  }
  if (homeBase[immatriculation] === true) {
    return AircraftOrigin.HOME_BASE;
  }
  return AircraftOrigin.OTHER;
};

/**
 * Compute the full set of fee fields for a movement. Returns the same field
 * shape the client writes today (landingFee*, goAroundFee*, feeTotal*), or an
 * empty object when the fee-determining inputs are incomplete. `feeTables`:
 * the project's fee tables, for the strategy `default`.
 *
 * @throws FeeNotComputableError if the named strategy is not available
 * server-side or its tariff has no fee for these inputs.
 */
const computeFees = ({
  strategy,
  feeTables,
  mtow,
  flightType,
  aircraftOrigin,
  aircraftCategory,
  landingCount = 0,
  goAroundCount = 0,
}) => {
  const strat = getStrategy(strategy, feeTables);
  if (!strat) {
    throw new FeeNotComputableError(`Unknown landing-fee strategy '${strategy}'`);
  }

  // Match the client: no fee unless every fee-determining input is present.
  if (!mtow || !flightType || !aircraftOrigin || !aircraftCategory) {
    return {};
  }

  const result = {};
  let landingFeeTotal = 0;
  let goAroundFeeTotal = 0;

  const landing = priced(() => strat.getLandingFee(mtow, flightType, aircraftOrigin, aircraftCategory));
  if (landing) {
    result.landingFeeSingle = landing.fee;
    if (landing.billingProduct !== undefined) {
      result.landingFeeCode = landing.billingProduct;
    }
    landingFeeTotal = landing.fee * landingCount;
    result.landingFeeTotal = landingFeeTotal;
  }

  const goAround = priced(() => strat.getGoAroundFee(mtow, flightType, aircraftOrigin, aircraftCategory));
  if (goAround) {
    result.goAroundFeeSingle = goAround.fee;
    if (goAround.billingProduct !== undefined) {
      result.goAroundFeeCode = goAround.billingProduct;
    }
    goAroundFeeTotal = goAround.fee * goAroundCount;
    result.goAroundFeeTotal = goAroundFeeTotal;
  }

  const totalNet = landingFeeTotal + goAroundFeeTotal;
  const taxRate = priced(() => strat.getVatRate(flightType, aircraftOrigin, aircraftCategory));
  const vat = roundToOneCent(totalNet * (taxRate / 100));
  const totalGross = totalNet + vat;
  const totalGrossRounded = roundToFiveCents(totalGross);
  const roundingDifference = roundToOneCent(totalGrossRounded - totalGross);

  result.feeTotalNet = totalNet;
  result.feeVat = vat;
  result.feeRoundingDifference = roundingDifference;
  result.feeTotalGross = totalGrossRounded;

  return result;
};

module.exports = {
  AircraftOrigin,
  FeeNotComputableError,
  isFeeNotComputable,
  strategies,
  getStrategy,
  getAircraftOrigin,
  computeFees,
  roundToFiveCents,
  roundToOneCent,
};
