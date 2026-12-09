'use strict';

// Builds the PUT /v1/movement-detections/<date>/<source> body (spec §5.2).
// The server validates every field again; the builder only whitelists keys
// per source and drops undefined/null values so the payload has no nulls.

const MAX_REGISTRATION_LENGTH = 20;
const MAX_AIRCRAFT_TYPE_LENGTH = 40;
// The server rejects the whole request for a minAglFt outside this range.
const MIN_AGL_LIMIT_FT = 2000;

const isValidMinAgl = value => Number.isInteger(value) && Math.abs(value) <= MIN_AGL_LIMIT_FT;

// Same behaviour as functions/movementDetections/model.js: upper case,
// letters and digits only ('HB-XYZ' -> 'HBXYZ'). Returns '' when unknown.
function normalizeRegistration(value) {
  if (typeof value !== 'string') {
    return '';
  }
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

const COMMON_KEYS = ['kind', 'time', 'address', 'addressType', 'registration', 'aircraftType', 'category'];
const SOURCE_KEYS = {
  adsb: [...COMMON_KEYS, 'runway', 'headingDeg', 'sector', 'bearingDeg', 'minAglFt'],
  ogn: [...COMMON_KEYS, 'towed', 'towing', 'runway', 'headingDeg', 'minAglFt'],
};

const COVERAGE_KEYS = {
  adsb: ['kind', 'utcDay', 'complete', 'scannedTraces', 'aircraft'],
  ogn: ['kind', 'fetchedAt', 'complete', 'flights', 'devicesDropped'],
};

function pick(obj, keys) {
  const result = {};
  for (const key of keys) {
    if (obj[key] !== undefined && obj[key] !== null) {
      result[key] = obj[key];
    }
  }
  return result;
}

function cleanDetection(source, detection) {
  const result = pick(detection, SOURCE_KEYS[source]);
  if (result.kind !== 'touch_and_go' || !isValidMinAgl(result.minAglFt)) {
    delete result.minAglFt;
  }
  const registration = normalizeRegistration(result.registration);
  if (registration === '' || registration.length > MAX_REGISTRATION_LENGTH) {
    delete result.registration;
  } else {
    result.registration = registration;
  }
  if (typeof result.aircraftType === 'string') {
    const type = result.aircraftType.trim().slice(0, MAX_AIRCRAFT_TYPE_LENGTH);
    if (type === '') {
      delete result.aircraftType;
    } else {
      result.aircraftType = type;
    }
  } else {
    delete result.aircraftType;
  }
  return result;
}

const KIND_CODES = { takeoff: 'T', landing: 'L', touch_and_go: 'G' };

const compareStrings = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Deterministic order (time, kind code, address), as the server sorts the
// items before it assigns id collision suffixes.
function compareDetections(a, b) {
  return a.time - b.time
    || compareStrings(KIND_CODES[a.kind], KIND_CODES[b.kind])
    || compareStrings(a.address, b.address);
}

function buildPayload({ icao, date, source, coverage, detections }) {
  if (!SOURCE_KEYS[source]) {
    throw new Error(`unknown source: ${source}`);
  }
  return {
    schemaVersion: 1,
    aerodrome: icao,
    date,
    source,
    coverage: pick(coverage, COVERAGE_KEYS[source]),
    detections: detections.map(d => cleanDetection(source, d)).sort(compareDetections),
  };
}

module.exports = {
  normalizeRegistration,
  buildPayload,
  compareDetections,
};
