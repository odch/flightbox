'use strict';

// Server-side port of src/util/landingFeeStrategies/lszo.ts
// (Luzern-Beromünster). The client keeps its copy for live display in the
// wizard; this is the authoritative version. Parity with the client over a
// grid of inputs: src/util/landingFeeStrategies/lszo.parity.spec.js.
const data = require('./lszo_data.json');
const { getMtowFee } = require('./utils');
const { isHelicopter } = require('../../aircraftCategories');

// AircraftOrigin values (see functions/fees/index.js / src landingFees.ts).
const CLUB = 'club';
const HOME_BASE = 'homeBase';

const VAT_RATE = 8.1;

const isHomebaseOrigin = (aircraftOrigin) => aircraftOrigin === HOME_BASE || aircraftOrigin === CLUB;

const getFee = (mtow, flightType, aircraftOrigin, aircraftCategory) => {
  if (isHelicopter(aircraftCategory)) {
    return getMtowFee(data.fees.helicopter, mtow);
  }
  if (flightType === 'instruction') {
    return isHomebaseOrigin(aircraftOrigin) ? data.fees.instruction_homebase : data.fees.instruction_external;
  }
  return getMtowFee(data.fees.plane, mtow);
};

const getLandingFee = (mtow, flightType, aircraftOrigin, aircraftCategory) => {
  const fee = getFee(mtow, flightType, aircraftOrigin, aircraftCategory);
  return fee ? { fee } : undefined;
};

const getGoAroundFee = () => undefined;

// Instruction with a club or home-base aircraft is exempt from VAT.
const getVatRate = (flightType, aircraftOrigin) =>
  (isHomebaseOrigin(aircraftOrigin) && flightType === 'instruction' ? 0 : VAT_RATE);

module.exports = { getLandingFee, getGoAroundFee, getVatRate };
