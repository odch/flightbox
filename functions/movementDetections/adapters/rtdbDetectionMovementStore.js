'use strict';

// Movement store port of the operator check on the Admin SDK: the queries
// of /departures and /arrivals behind the pilot hints and the link
// candidates (indexes immatriculation and dateTime). Reads only. The type,
// the registration and the window are checked again here; invalid ones
// throw a TypeError before any query.

const { isStoredDateTime } = require('../../reports/airstat/zurichTime');
const { isPlainObject } = require('../model');
const { RECENT_LIMIT } = require('../domain/pilotHints');

const PATHS = Object.freeze({ departure: '/departures', arrival: '/arrivals' });

// As match.js stores it on a row: upper case letters and digits only.
const NORMALIZED_REGISTRATION_RE = /^[A-Z0-9]{1,20}$/;

function pathOf(type) {
  if (!Object.prototype.hasOwnProperty.call(PATHS, type)) {
    throw new TypeError('Not a movement type');
  }
  return PATHS[type];
}

function checkedWindow(window) {
  if (!isPlainObject(window) || !isStoredDateTime(window.startAt) || !isStoredDateTime(window.endAt)
    || window.startAt > window.endAt) {
    throw new TypeError('Not a dateTime window');
  }
  return window;
}

/**
 * `db` is an Admin SDK database (or a stand-in with the same ref API).
 */
function createRtdbDetectionMovementStore(db) {
  return {
    // The newest RECENT_LIMIT movements of the registration (any order).
    async loadRecentByRegistration(type, registration) {
      const path = pathOf(type);
      if (typeof registration !== 'string' || !NORMALIZED_REGISTRATION_RE.test(registration)) {
        throw new TypeError('Not a normalized registration');
      }
      const snapshot = await db.ref(path).orderByChild('immatriculation').equalTo(registration)
        .limitToLast(RECENT_LIMIT).once('value');
      const value = snapshot.val();
      return isPlainObject(value) ? Object.values(value) : [];
    },

    // [key, movement] entries with a dateTime in the inclusive window, in
    // query order.
    async loadMovementsOfDay(type, window) {
      const path = pathOf(type);
      const { startAt, endAt } = checkedWindow(window);
      const snapshot = await db.ref(path).orderByChild('dateTime').startAt(startAt).endAt(endAt).once('value');
      const entries = [];
      snapshot.forEach(child => {
        entries.push([child.key, child.val()]);
      });
      return entries;
    },
  };
}

module.exports = { createRtdbDetectionMovementStore };
