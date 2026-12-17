'use strict';

const { onValueWritten } = require('firebase-functions/v2/database');
const { defineString } = require('firebase-functions/params');
const { getDatabase } = require('firebase-admin/database');
const { loadProjectConfig } = require('../projectConfig');
const { isoUtcToLocal, isStoredDateTime } = require('../reports/airstat/zurichTime');
const { getDetectionConfig } = require('./config');
const { recomputeDay } = require('./recompute');

const RTDB_INSTANCE = defineString('RTDB_INSTANCE');
const RTDB_REGION = defineString('RTDB_REGION', { default: 'europe-west1' });

const instanceOpt = `{{ params.${RTDB_INSTANCE.name} }}`;
const regionOpt = `{{ params.${RTDB_REGION.name} }}`;

// Fields the match depends on. Write-backs of other triggers (fees,
// location enrichment, payment status) change none of them.
const RELEVANT = ['dateTime', 'immatriculation', 'runway', 'departureRoute', 'arrivalRoute', 'landingCount',
  'goAroundCount', 'flightType', 'aircraftType', 'anonymized'];

const isRelevantChange = (before, after) => !before || !after || RELEVANT.some(key => before[key] !== after[key]);

// The local dates of the movement before and after the write.
function affectedDates(before, after) {
  const dates = [before, after]
    .filter(Boolean)
    .map(movement => (isStoredDateTime(movement.dateTime) ? isoUtcToLocal(movement.dateTime).date : null))
    .filter(Boolean);
  return [...new Set(dates)];
}

/**
 * Recomputes the detection match of the local date(s) a departure/arrival
 * write touches, for days that have detections (never creates a day).
 */
async function handleMovementWrite(change, type, { db, loadConfig = loadProjectConfig, now = Date.now } = {}) {
  const projectConfig = loadConfig();
  if (!getDetectionConfig(projectConfig)) {
    return;
  }
  const database = db || getDatabase();
  const before = change.before && change.before.exists() ? change.before.val() : null;
  const after = change.after && change.after.exists() ? change.after.val() : null;
  // Anonymization is a retention action: the frozen match of the day stays.
  if (after && after.anonymized === true) {
    return;
  }
  if (before && after && !isRelevantChange(before, after)) {
    return;
  }
  for (const date of affectedDates(before, after)) {
    const sources = await database.ref(`/movementDetections/days/${date}/sources`).once('value');
    if (sources.exists()) {
      await recomputeDay(database, date, projectConfig, { now: now() });
    }
  }
}

exports.movementDetectionsOnDepartureWrite = onValueWritten(
  { region: regionOpt, instance: instanceOpt, ref: '/departures/{movementId}' },
  event => handleMovementWrite(event.data, 'departure'),
);

exports.movementDetectionsOnArrivalWrite = onValueWritten(
  { region: regionOpt, instance: instanceOpt, ref: '/arrivals/{movementId}' },
  event => handleMovementWrite(event.data, 'arrival'),
);

exports.RELEVANT = RELEVANT;
exports.isRelevantChange = isRelevantChange;
exports.affectedDates = affectedDates;
exports.handleMovementWrite = handleMovementWrite;
