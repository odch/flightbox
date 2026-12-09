'use strict';

const { onSchedule } = require('firebase-functions/v2/scheduler');
const { getDatabase } = require('firebase-admin/database');
const logger = require('firebase-functions/logger');
const { loadProjectConfig } = require('../projectConfig');
const { getDetectionConfig } = require('./config');
const { recomputeDay, loadAddressMemory } = require('./recompute');
const { ognPurgeHints } = require('./match');
const { addDays, localDateOfMs, isPlainObject, compact, effectiveRetentionDays, DAY_MS } = require('./model');

/**
 * Pure. Which days to delete and which to purge of OGN detections.
 * Days are kept while date > cutoff; the movement retention of the tenant
 * (/settings/movementRetentionDays) shortens it, so no detection day
 * outlives the anonymization of the movements it was matched against.
 */
function cleanupPlan({ today, retentionDays, movementRetentionDays, ognRetentionDays, dayKeys = [], ognDayKeys = [] }) {
  const effectiveRetention = effectiveRetentionDays(retentionDays, movementRetentionDays);
  const cutoff = addDays(today, -effectiveRetention);
  const ognCutoff = addDays(today, -ognRetentionDays);
  const deleteDays = [...new Set([...dayKeys, ...ognDayKeys].filter(date => date <= cutoff))].sort();
  const purgeOgn = [...new Set(ognDayKeys)].filter(date => date > cutoff && date <= ognCutoff).sort();
  return { cutoff, ognCutoff, effectiveRetention, deleteDays, purgeOgn };
}

/**
 * Pure. OGN detections to purge; those in an open clarification are kept
 * until it is closed (the operator needs registration and address).
 */
function ognPurgeIds(detections) {
  const purge = [];
  const keep = [];
  Object.entries(isPlainObject(detections) ? detections : {}).forEach(([id, d]) => {
    if (!isPlainObject(d) || d.source !== 'ogn') {
      return;
    }
    if (isPlainObject(d.review) && d.review.status === 'in_clarification') {
      keep.push(id);
    } else {
      purge.push(id);
    }
  });
  return { purge, keep };
}

const keysOf = snapshot => {
  const keys = [];
  snapshot.forEach(child => {
    keys.push(child.key);
  });
  return keys;
};

async function purgeHints(db, dayPath, purgeIds, cfg) {
  const detections = (await db.ref(`${dayPath}/detections`).once('value')).val();
  if (!isPlainObject(detections)) {
    return {};
  }
  const sources = (await db.ref(`${dayPath}/sources`).once('value')).val();
  const addressMemory = await loadAddressMemory(db, detections);
  return ognPurgeHints({ detections, sources, addressMemory, cfg, purgeIds });
}

async function runCleanup(db, projectConfig, now) {
  const cfg = getDetectionConfig(projectConfig);
  if (!cfg) {
    return null;
  }
  const root = '/movementDetections';
  const today = localDateOfMs(now);
  const movementRetentionDays = (await db.ref('/settings/movementRetentionDays').once('value')).val();
  const planned = cleanupPlan({
    today,
    retentionDays: cfg.retentionDays,
    movementRetentionDays,
    ognRetentionDays: cfg.ognRetentionDays,
  });

  const oldDays = keysOf(await db.ref(`${root}/days`).orderByKey().endAt(planned.cutoff).once('value'));
  const ognDays = keysOf(await db.ref(`${root}/ognDays`).once('value'));
  const plan = cleanupPlan({
    today,
    retentionDays: cfg.retentionDays,
    movementRetentionDays,
    ognRetentionDays: cfg.ognRetentionDays,
    dayKeys: oldDays,
    ognDayKeys: ognDays,
  });

  if (plan.deleteDays.length > 0) {
    const updates = {};
    plan.deleteDays.forEach(date => {
      updates[`days/${date}`] = null;
      updates[`ognDays/${date}`] = null;
    });
    await db.ref(root).update(updates);
  }

  const purged = [];
  for (const date of plan.purgeOgn) {
    const detections = (await db.ref(`${root}/days/${date}/detections`).orderByChild('source').equalTo('ogn').once('value')).val();
    const { purge, keep } = ognPurgeIds(detections);
    // match: null in the same update: no OGN-derived data survives in the
    // match even if the recompute fails.
    const updates = { 'sources/ogn/purgedAt': now, match: null };
    purge.forEach(id => {
      updates[`detections/${id}`] = null;
    });
    // Keep the flags the purged OGN members gave their groups (towing,
    // towed, category) on the remaining detections, so that a day matched
    // before the purge stays matched (tow plane rows, expectation).
    if (purge.length > 0) {
      const hints = await purgeHints(db, `${root}/days/${date}`, purge, cfg);
      Object.entries(hints).forEach(([id, hint]) => {
        updates[`sources/ogn/retained/${id}`] = hint;
      });
    }
    await db.ref(`${root}/days/${date}`).update(compact(updates));
    if (keep.length === 0) {
      await db.ref(`${root}/ognDays/${date}`).remove();
    }
    purged.push({ date, purged: purge.length, kept: keep.length });
    await recomputeDay(db, date, projectConfig, { now });
  }

  const addressCutoff = now - cfg.retentionDays * DAY_MS;
  const oldAddresses = keysOf(await db.ref(`${root}/aircraftAddresses`).orderByChild('at').endAt(addressCutoff).once('value'));
  if (oldAddresses.length > 0) {
    await db.ref(`${root}/aircraftAddresses`).update(Object.fromEntries(oldAddresses.map(key => [key, null])));
  }

  return { cutoff: plan.cutoff, deletedDays: plan.deleteDays, purged, deletedAddresses: oldAddresses.length };
}

exports.scheduledCleanupMovementDetections = onSchedule(
  { region: 'europe-west1', schedule: '45 3 * * *', timeZone: 'Europe/Zurich' },
  async () => {
    const result = await runCleanup(getDatabase(), loadProjectConfig(), Date.now());
    if (result) {
      logger.info('Movement detections cleaned up', {
        cutoff: result.cutoff,
        deletedDays: result.deletedDays.length,
        purgedOgnDays: result.purged.length,
        deletedAddresses: result.deletedAddresses,
      });
    }
  },
);

exports.cleanupPlan = cleanupPlan;
exports.ognPurgeIds = ognPurgeIds;
exports.runCleanup = runCleanup;
