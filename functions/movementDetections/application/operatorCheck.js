'use strict';

// Use cases of the operator check ("Abgleich"): the day, its version, one
// row's prefill, pilot hints and link candidates, plus the gate of the
// operator actions. Every one asks the same gate, in this order:
//   1. `enabled` false (no `movementDetection` block) -> not-found, for
//      whoever asks (without it nothing of the operator check exists);
//   2. the actor (domain/operatorAccess.js) -> permission-denied, without
//      reading the flag;
//   3. the actor's flag -> permission-denied (movement-detection-not-visible);
// and only then reads the data. Results are {ok: true, value} or
// {ok: false, code: 'not-found' | 'permission-denied', reason}; a failing
// port rejects.
//
// Ports (adapters/):
//   operatorFlags (rtdbOperatorFlags.js)
//     loadVisibleFlag(uid) -> boolean
//   dayStore (rtdbDetectionDayStore.js), stored values as read:
//     loadMatch(date) -> match | null
//     loadSources(date) -> sources | null
//     loadSeq(date) -> seq of the match (unchecked) | null
//     loadRow(date, rowId) -> row | null
//   movementStore (rtdbDetectionMovementStore.js), type 'departure' | 'arrival':
//     loadRecentByRegistration(type, registration) -> the newest
//       RECENT_LIMIT movements of the (normalised) registration
//     loadMovementsOfDay(type, {startAt, endAt}) -> [key, movement] entries
//       of that dateTime window, in query order

const { operatorRefusal, visibilityRefusal } = require('../domain/operatorAccess');
const { toDayView, versionOfSeq, toRowPrefillView } = require('../domain/dayView');
const { toPilotHints } = require('../domain/pilotHints');
const { dayWindowOf, candidatesOfDay } = require('../domain/linkCandidates');

const NOT_FOUND = Object.freeze({ ok: false, code: 'not-found', reason: 'not-found' });

const denied = reason => ({ ok: false, code: 'permission-denied', reason });

// null when the actor may use the operator check, else the refusal.
async function refusalOf(actor, operatorFlags) {
  const actorRefusal = operatorRefusal(actor);
  if (actorRefusal) {
    return denied(actorRefusal);
  }
  const flagRefusal = visibilityRefusal(await operatorFlags.loadVisibleFlag(actor.uid));
  return flagRefusal ? denied(flagRefusal) : null;
}

async function gate(actor, { enabled, operatorFlags }) {
  return enabled ? refusalOf(actor, operatorFlags) : NOT_FOUND;
}

// The day as the UI shows it; `rows` counts the rows answered (for the log).
async function readDay({ actor, date }, ports) {
  const refusal = await gate(actor, ports);
  if (refusal) {
    return refusal;
  }
  const match = await ports.dayStore.loadMatch(date);
  const sources = await ports.dayStore.loadSources(date);
  const view = toDayView({ match, sources });
  const rows = view.day && view.day.match ? Object.keys(view.day.match.rows).length : 0;
  return { ok: true, value: { date, version: view.version, day: view.day }, rows };
}

// The version alone, what the check polls: one number of the database.
async function readDayVersion({ actor, date }, ports) {
  const refusal = await gate(actor, ports);
  if (refusal) {
    return refusal;
  }
  return { ok: true, value: { date, version: versionOfSeq(await ports.dayStore.loadSeq(date)) } };
}

// A row's detection ids and prefill, for the movement wizard; not-found
// for a row that is not stored.
async function readRow({ actor, date, rowId }, ports) {
  const refusal = await gate(actor, ports);
  if (refusal) {
    return refusal;
  }
  const row = toRowPrefillView(await ports.dayStore.loadRow(date, rowId));
  return row ? { ok: true, value: { row } } : NOT_FOUND;
}

// `registration` is normalised already (domain/params.js).
async function listPilotHints({ actor, registration }, ports) {
  const refusal = await gate(actor, ports);
  if (refusal) {
    return refusal;
  }
  const departures = await ports.movementStore.loadRecentByRegistration('departure', registration);
  const arrivals = await ports.movementStore.loadRecentByRegistration('arrival', registration);
  return { ok: true, value: { hints: toPilotHints([...departures, ...arrivals]) } };
}

async function listLinkCandidates({ actor, date }, ports) {
  const refusal = await gate(actor, ports);
  if (refusal) {
    return refusal;
  }
  const window = dayWindowOf(date);
  const departures = await ports.movementStore.loadMovementsOfDay('departure', window);
  const arrivals = await ports.movementStore.loadMovementsOfDay('arrival', window);
  return { ok: true, value: { date, candidates: candidatesOfDay({ departures, arrivals, date }) } };
}

// The gate of POST .../actions: the same rule as the reads. No `enabled`
// check: the action route answers its own not_found after the gate.
async function authorizeOperatorAction({ actor }, { operatorFlags }) {
  const refusal = await refusalOf(actor, operatorFlags);
  return refusal || { ok: true };
}

module.exports = {
  readDay, readDayVersion, readRow, listPilotHints, listLinkCandidates, authorizeOperatorAction,
};
