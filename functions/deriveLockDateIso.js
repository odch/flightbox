'use strict';

const { onValueWritten } = require('firebase-functions/v2/database');
const { logger } = require('firebase-functions/v2');
const { defineString } = require('firebase-functions/params');
const { getDatabase } = require('firebase-admin/database');

const RTDB_INSTANCE = defineString('RTDB_INSTANCE');
const RTDB_REGION = defineString('RTDB_REGION', { default: 'europe-west1' });

const instanceOpt = `{{ params.${RTDB_INSTANCE.name} }}`;
const regionOpt = `{{ params.${RTDB_REGION.name} }}`;

const ONE_DAY_MS = 1000 * 60 * 60 * 24;

/**
 * Derive `settings/lockDateIso`, the movement lock threshold as an ISO
 * string, from `settings/lockDate`, for the domain's lock on `dateTime`
 * (movements/domain/checkWriteAccess.js for writes, decideDelete.js for
 * deletes).
 *
 * A movement is locked when its instant is on/before `settings/lockDate` (plus
 * the existing one-day grace). With the ISO threshold the lock compares the
 * `dateTime` a movement actually stores, not a timestamp nothing ties to it,
 * so no write can backdate a record into a frozen period. It began as the
 * threshold of a database rule, which could compare only strings; since PR
 * I3c the rules lock every client out and the domain reads it. Derived here
 * server-side (trustworthy, always in sync with lockDate).
 *
 * Gated by `/settings/lockOnDateTime`: absent → no-op, so the derived field is
 * only ever written on projects that opt in (the lspl pilot). ISO-UTC strings of
 * fixed width sort lexicographically = chronologically, matching the `dateTime`
 * regex, so the comparison is exact.
 */
async function deriveLockDateIso(event) {
  const db = getDatabase();

  const enabled = (await db.ref('/settings/lockOnDateTime').once('value')).val();
  if (enabled !== true) {
    return; // project not on dateTime-based locking
  }

  const after = event.data.after;
  const isoRef = db.ref('/settings/lockDateIso');
  const current = (await isoRef.once('value')).val();

  if (!after.exists()) {
    // lockDate cleared -> clear the mirror so no stale threshold lingers.
    if (current !== null) {
      await isoRef.set(null);
      logger.info('Cleared settings/lockDateIso (lockDate removed)');
    }
    return;
  }

  const lockDate = after.val();
  if (typeof lockDate !== 'number') {
    logger.warn(`settings/lockDate is ${typeof lockDate}, not a number; not deriving lockDateIso`);
    return;
  }

  const iso = new Date(lockDate + ONE_DAY_MS).toISOString();
  if (current === iso) {
    return; // already in sync
  }

  await isoRef.set(iso);
  logger.info(`Derived settings/lockDateIso=${iso} from lockDate=${lockDate}`);
}

exports.deriveLockDateIsoOnWrite = onValueWritten(
  { region: regionOpt, instance: instanceOpt, ref: '/settings/lockDate' },
  deriveLockDateIso
);

exports._test = { deriveLockDateIso, ONE_DAY_MS };
