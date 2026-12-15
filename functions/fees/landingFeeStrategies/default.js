'use strict';

// Server-side port of src/util/landingFeeStrategies/default.ts: the fee
// tables of the project config (aerodrome.landingFees and goAroundFees, as
// the app's wizard has them), for aerodromes without a tariff of their own
// (e.g. Lommis). The tables come from the generated server config
// (feeTables, tasks/generateServerConfig.js). Parity with the client:
// src/util/landingFeeStrategies/default.parity.spec.js.

// The first weight band of the flight type's (else the default) table for
// the aircraft origin (else the default) that holds the MTOW. Throws, as the
// client does, when the table has none: never a guessed fee.
const getFee = (feesDefinition, mtow, flightType, aircraftOrigin) => {
  if (feesDefinition === undefined) {
    return undefined;
  }
  const feesForType = feesDefinition[flightType] || feesDefinition.default;
  if (!feesForType) {
    throw new Error(`No fees defined for flight type '${flightType}'`);
  }
  const feesForAircraftOrigin = feesForType[aircraftOrigin] || feesForType.default;
  const mtowRange = feesForAircraftOrigin.find(range =>
    !(range.mtowMin !== undefined && range.mtowMin > mtow)
    && !(range.mtowMax !== undefined && range.mtowMax < mtow));
  if (!mtowRange) {
    throw new Error(`No fees defined for MTOW ${mtow} and flight type '${flightType}'`);
  }
  return { fee: mtowRange.fee, billingProduct: mtowRange.billingProduct };
};

/**
 * The strategy of the tables `{landingFees, goAroundFees}` (either may be
 * absent: no such fee). The fees include VAT where it applies, so the VAT
 * rate is 0.
 */
const tableStrategy = ({ landingFees, goAroundFees }) => ({
  getLandingFee: (mtow, flightType, aircraftOrigin) => getFee(landingFees, mtow, flightType, aircraftOrigin),
  getGoAroundFee: (mtow, flightType, aircraftOrigin) => getFee(goAroundFees, mtow, flightType, aircraftOrigin),
  getVatRate: () => 0,
});

module.exports = { tableStrategy };
