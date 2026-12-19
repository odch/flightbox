'use strict';

// Day store port of the operator check on the Admin SDK: reads parts of
// /movementDetections/days/<date>, never its detections, and writes
// nothing. The date and the row id are checked again here before they go
// into a path; invalid ones throw a TypeError before any read.

const { isValidDate } = require('../model');
const { ROW_ID_RE } = require('../domain/params');

function dayPath(date) {
  if (!isValidDate(date)) {
    throw new TypeError('Not a detection day');
  }
  return `/movementDetections/days/${date}`;
}

function rowPath(date, rowId) {
  const day = dayPath(date);
  if (typeof rowId !== 'string' || !ROW_ID_RE.test(rowId)) {
    throw new TypeError('Not a detection row id');
  }
  return `${day}/match/rows/${rowId}`;
}

/**
 * `db` is an Admin SDK database (or a stand-in with the same ref API).
 * Every load answers the stored value as is (null when absent); the use
 * cases check it.
 */
function createRtdbDetectionDayStore(db) {
  const read = async path => (await db.ref(path).once('value')).val();
  return {
    loadMatch: async date => read(`${dayPath(date)}/match`),
    loadSources: async date => read(`${dayPath(date)}/sources`),
    loadSeq: async date => read(`${dayPath(date)}/match/seq`),
    loadRow: async (date, rowId) => read(rowPath(date, rowId)),
  };
}

module.exports = { createRtdbDetectionDayStore };
