'use strict';

// What the operator check is answered of a detection day: the sources' meta,
// the summary and the rows of the match, field by field as the UI reads them
// (src/modules/movementDetections/types.ts). Everything else stays on the
// server: the raw detections, match.groups, match.movements, computedAt, the
// ingest metadata, the review history and any unknown key.
//
// Fields are checked by their JS type, not against enums, so a new value
// match.js writes still reaches the UI; a field of the wrong type is
// dropped. Maps keep their map shape (as stored), filtered with the
// patterns the action route accepts. The RTDB stores no empty objects, so
// maps and objects that end up empty are omitted.

const {
  SOURCES, MOVEMENT_TYPES, DETECTION_ID_RE, MOVEMENT_KEY_RE, isPlainObject,
} = require('../model');
const { ROW_ID_RE } = require('./params');

// model.movementRefKey: '<departures|arrivals>_<movement key>'.
const MOVEMENT_REF_KEY_RE = /^(departures|arrivals)_[A-Za-z0-9_-]{1,64}$/;

const SUMMARY_COUNTS = Object.freeze([
  'detected', 'matched', 'missing', 'notExpected', 'notDetected', 'superseded', 'open', 'inClarification', 'done',
]);

const isString = value => typeof value === 'string';
const isNumber = value => typeof value === 'number' && Number.isFinite(value);
const isTrue = value => value === true;
const isMovementType = value => MOVEMENT_TYPES.includes(value);

const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

// Sets an own key, also for a stored key such as '__proto__'.
const setOwn = (object, key, value) => Object.defineProperty(object, key, {
  value, enumerable: true, writable: true, configurable: true,
});

const nonEmpty = object => (Object.keys(object).length > 0 ? object : undefined);

// Copies the fields of `source` that pass their check. A check is either a
// predicate (the value is kept as is) or, wrapped in `nested`, a view that
// returns the value to keep or undefined.
function pick(source, checks) {
  const result = {};
  Object.entries(checks).forEach(([key, check]) => {
    if (!has(source, key)) {
      return;
    }
    if (check.isView) {
      const value = check(source[key]);
      if (value !== undefined) {
        result[key] = value;
      }
    } else if (check(source[key])) {
      result[key] = source[key];
    }
  });
  return result;
}

const nested = view => Object.assign(value => view(value), { isView: true });

// A map whose keys pass `isKey` and whose values pass through `view`;
// undefined when nothing is left.
function mapOf(value, isKey, view) {
  if (!isPlainObject(value)) {
    return undefined;
  }
  const result = {};
  Object.entries(value).forEach(([key, item]) => {
    const kept = isKey(key) ? view(item) : undefined;
    if (kept !== undefined) {
      setOwn(result, key, kept);
    }
  });
  return nonEmpty(result);
}

const trueMap = (value, isKey) => mapOf(value, isKey, item => (item === true ? true : undefined));

const detectionIdsOf = value => trueMap(value, key => DETECTION_ID_RE.test(key));

const byView = nested(value => (
  isPlainObject(value) && isString(value.uid) ? pick(value, { uid: isString, email: isString }) : undefined
));

const pairView = nested(value => (
  isPlainObject(value) ? nonEmpty(pick(value, { recorded: isString, detected: isString })) : undefined
));

const MOVEMENT_REF_FIELDS = Object.freeze({
  type: isString,
  key: isString,
  dateTime: isString,
  localTime: isString,
  immatriculation: isString,
  runway: isString,
  route: isString,
  flightType: isString,
  aircraftType: isString,
  landingCount: isNumber,
  goAroundCount: isNumber,
});

function movementRefView(value) {
  if (!isPlainObject(value) || !isMovementType(value.type) || !isString(value.key) || !MOVEMENT_KEY_RE.test(value.key)
    || !isString(value.dateTime) || !isString(value.localTime)) {
    return undefined;
  }
  return pick(value, MOVEMENT_REF_FIELDS);
}

const PREFILL_FIELDS = Object.freeze({
  movementType: isString,
  date: isString,
  time: isString,
  immatriculation: isString,
  aircraftType: isString,
  runway: isString,
  departureRoute: isString,
  arrivalRoute: isString,
  location: isString,
  flightType: isString,
  landingCount: isNumber,
});

function prefillView(value) {
  if (!isPlainObject(value) || !isMovementType(value.movementType) || !isString(value.date) || !isString(value.time)) {
    return undefined;
  }
  return pick(value, PREFILL_FIELDS);
}

const reviewView = nested(value => (
  isPlainObject(value) && isString(value.status)
    ? pick(value, {
      status: isString, resolution: isString, reason: isString, note: isString, updatedAt: isNumber, updatedBy: byView,
    })
    : undefined
));

const countsView = nested(value => (
  isPlainObject(value) && isNumber(value.recordedLandings) && isNumber(value.detectedLandings)
    ? { recordedLandings: value.recordedLandings, detectedLandings: value.detectedLandings }
    : undefined
));

const deviationsView = nested(value => (
  isPlainObject(value)
    ? nonEmpty(pick(value, { timeDiffMin: isNumber, runway: pairView, route: pairView, partial: isString }))
    : undefined
));

const ROW_FIELDS = Object.freeze({
  kind: isString,
  status: isString,
  sortTime: isString,
  localTime: isString,
  resolution: isString,
  reason: isString,
  note: isString,
  detectionKind: isString,
  registration: isString,
  address: isString,
  addressType: isString,
  aircraftType: isString,
  runway: isString,
  sector: isString,
  notExpectedReason: isString,
  reviewedAt: isNumber,
  reviewedBy: byView,
  linkLost: isTrue,
  towPlane: isTrue,
  sources: nested(value => trueMap(value, key => SOURCES.includes(key))),
  detectionIds: nested(detectionIdsOf),
  review: reviewView,
  movement: nested(movementRefView),
  movements: nested(value => mapOf(value, key => MOVEMENT_REF_KEY_RE.test(key), movementRefView)),
  counts: countsView,
  deviations: deviationsView,
  prefill: nested(prefillView),
});

// One row as the UI reads it, or null when the row lacks what every row has
// (kind, status, sortTime, localTime).
function toRowView(row) {
  if (!isPlainObject(row) || !isString(row.kind) || !isString(row.status) || !isString(row.sortTime)
    || !isString(row.localTime)) {
    return null;
  }
  return pick(row, ROW_FIELDS);
}

function rowsView(rows) {
  const result = {};
  if (isPlainObject(rows)) {
    Object.entries(rows).forEach(([rowId, row]) => {
      const view = ROW_ID_RE.test(rowId) ? toRowView(row) : null;
      if (view) {
        setOwn(result, rowId, view);
      }
    });
  }
  return result;
}

function summaryView(summary) {
  if (!isPlainObject(summary)) {
    return undefined;
  }
  const result = {};
  SUMMARY_COUNTS.forEach(key => {
    if (isNumber(summary[key])) {
      result[key] = summary[key];
    }
  });
  const coverage = isPlainObject(summary.coverage)
    ? nonEmpty(pick(summary.coverage, { recorded: isNumber, withDetection: isNumber }))
    : undefined;
  if (coverage) {
    result.coverage = coverage;
  }
  return nonEmpty(result);
}

function sourceMetaView(meta) {
  if (!isPlainObject(meta)) {
    return undefined;
  }
  const result = pick(meta, { count: isNumber, purgedAt: isNumber });
  const coverage = isPlainObject(meta.coverage)
    ? nonEmpty(pick(meta.coverage, { startAt: isString, endAt: isString }))
    : undefined;
  if (coverage) {
    result.coverage = coverage;
  }
  return nonEmpty(result);
}

function sourcesView(sources) {
  if (!isPlainObject(sources)) {
    return undefined;
  }
  const result = {};
  SOURCES.forEach(source => {
    const meta = sourceMetaView(sources[source]);
    if (meta) {
      result[source] = meta;
    }
  });
  return nonEmpty(result);
}

// The version of a day is the sequence number recompute.js gives every
// match it writes (strictly increasing); null when there is none.
const versionOfSeq = seq => (Number.isSafeInteger(seq) && seq > 0 ? seq : null);

const versionOf = match => (isPlainObject(match) ? versionOfSeq(match.seq) : null);

// The stored match and sources of a day -> {version, day}. `day` is null
// when neither is stored; a stored match always has `rows` ({} for none).
function toDayView({ match, sources } = {}) {
  if (!isPlainObject(match) && !isPlainObject(sources)) {
    return { version: null, day: null };
  }
  const day = {};
  const sourcesOfDay = sourcesView(sources);
  if (sourcesOfDay) {
    day.sources = sourcesOfDay;
  }
  if (isPlainObject(match)) {
    day.match = { rows: rowsView(match.rows) };
    const summary = summaryView(match.summary);
    if (summary) {
      day.match.summary = summary;
    }
  }
  return { version: versionOf(match), day };
}

// What the movement wizard needs of a row to record it: its detection ids
// (always, {} for none) and its prefill (only when valid). null for a row
// that is not stored.
function toRowPrefillView(row) {
  if (!isPlainObject(row)) {
    return null;
  }
  const result = { detectionIds: detectionIdsOf(row.detectionIds) || {} };
  const prefill = prefillView(row.prefill);
  if (prefill) {
    result.prefill = prefill;
  }
  return result;
}

module.exports = { toDayView, versionOf, versionOfSeq, toRowView, toRowPrefillView };
