'use strict';

const { STORED_DATE_TIME } = require('../airstat/zurichTime');

// The movements of a month on the Admin SDK database, which the database
// rules do not restrict, so the reports keep working once clients can no
// longer read /departures and /arrivals. `db` returns the database
// (getDatabase in production); required, so this file loads no package.
const NODES = Object.freeze({ departures: '/departures', arrivals: '/arrivals' });

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

const isStoredDateTime = value => typeof value === 'string' && STORED_DATE_TIME.test(value);

// Both bounds in the stored dateTime format, which compares as text.
const isRange = range => isPlainObject(range)
  && isStoredDateTime(range.startAt)
  && isStoredDateTime(range.endAt)
  && range.startAt <= range.endAt;

function createRtdbReportMovementStore({ db } = {}) {
  if (typeof db !== 'function') {
    throw new TypeError('db must be a function that returns the database');
  }
  return {
    // [{key, value}] of every movement of the node whose dateTime lies in
    // the inclusive range, in query order (dateTime, then key). The path
    // comes only from NODES; an unknown type or a malformed range rejects
    // without reading.
    async loadMovementsOfMonth(type, range) {
      const path = typeof type === 'string' && Object.prototype.hasOwnProperty.call(NODES, type)
        ? NODES[type]
        : null;
      if (!path) {
        throw new TypeError('Unknown movement type');
      }
      if (!isRange(range)) {
        throw new TypeError('Invalid range');
      }
      const snapshot = await db().ref(path).orderByChild('dateTime')
        .startAt(range.startAt).endAt(range.endAt).once('value');
      // val() of a query is an object in key order and would lose the query
      // order; forEach stops at a truthy return, so the callback has a block
      // body.
      const entries = [];
      snapshot.forEach(child => {
        entries.push({ key: child.key, value: child.val() });
      });
      return entries;
    },
  };
}

module.exports = { createRtdbReportMovementStore };
