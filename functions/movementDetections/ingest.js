'use strict';

// PUT /v1/movement-detections/<date>/<source>: validation and storage of the
// detections the GitHub job uploads (schemaVersion 1). Re-posting a day is
// idempotent and never loses operator state (review, link, unlinked).

const { dayRange, isStoredDateTime, isoUtcToLocal } = require('../reports/airstat/zurichTime');
const { recomputeDay } = require('./recompute');
const {
  SOURCES, KINDS, KIND_CODES, ADDRESS_TYPES, CATEGORIES,
  isPlainObject, normalizeRegistration, detectionId, localDateOfMs, isValidDate, addDays, compact,
  effectiveRetentionDays,
} = require('./model');

const MAX_DETECTIONS = 2000;
const MAX_REGISTRATION_LENGTH = 20;
const MAX_AIRCRAFT_TYPE_LENGTH = 40;
const FUZZY_CARRY_MS = 120 * 1000;
const HOUR_MS = 3600 * 1000;
const FETCHED_AT_MAX_AGE_MS = HOUR_MS;
const FETCHED_AT_MAX_AHEAD_MS = 5 * 60 * 1000;

const BODY_KEYS = ['schemaVersion', 'aerodrome', 'date', 'source', 'coverage', 'detections'];
const COVERAGE_KEYS = {
  adsb: ['kind', 'utcDay', 'complete', 'scannedTraces', 'aircraft'],
  ogn: ['kind', 'fetchedAt', 'complete', 'flights', 'devicesDropped'],
};
const COVERAGE_COUNTERS = {
  adsb: ['scannedTraces', 'aircraft'],
  ogn: ['flights', 'devicesDropped'],
};
const DETECTION_KEYS = ['kind', 'time', 'address', 'addressType', 'registration', 'aircraftType', 'category',
  'towed', 'towing', 'runway', 'headingDeg', 'sector', 'bearingDeg', 'minAglFt'];
const OPERATOR_STATE = ['review', 'link', 'unlinked'];

class IngestValidationError extends Error {
  constructor(field, message) {
    super(message);
    this.field = field;
  }
}

const fail = (field, message) => {
  throw new IngestValidationError(field, message);
};

const isNonNegativeInteger = value => Number.isInteger(value) && value >= 0;
const isDegree = value => Number.isInteger(value) && value >= 0 && value <= 359;
const names = list => (Array.isArray(list) ? list : isPlainObject(list) ? Object.values(list) : [])
  .filter(isPlainObject).map(item => item.name);

const todayZurich = now => localDateOfMs(now);

// Accepts the generated project config or the bare detection block plus
// {icao} (the contract spec passes buildServerConfigFor's output).
function resolveConfig(config, icao) {
  if (isPlainObject(config) && isPlainObject(config.movementDetection)) {
    return { cfg: config.movementDetection, icao: icao || (config.aerodrome && config.aerodrome.ICAO) };
  }
  return { cfg: config, icao };
}

function parseDetection(item, index, ctx) {
  const field = key => `detections[${index}]${key ? `.${key}` : ''}`;
  if (!isPlainObject(item)) {
    fail(field(), `${field()} must be an object`);
  }
  Object.keys(item).forEach(key => {
    if (!DETECTION_KEYS.includes(key)) {
      fail(field(key), `Unknown field ${field(key)}`);
    }
  });
  const { source, date, cfg, nowS } = ctx;

  if (!KINDS.includes(item.kind)) {
    fail(field('kind'), `kind must be one of ${KINDS.join(', ')}`);
  }
  const time = item.time;
  if (!Number.isInteger(time)) {
    fail(field('time'), 'time must be an integer (epoch seconds)');
  }
  if (time > nowS) {
    fail(field('time'), 'time must not be in the future');
  }
  if (time < ctx.minTimeS || time > ctx.maxTimeS) {
    fail(field('time'), source === 'adsb'
      ? 'time must not be before 00:00Z of utcDay'
      : `time must be within ${cfg.ogn.maxAgeH} hours before fetchedAt`);
  }
  let localDate;
  try {
    localDate = localDateOfMs(time * 1000);
  } catch (e) {
    localDate = null;
  }
  if (localDate !== date) {
    fail(field('time'), `time must be on the local date ${date}`);
  }

  const address = typeof item.address === 'string' ? item.address.toLowerCase() : '';
  if (!/^[0-9a-f]{6}$/.test(address)) {
    fail(field('address'), 'address must be 6 hexadecimal digits');
  }
  if (!ADDRESS_TYPES.includes(item.addressType) || (source === 'adsb' && item.addressType !== 'icao')) {
    fail(field('addressType'), source === 'adsb' ? 'addressType must be icao for adsb'
      : `addressType must be one of ${ADDRESS_TYPES.join(', ')}`);
  }
  if (!CATEGORIES.includes(item.category)) {
    fail(field('category'), `category must be one of ${CATEGORIES.join(', ')}`);
  }

  const result = { kind: item.kind, time, address, addressType: item.addressType };

  if (item.registration !== undefined) {
    if (typeof item.registration !== 'string') {
      fail(field('registration'), 'registration must be a string');
    }
    const registration = normalizeRegistration(item.registration);
    if (registration.length > MAX_REGISTRATION_LENGTH) {
      fail(field('registration'), `registration must have at most ${MAX_REGISTRATION_LENGTH} characters`);
    }
    if (registration) {
      result.registration = registration;
    }
  }
  if (item.aircraftType !== undefined) {
    if (typeof item.aircraftType !== 'string' || item.aircraftType.trim().length > MAX_AIRCRAFT_TYPE_LENGTH) {
      fail(field('aircraftType'), `aircraftType must be a string of at most ${MAX_AIRCRAFT_TYPE_LENGTH} characters`);
    }
    if (item.aircraftType.trim()) {
      result.aircraftType = item.aircraftType.trim();
    }
  }
  result.category = item.category;
  ['towed', 'towing'].forEach(key => {
    if (item[key] !== undefined) {
      if (source !== 'ogn') {
        fail(field(key), `${key} is only allowed for ogn`);
      }
      if (typeof item[key] !== 'boolean') {
        fail(field(key), `${key} must be a boolean`);
      }
      result[key] = item[key];
    }
  });
  if (item.runway !== undefined) {
    if (!ctx.runways.includes(item.runway)) {
      fail(field('runway'), `runway must be one of ${ctx.runways.join(', ')}`);
    }
    result.runway = item.runway;
  }
  if (item.headingDeg !== undefined) {
    if (!isDegree(item.headingDeg)) {
      fail(field('headingDeg'), 'headingDeg must be an integer from 0 to 359');
    }
    result.headingDeg = item.headingDeg;
  }
  if (item.sector !== undefined) {
    if (source !== 'adsb') {
      fail(field('sector'), 'sector is only allowed for adsb');
    }
    // A take-off has a departure sector, a landing an arrival sector.
    const sectors = item.kind === 'takeoff' ? ctx.departureSectors
      : item.kind === 'landing' ? ctx.arrivalSectors : null;
    if (!sectors) {
      fail(field('sector'), `sector is not allowed for ${item.kind}`);
    }
    if (!sectors.includes(item.sector)) {
      fail(field('sector'), `sector of a ${item.kind} must be one of ${sectors.join(', ')}`);
    }
    result.sector = item.sector;
  }
  if (item.bearingDeg !== undefined) {
    if (!isDegree(item.bearingDeg)) {
      fail(field('bearingDeg'), 'bearingDeg must be an integer from 0 to 359');
    }
    result.bearingDeg = item.bearingDeg;
  }
  if (item.minAglFt !== undefined) {
    if (item.kind !== 'touch_and_go') {
      fail(field('minAglFt'), 'minAglFt is only allowed for touch_and_go');
    }
    if (!Number.isInteger(item.minAglFt) || item.minAglFt < -2000 || item.minAglFt > 2000) {
      fail(field('minAglFt'), 'minAglFt must be an integer from -2000 to 2000');
    }
    result.minAglFt = item.minAglFt;
  }
  return result;
}

/**
 * Validates an ingest request. `config` is the generated project config (or
 * the detection block with `{icao}`), `now` the time in ms; the option
 * `movementRetentionDays` (/settings) shortens the retention. Returns
 * {date, source, coverage, window, detections: [{..., time: epoch s}]}.
 * Throws IngestValidationError(field, message).
 */
function parseIngestRequest(params, body, config, now, { icao: icaoOption, movementRetentionDays } = {}) {
  const { cfg, icao } = resolveConfig(config, icaoOption);
  const { date, source } = params || {};

  if (!isValidDate(date)) {
    fail('date', 'date must be a calendar date YYYY-MM-DD');
  }
  const today = todayZurich(now);
  if (date > today) {
    fail('date', 'date must not be in the future');
  }
  // The same retention as the cleanup: a day it would delete is rejected.
  const retentionDays = effectiveRetentionDays(cfg.retentionDays, movementRetentionDays);
  if (date < addDays(today, -(retentionDays - 1))) {
    fail('date', `date must be within the last ${retentionDays} days`);
  }
  if (!SOURCES.includes(source) || !isPlainObject(cfg[source]) || cfg[source].enabled !== true) {
    fail('source', `source must be one of the enabled sources (${SOURCES.join(', ')})`);
  }
  const range = dayRange(date);
  const dayStart = Date.parse(range.startAt);
  const dayEnd = Date.parse(range.endAt);
  const maxAgeMs = cfg.ogn.maxAgeH * HOUR_MS;
  if (source === 'ogn') {
    if (date < addDays(today, -(cfg.ognRetentionDays - 1))) {
      fail('date', `date must be within the last ${cfg.ognRetentionDays} days for ogn`);
    }
    if (dayEnd < now - maxAgeMs) {
      fail('date', 'OGN data older than maxAgeH hours cannot be ingested');
    }
  }

  if (!isPlainObject(body)) {
    fail('body', 'body must be a JSON object');
  }
  Object.keys(body).forEach(key => {
    if (!BODY_KEYS.includes(key)) {
      fail(key, `Unknown field ${key}`);
    }
  });
  if (body.schemaVersion !== 1) {
    fail('schemaVersion', 'schemaVersion must be 1');
  }
  if (body.aerodrome !== icao) {
    fail('aerodrome', `aerodrome must be ${icao}`);
  }
  if (body.date !== date) {
    fail('date', 'body date must equal the date of the path');
  }
  if (body.source !== source) {
    fail('source', 'body source must equal the source of the path');
  }

  const coverage = body.coverage;
  if (!isPlainObject(coverage)) {
    fail('coverage', 'coverage must be an object');
  }
  Object.keys(coverage).forEach(key => {
    if (!COVERAGE_KEYS[source].includes(key)) {
      fail(`coverage.${key}`, `Unknown field coverage.${key}`);
    }
  });
  let window;
  let minTimeS;
  let maxTimeS;
  if (source === 'adsb') {
    if (coverage.kind !== 'utc_day') {
      fail('coverage.kind', 'coverage.kind must be utc_day for adsb');
    }
    if (coverage.utcDay !== date) {
      fail('coverage.utcDay', 'coverage.utcDay must equal date');
    }
    const utcStart = Date.parse(`${date}T00:00:00.000Z`);
    window = { startAt: Math.max(dayStart, utcStart), endAt: dayEnd };
    minTimeS = utcStart / 1000;
    maxTimeS = Infinity;
  } else {
    if (coverage.kind !== 'fetched') {
      fail('coverage.kind', 'coverage.kind must be fetched for ogn');
    }
    if (!isStoredDateTime(coverage.fetchedAt)) {
      fail('coverage.fetchedAt', 'coverage.fetchedAt must be an ISO time YYYY-MM-DDTHH:mm:ss.sssZ');
    }
    const fetchedAt = Date.parse(coverage.fetchedAt);
    if (fetchedAt < now - FETCHED_AT_MAX_AGE_MS || fetchedAt > now + FETCHED_AT_MAX_AHEAD_MS) {
      fail('coverage.fetchedAt', 'coverage.fetchedAt must be within the last hour');
    }
    if (fetchedAt < dayStart) {
      fail('coverage.fetchedAt', 'coverage.fetchedAt must not be before the start of date');
    }
    window = { startAt: Math.max(dayStart, fetchedAt - maxAgeMs), endAt: Math.min(dayEnd, fetchedAt) };
    minTimeS = (fetchedAt - maxAgeMs) / 1000;
    maxTimeS = fetchedAt / 1000;
  }
  if (coverage.complete !== true) {
    fail('coverage.complete', 'coverage.complete must be true');
  }
  const counters = {};
  COVERAGE_COUNTERS[source].forEach(key => {
    if (coverage[key] !== undefined) {
      if (!isNonNegativeInteger(coverage[key])) {
        fail(`coverage.${key}`, `coverage.${key} must be a non-negative integer`);
      }
      counters[key] = coverage[key];
    }
  });

  if (!Array.isArray(body.detections) || body.detections.length > MAX_DETECTIONS) {
    fail('detections', `detections must be an array of at most ${MAX_DETECTIONS} items`);
  }
  const ctx = {
    source,
    date,
    cfg,
    nowS: now / 1000,
    minTimeS,
    maxTimeS,
    runways: names(cfg.runways),
    departureSectors: names(cfg.departureSectors),
    arrivalSectors: names(cfg.arrivalSectors),
  };
  const detections = body.detections.map((item, index) => parseDetection(item, index, ctx));

  return { date, source, coverage: counters, window, detections };
}

/**
 * The stored detections of a request: {id: detection}. Ids are stable for
 * re-posts; collisions within one payload (sorted by time, kind, address)
 * get the suffixes _2, _3, ...
 */
function buildDetections(request, now) {
  const sorted = [...request.detections].sort((a, b) => a.time - b.time
    || (KIND_CODES[a.kind] < KIND_CODES[b.kind] ? -1 : KIND_CODES[a.kind] > KIND_CODES[b.kind] ? 1 : 0)
    || (a.address < b.address ? -1 : a.address > b.address ? 1 : 0));
  const counts = new Map();
  const result = {};
  sorted.forEach(item => {
    const base = detectionId(request.source, item.addressType, item.address, item.kind, item.time);
    const n = (counts.get(base) || 0) + 1;
    counts.set(base, n);
    const id = n === 1 ? base : `${base}_${n}`;
    const time = new Date(item.time * 1000).toISOString();
    result[id] = compact({
      source: request.source,
      kind: item.kind,
      time,
      localTime: isoUtcToLocal(time).time,
      address: item.address,
      addressType: item.addressType,
      registration: item.registration,
      aircraftType: item.aircraftType,
      category: item.category,
      towed: item.towed,
      towing: item.towing,
      runway: item.runway,
      headingDeg: item.headingDeg,
      sector: item.sector,
      bearingDeg: item.bearingDeg,
      minAglFt: item.minAglFt,
      ingestedAt: now,
    });
  });
  return result;
}

const hasOperatorState = d => OPERATOR_STATE.some(key => d[key] !== undefined && d[key] !== null
  && !(isPlainObject(d[key]) && Object.keys(d[key]).length === 0));

function withState(item, old) {
  const next = { ...item };
  OPERATOR_STATE.forEach(key => {
    if (old[key] !== undefined && old[key] !== null) {
      next[key] = old[key];
    }
  });
  return next;
}

/**
 * Pure merge of a re-ingest (§5.3 step 3). Keeps other sources and this
 * source outside `window`; carries operator state to the new detections by
 * id, else by address/kind within 120 s; keeps unclaimed old detections with
 * operator state as superseded and removes the others.
 */
function mergeDetections(old, newItems, { source, window, now }) {
  const next = {};
  const replaceable = {};
  Object.entries(isPlainObject(old) ? old : {}).forEach(([id, d]) => {
    // A node without source or time is no detection (e.g. left by a write
    // that raced with an earlier re-ingest): drop it.
    if (!isPlainObject(d) || typeof d.source !== 'string' || !isStoredDateTime(d.time)) {
      return;
    }
    const t = Date.parse(d.time);
    if (d.source !== source || !(t >= window.startAt && t <= window.endAt)) {
      next[id] = d;
    } else {
      replaceable[id] = d;
    }
  });

  const stats = { stored: 0, carried: 0, superseded: 0, removed: 0 };
  const claimed = new Set();
  const entries = Object.entries(newItems)
    .sort(([a, x], [b, y]) => (x.time < y.time ? -1 : x.time > y.time ? 1 : a < b ? -1 : a > b ? 1 : 0));
  const pending = [];
  entries.forEach(([id, item]) => {
    if (replaceable[id]) {
      claimed.add(id);
      next[id] = withState(item, replaceable[id]);
      if (hasOperatorState(replaceable[id])) {
        stats.carried += 1;
      }
    } else if (next[id] && next[id].source === source) {
      // Same id outside the window (cannot happen for valid payloads).
      next[id] = withState(item, next[id]);
    } else {
      pending.push([id, item]);
    }
  });
  pending.forEach(([id, item]) => {
    const t = Date.parse(item.time);
    let best = null;
    let bestDt = Infinity;
    Object.entries(replaceable).forEach(([oldId, d]) => {
      if (claimed.has(oldId) || newItems[oldId] || !hasOperatorState(d)
        || d.addressType !== item.addressType || d.address !== item.address || d.kind !== item.kind) {
        return;
      }
      const dt = Math.abs(Date.parse(d.time) - t);
      if (dt <= FUZZY_CARRY_MS && (dt < bestDt || (dt === bestDt && oldId < best))) {
        best = oldId;
        bestDt = dt;
      }
    });
    if (best !== null) {
      claimed.add(best);
      next[id] = withState(item, replaceable[best]);
      stats.carried += 1;
    } else {
      next[id] = item;
    }
  });
  stats.stored = entries.length;

  Object.entries(replaceable).forEach(([id, d]) => {
    if (claimed.has(id)) {
      return;
    }
    if (hasOperatorState(d)) {
      next[id] = { ...d, superseded: true, supersededAt: d.superseded === true && d.supersededAt ? d.supersededAt : now };
      if (d.superseded !== true) {
        stats.superseded += 1;
      }
    } else {
      stats.removed += 1;
    }
  });
  return { next, stats };
}

/**
 * Stores a validated request (§5.3) and recomputes the day. `caller` is
 * {job: name} (service token) or {uid}. Returns {date, source, stored,
 * carried, superseded, removed, summary}; the route drops `summary` for the
 * job.
 */
async function ingestDay(db, { request, projectConfig, caller, now }) {
  const { date, source, window } = request;
  const newItems = buildDetections(request, now);
  const dayPath = `/movementDetections/days/${date}`;

  let stats = null;
  await db.ref(`${dayPath}/detections`).transaction(current => {
    const merged = mergeDetections(current || {}, newItems, { source, window, now });
    stats = merged.stats;
    return Object.keys(merged.next).length > 0 ? compact(merged.next) : null;
  });

  let coverageWindow = window;
  if (source === 'ogn') {
    const previous = (await db.ref(`${dayPath}/sources/ogn`).once('value')).val();
    if (isPlainObject(previous) && !previous.purgedAt && isPlainObject(previous.coverage)
      && isStoredDateTime(previous.coverage.startAt) && isStoredDateTime(previous.coverage.endAt)) {
      coverageWindow = {
        startAt: Math.min(Date.parse(previous.coverage.startAt), window.startAt),
        endAt: Math.max(Date.parse(previous.coverage.endAt), window.endAt),
      };
    }
  }
  const meta = {
    ingestedAt: now,
    ingestedBy: caller,
    schemaVersion: 1,
    count: Object.keys(newItems).length,
    coverage: {
      ...request.coverage,
      complete: true,
      startAt: new Date(coverageWindow.startAt).toISOString(),
      endAt: new Date(coverageWindow.endAt).toISOString(),
    },
  };
  const updates = { [`days/${date}/sources/${source}`]: meta };
  if (source === 'ogn') {
    updates[`ognDays/${date}`] = true;
  }
  await db.ref('/movementDetections').update(compact(updates));

  const result = await recomputeDay(db, date, projectConfig, { now });
  return { date, source, ...stats, summary: result ? result.summary : undefined };
}

module.exports = {
  IngestValidationError,
  parseIngestRequest,
  buildDetections,
  mergeDetections,
  ingestDay,
  MAX_DETECTIONS,
};
