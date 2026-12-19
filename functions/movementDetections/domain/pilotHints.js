'use strict';

// Pilot hints of the operator check: who flew an aircraft recently, so the
// operator can contact the pilot of a detection that has no movement. Taken
// over from the client, which used to read the movements (phone numbers
// included) itself: the newest movements first, one hint per person, at
// most three, and only the names, the e-mail and the local date of the
// newest movement.

const { isoUtcToLocal, isStoredDateTime } = require('../../reports/airstat/zurichTime');
const { isPlainObject } = require('../model');

// Movements read per type (departures, arrivals).
const RECENT_LIMIT = 10;
const MAX_PILOT_HINTS = 3;

const trimmed = value => (typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined);

// One person: the e-mail (case-insensitive), else the names.
function personKey(movement) {
  const email = trimmed(movement.email);
  if (email) {
    return email.toLowerCase();
  }
  return [trimmed(movement.firstname), trimmed(movement.lastname)].filter(Boolean).join(' ').toLowerCase();
}

function hintOf(movement) {
  const hint = {};
  ['firstname', 'lastname', 'email'].forEach(field => {
    const value = trimmed(movement[field]);
    if (value) {
      hint[field] = value;
    }
  });
  hint.lastDate = isoUtcToLocal(movement.dateTime).date;
  return hint;
}

// Anonymised movements have no names left, and a dateTime that is not in
// the stored format cannot be placed in time: both are skipped. The sort is
// stable, so equal times keep the order given (departures before arrivals).
function toPilotHints(movements) {
  const newestFirst = movements
    .filter(movement => isPlainObject(movement) && movement.anonymized !== true && isStoredDateTime(movement.dateTime))
    .sort((a, b) => (a.dateTime < b.dateTime ? 1 : a.dateTime > b.dateTime ? -1 : 0));
  const seen = new Set();
  const hints = [];
  for (const movement of newestFirst) {
    const key = personKey(movement);
    if (key && !seen.has(key)) {
      seen.add(key);
      hints.push(hintOf(movement));
      if (hints.length === MAX_PILOT_HINTS) {
        break;
      }
    }
  }
  return hints;
}

module.exports = { RECENT_LIMIT, MAX_PILOT_HINTS, toPilotHints };
