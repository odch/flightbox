'use strict';

// Link candidates of the operator check: the recorded movements of a day
// that a detection row can be linked to. Taken over from the client, which
// used to read the whole day of /departures and /arrivals itself. Only the
// fields the link dialog shows leave the server: no names, e-mail or phone.

const { dayRange, isoUtcToLocal, isStoredDateTime } = require('../../reports/airstat/zurichTime');
const { MOVEMENT_KEY_RE, isPlainObject } = require('../model');

// The Zurich calendar day of `date` as inclusive ISO bounds of `dateTime`
// (23 h or 25 h on DST days), the window the matching uses too. Computed
// here from the date alone, never from times a client sends.
const dayWindowOf = date => dayRange(date);

const nonEmptyString = value => typeof value === 'string' && value.length > 0;

function candidateOf(type, key, movement, date) {
  if (!isPlainObject(movement) || movement.anonymized === true || !isStoredDateTime(movement.dateTime)
    || !MOVEMENT_KEY_RE.test(key)) {
    return null;
  }
  const local = isoUtcToLocal(movement.dateTime);
  if (local.date !== date) {
    return null;
  }
  const candidate = {
    type,
    key,
    time: local.time,
    immatriculation: typeof movement.immatriculation === 'string' ? movement.immatriculation : '',
  };
  if (nonEmptyString(movement.runway)) {
    candidate.runway = movement.runway;
  }
  const route = type === 'departure' ? movement.departureRoute : movement.arrivalRoute;
  if (nonEmptyString(route)) {
    candidate.route = route;
  }
  if (typeof movement.landingCount === 'number') {
    candidate.landingCount = movement.landingCount;
  }
  return candidate;
}

// [key, movement] entries of one type -> the candidates on `date`. Skips
// anonymised movements, a dateTime not in the stored format, another local
// day and keys the link action would refuse.
function toLinkCandidates(entries, type, date) {
  return entries
    .map(([key, movement]) => candidateOf(type, key, movement, date))
    .filter(Boolean);
}

const byCodePoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// By local time, then type, then key; by code point, so the order does not
// depend on the server's locale.
const compareCandidates = (a, b) => byCodePoint(a.time, b.time) || byCodePoint(a.type, b.type)
  || byCodePoint(a.key, b.key);

const candidatesOfDay = ({ departures, arrivals, date }) => [
  ...toLinkCandidates(departures, 'departure', date),
  ...toLinkCandidates(arrivals, 'arrival', date),
].sort(compareCandidates);

module.exports = { dayWindowOf, toLinkCandidates, compareCandidates, candidatesOfDay };
