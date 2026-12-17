'use strict';

const { dayRange } = require('../reports/airstat/zurichTime');
const { getDetectionConfig } = require('./config');
const { computeDayMatch } = require('./match');
const { addressKey, compact, isPlainObject } = require('./model');

// The only movement fields matching reads; no pilot data reaches the match.
const MOVEMENT_FIELDS = ['dateTime', 'immatriculation', 'runway', 'landingCount', 'goAroundCount', 'flightType',
  'aircraftType', 'anonymized'];

async function loadMovements(db, type, range) {
  const snapshot = await db.ref(`/${type}s`).orderByChild('dateTime').startAt(range.startAt).endAt(range.endAt)
    .once('value');
  const movements = [];
  snapshot.forEach(child => {
    const value = child.val();
    if (!isPlainObject(value)) {
      return;
    }
    const movement = { type, key: child.key };
    const routeField = type === 'departure' ? 'departureRoute' : 'arrivalRoute';
    [...MOVEMENT_FIELDS, routeField].forEach(field => {
      if (value[field] !== undefined && value[field] !== null) {
        movement[field] = value[field];
      }
    });
    movements.push(movement);
  });
  return movements;
}

// The address memory of the detections without registration (individual
// reads, deduplicated).
async function loadAddressMemory(db, detections) {
  const memoryKeys = [...new Set(Object.values(isPlainObject(detections) ? detections : {})
    .filter(d => isPlainObject(d) && !d.registration && d.addressType && d.address)
    .map(d => addressKey(d.addressType, d.address)))];
  const addressMemory = {};
  for (const key of memoryKeys) {
    const value = (await db.ref(`/movementDetections/aircraftAddresses/${key}`).once('value')).val();
    if (isPlainObject(value)) {
      addressMemory[key] = value;
    }
  }
  return addressMemory;
}

// Global sequence of recomputes: taken before anything is read.
const SEQ_PATH = '/movementDetections/recomputeSeq';

async function nextSeq(db) {
  const result = await db.ref(SEQ_PATH).transaction(current => (Number.isInteger(current) ? current : 0) + 1);
  return result.snapshot.val();
}

/**
 * Recomputes /movementDetections/days/<date>/match from the stored
 * detections and the Flightbox movements of that local day. `db` is a
 * database instance. Never creates a day: without ingest metadata
 * (`sources`) nothing is written. Returns the match result or null.
 *
 * Concurrent recomputes (triggers, actions, ingests, cleanup) may finish in
 * another order than they read. Each one takes a sequence number before it
 * reads and writes the match only if no recompute with a higher number has
 * written it: that one started later, so it also read later.
 */
async function recomputeDay(db, date, projectConfig, { now = Date.now() } = {}) {
  const cfg = getDetectionConfig(projectConfig);
  if (!cfg) {
    return null;
  }
  const sources = (await db.ref(`/movementDetections/days/${date}/sources`).once('value')).val();
  if (!isPlainObject(sources)) {
    return null;
  }
  const seq = await nextSeq(db);
  const day = (await db.ref(`/movementDetections/days/${date}`).once('value')).val();
  if (!isPlainObject(day) || !isPlainObject(day.sources)) {
    return null;
  }
  const detections = isPlainObject(day.detections) ? day.detections : {};

  const range = dayRange(date);
  const movements = [
    ...await loadMovements(db, 'departure', range),
    ...await loadMovements(db, 'arrival', range),
  ];

  const addressMemory = await loadAddressMemory(db, detections);

  const result = computeDayMatch({
    date,
    detections,
    sources: day.sources,
    movements,
    addressMemory,
    cfg,
    icao: projectConfig.aerodrome.ICAO,
  });
  const value = compact({ ...result, computedAt: now, seq });
  await db.ref(`/movementDetections/days/${date}/match`).transaction(current => {
    if (isPlainObject(current) && Number.isInteger(current.seq) && current.seq > seq) {
      return undefined; // a newer recompute has written already
    }
    return value;
  });
  return result;
}

module.exports = { recomputeDay, loadAddressMemory, MOVEMENT_FIELDS, SEQ_PATH };
