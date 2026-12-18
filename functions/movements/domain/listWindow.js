'use strict';

const { toOrderKey } = require('./orderKey');
const { LIST_SCOPES } = require('./listScope');
const { hasOwn, isPlainObject } = require('./normalize');

// The pure steps of the movement list's window (GET /app/movements/list,
// application/listMovementWindow.js). The use case reads each type in the
// order of its query (all movements by negativeTimestamp, own movements by
// createdBy_orderKey, equal values by key), keeps the rows the list may
// show, and decides here where the window ends:
//
// * frontier of a type whose last query returned as many rows as it asked
//   for: the newest time whose rows of that type may not all have been
//   read (frontierMs);
// * cut: the newest of the time of the cap-th merged row (when more were
//   kept) and every frontier; the answer holds the rows newer than the cut
//   and every row at it (cutWindow, then the rows at the cut read again
//   for the types whose frontier is the cut, mergeTies).
//
// Paging is thus decided on what the database returned, never on what the
// filter kept, so stored rows the list does not show (float times, rows of
// another creator in the owner's order-key range, ...) neither end the
// paging nor hide valid rows.

const MAX_TIME_MS = 8999999999999;
const MOVEMENT_KEY = /^[-0-9A-Za-z_]{1,128}$/;

/** Pure. The time of a kept row ({type, key, movement}) in ms. */
const timeOfRow = row => -row.movement.negativeTimestamp;

// By the characters' code units, as the database orders keys.
const compareStrings = (a, b) => {
  if (a < b) {
    return -1;
  }
  return a > b ? 1 : 0;
};

/** Pure. Newest first, then type, then key (ascending). */
const byNewest = (x, y) => timeOfRow(y) - timeOfRow(x)
  || compareStrings(x.type, y.type)
  || compareStrings(x.key, y.key);

/**
 * Pure. Whether a stored row may be listed at all: a push key, a plain
 * object with an integer time in [-MAX_TIME_MS, -1] as negativeTimestamp
 * and a string dateTime. The app never writes anything else.
 */
function isListable(key, movement) {
  if (typeof key !== 'string' || !MOVEMENT_KEY.test(key) || !isPlainObject(movement)) {
    return false;
  }
  const negativeTimestamp = hasOwn(movement, 'negativeTimestamp') ? movement.negativeTimestamp : undefined;
  return Number.isSafeInteger(negativeTimestamp)
    && negativeTimestamp >= -MAX_TIME_MS
    && negativeTimestamp <= -1
    && hasOwn(movement, 'dateTime')
    && typeof movement.dateTime === 'string';
}

/**
 * Pure. Whether a listable row belongs to the owner's own list: created
 * with exactly the owner's address, and its createdBy_orderKey (its place
 * in the owner's query) matches its time.
 */
function isOwnListable(movement, owner) {
  return hasOwn(movement, 'createdBy')
    && movement.createdBy === owner
    && hasOwn(movement, 'createdBy_orderKey')
    && movement.createdBy_orderKey === toOrderKey(owner, movement.negativeTimestamp);
}

// The largest m in [0, MAX_TIME_MS] whose order key is not before the last
// value read. The order keys of an owner share the prefix owner + '_' and
// end in 13 digits, so their string order is the reverse time order.
function ownFrontierMs(owner, lastValue) {
  if (typeof lastValue !== 'string' || !(toOrderKey(owner, 0) >= lastValue)) {
    return null;
  }
  let low = 0;
  let high = MAX_TIME_MS;
  while (low < high) {
    const middle = Math.floor((low + high + 1) / 2);
    if (toOrderKey(owner, -middle) >= lastValue) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return low;
}

/**
 * Pure. The frontier of a type that is not exhausted, from the last row its
 * query returned (`last`: {value, key}, value its ordering child): the
 * newest time whose rows may not all have been read, or null when no
 * listable row of the type is left (own scope only).
 */
function frontierMs(scope, owner, last) {
  if (scope === LIST_SCOPES.ALL) {
    return Math.floor(-last.value);
  }
  return ownFrontierMs(owner, last.value);
}

/**
 * Pure. types: {departure, arrival: {kept, exhausted, frontier}}; cap: the
 * rows asked for; low: the oldest time that belongs to the answer.
 * Returns {rows, cutoffMs, tieTypes, more}: the kept rows of the answer
 * (newest first), the cut (null without one), the types whose rows at the
 * cut must be read again, and whether older listable rows may exist.
 */
function cutWindow({ types, cap, low }) {
  const states = Object.entries(types);
  const all = states.flatMap(([, state]) => state.kept).sort(byNewest);
  const candidates = states.filter(([, state]) => !state.exhausted).map(([, state]) => state.frontier);
  if (all.length > cap) {
    candidates.push(timeOfRow(all[cap - 1]));
  }
  if (candidates.length === 0) {
    return { rows: all, cutoffMs: null, tieTypes: [], more: false };
  }
  const cutoffMs = Math.max(...candidates);
  const rows = all.filter(row => timeOfRow(row) >= cutoffMs);
  const tieTypes = states
    .filter(([, state]) => !state.exhausted && state.frontier === cutoffMs)
    .map(([type]) => type);
  const olderLeft = states.some(([, state]) => !state.exhausted) || all.some(row => timeOfRow(row) < cutoffMs);
  return { rows, cutoffMs, tieTypes, more: olderLeft && cutoffMs > low };
}

/** Pure. The rows plus the re-read rows at the cut, without duplicates. */
function mergeTies(rows, ties) {
  const seen = new Set(rows.map(row => `${row.type}/${row.key}`));
  const merged = [...rows];
  ties.forEach(row => {
    const id = `${row.type}/${row.key}`;
    if (!seen.has(id)) {
      seen.add(id);
      merged.push(row);
    }
  });
  return merged.sort(byNewest);
}

module.exports = { timeOfRow, byNewest, isListable, isOwnListable, frontierMs, cutWindow, mergeTies };
