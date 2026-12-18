'use strict';

// Test helper (specs only, never required by deployed code): the list store
// port of application/listMovementWindow.js on movements held in memory.
// It answers newest, between and at exactly as the Realtime Database
// answers the queries of adapters/rtdbMovementList.js: ordered by the
// ordering child (negativeTimestamp for all movements, createdBy_orderKey
// for an owner's), equal values by key; startAt, startAfter(value, key),
// endAt, equalTo and limitToFirst as there. So the specs of the use case
// and of the routes see real paging, unlisted rows included.
//
//   createMemoryListStore({departures: {key: value}, arrivals: {...}},
//                         {failQueries, failOwners})
//   -> {newest, between, at, findOwners, calls, data}
//
// `calls` logs every call as {method, type, args} (findOwners: {method,
// refs}); `data` holds the stored values and may be changed by a spec.
// failQueries: an Error every query rejects with; failOwners: refIds whose
// createdBy read fails (left out of the answer, as the adapter does).

const { toOrderKey } = require('../../domain/orderKey');

const MAX_TIME_MS = 8999999999999;
const MOVEMENT_KEY = /^[-0-9A-Za-z_]{1,128}$/;
const PATHS = Object.freeze({ departure: 'departures', arrival: 'arrivals' });
// Keys the database reads as 32-bit integers sort first, numerically.
const INTEGER_KEY = /^-?(0|[1-9][0-9]{0,9})$/;
const OWN_END = '_\uf8ff';

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function isInt32Key(key) {
  if (!INTEGER_KEY.test(key)) {
    return false;
  }
  const number = Number(key);
  return number >= -2147483648 && number <= 2147483647;
}

function compareKeys(a, b) {
  const aInt = isInt32Key(a);
  const bInt = isInt32Key(b);
  if (aInt && bInt) {
    return Number(a) - Number(b);
  }
  if (aInt !== bInt) {
    return aInt ? -1 : 1;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

// The database's order of values: null, false, true, numbers, strings,
// objects (objects among themselves by key).
function rank(value) {
  if (value === null || value === undefined) {
    return 0;
  }
  if (value === false) {
    return 1;
  }
  if (value === true) {
    return 2;
  }
  if (typeof value === 'number') {
    return 3;
  }
  if (typeof value === 'string') {
    return 4;
  }
  return 5;
}

function compareValues(a, b) {
  const byRank = rank(a) - rank(b);
  if (byRank !== 0) {
    return byRank;
  }
  if (typeof a === 'number') {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (typeof a === 'string') {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  return 0;
}

const orderValueOf = (value, child) =>
  (isPlainObject(value) && hasOwn(value, child) ? value[child] : null);

const compareToBound = (entry, bound) =>
  compareValues(entry.order, bound.value) || (bound.key === undefined ? 0 : compareKeys(entry.key, bound.key));

// Runs an ordered, bounded query as the database does.
function runQuery(children, { child, startAt, startAfter, endAt, equalTo, limit }) {
  const ordered = Object.entries(children)
    .map(([key, value]) => ({ key, value, order: orderValueOf(value, child) }))
    .sort((x, y) => compareValues(x.order, y.order) || compareKeys(x.key, y.key));
  const matching = ordered.filter(entry => {
    if (equalTo !== undefined && compareValues(entry.order, equalTo) !== 0) {
      return false;
    }
    if (startAt && compareToBound(entry, startAt) < 0) {
      return false;
    }
    if (startAfter && compareToBound(entry, startAfter) <= 0) {
      return false;
    }
    if (endAt && compareToBound(entry, endAt) > 0) {
      return false;
    }
    return true;
  });
  const returned = matching.slice(0, limit);
  const last = returned.length > 0 ? returned[returned.length - 1] : null;
  return {
    rows: returned
      .filter(entry => MOVEMENT_KEY.test(entry.key) && isPlainObject(entry.value))
      .map(entry => [entry.key, entry.value]),
    count: returned.length,
    last: last === null ? null : { value: last.order, key: last.key },
  };
}

function checkOwner(owner) {
  if (owner === null) {
    return;
  }
  // eslint-disable-next-line no-control-regex
  if (typeof owner !== 'string' || owner.length < 1 || owner.length > 254 || /[\u0000-\u001f]/.test(owner)) {
    throw new TypeError('Invalid owner');
  }
}

function checkAfter(after, owner) {
  if (after === undefined) {
    return;
  }
  const validValue = owner === null
    ? typeof after.value === 'number' && Number.isFinite(after.value) && after.value >= -MAX_TIME_MS && after.value <= 0
    : typeof after.value === 'string' && after.value.startsWith(`${owner}_`);
  const validKey = typeof after.key === 'string' && after.key.length > 0 && after.key.length <= 768;
  if (!validValue || !validKey) {
    throw new TypeError('Invalid continuation');
  }
}

function checkLimit(limit) {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new TypeError('Invalid limit');
  }
}

function checkType(type) {
  if (!hasOwn(PATHS, type)) {
    throw new TypeError('Invalid movement type');
  }
}

function createMemoryListStore({ departures = {}, arrivals = {} } = {}, { failQueries = null, failOwners = [] } = {}) {
  const data = { departures: { ...departures }, arrivals: { ...arrivals } };
  const calls = [];

  const query = (type, bounds) => {
    if (failQueries) {
      return Promise.reject(failQueries);
    }
    return Promise.resolve(runQuery(data[PATHS[type]], bounds));
  };

  // The start bound, replaced by startAfter(after) when continuing a read.
  const startOf = (after, start) => (after === undefined
    ? start
    : { startAfter: { value: after.value, key: after.key } });

  return {
    calls,
    data,

    async newest(type, { owner, beforeMs, limit, after } = {}) {
      calls.push({ method: 'newest', type, args: { owner, beforeMs, limit, after } });
      checkType(type);
      checkOwner(owner);
      checkAfter(after, owner);
      checkLimit(limit);
      if (owner === null) {
        const start = beforeMs === null
          ? { startAt: { value: -MAX_TIME_MS } }
          : { startAfter: { value: -beforeMs } };
        return query(type, { child: 'negativeTimestamp', ...startOf(after, start), endAt: { value: 0 }, limit });
      }
      const start = beforeMs === null
        ? { startAt: { value: `${owner}_` } }
        : { startAfter: { value: toOrderKey(owner, -beforeMs) } };
      return query(type, {
        child: 'createdBy_orderKey', ...startOf(after, start), endAt: { value: `${owner}${OWN_END}` }, limit,
      });
    },

    async between(type, { owner, fromMs, toMs, limit, after } = {}) {
      calls.push({ method: 'between', type, args: { owner, fromMs, toMs, limit, after } });
      checkType(type);
      checkOwner(owner);
      checkAfter(after, owner);
      checkLimit(limit);
      if (owner === null) {
        const start = { startAt: { value: -(toMs === null ? MAX_TIME_MS : toMs) } };
        return query(type, { child: 'negativeTimestamp', ...startOf(after, start), endAt: { value: -fromMs }, limit });
      }
      const start = { startAt: { value: toMs === null ? `${owner}_` : toOrderKey(owner, -toMs) } };
      return query(type, {
        child: 'createdBy_orderKey', ...startOf(after, start), endAt: { value: toOrderKey(owner, -fromMs) }, limit,
      });
    },

    async at(type, { owner, ms, limit } = {}) {
      calls.push({ method: 'at', type, args: { owner, ms, limit } });
      checkType(type);
      checkOwner(owner);
      checkLimit(limit);
      return owner === null
        ? query(type, { child: 'negativeTimestamp', equalTo: -ms, limit })
        : query(type, { child: 'createdBy_orderKey', equalTo: toOrderKey(owner, -ms), limit });
    },

    async findOwners(refs) {
      calls.push({ method: 'findOwners', refs: refs.map(ref => ({ ...ref })) });
      const owners = new Map();
      refs.forEach(ref => {
        if (!ref || !hasOwn(PATHS, ref.type) || typeof ref.key !== 'string' || !MOVEMENT_KEY.test(ref.key)) {
          return;
        }
        const id = `${ref.type}/${ref.key}`;
        const children = data[PATHS[ref.type]];
        const value = hasOwn(children, ref.key) ? children[ref.key] : null;
        if (failOwners.includes(id) || !isPlainObject(value) || typeof value.createdBy !== 'string') {
          return;
        }
        owners.set(id, value.createdBy);
      });
      return owners;
    },
  };
}

module.exports = { createMemoryListStore, runQuery, compareKeys, compareValues };
