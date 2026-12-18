'use strict';

const { getDatabase } = require('firebase-admin/database');
const { toOrderKey } = require('../domain/orderKey');
const { isListOwner } = require('../domain/listScope');
const { LIST_LIMITS } = require('../domain/listQuery');
const { hasOwn, isPlainObject } = require('../domain/normalize');

// Admin SDK reads of the web app's movement list (port listStore of
// application/listMovementWindow.js). Paths are fixed (departures,
// arrivals); owners, times and continuations are validated again here.
//
//   all movements (owner null)   orderByChild('negativeTimestamp'), numbers
//                                only, so null and strings never take the
//                                limit
//   own movements (owner)        orderByChild('createdBy_orderKey') in the
//                                owner's range (owner + '_' ...)
//
//   newest(type, {owner, beforeMs, limit, after?})  the newest, older than
//                                                   beforeMs (exclusive)
//   between(type, {owner, fromMs, toMs, limit, after?})  [fromMs, toMs]
//   at(type, {owner, ms, limit})                    the rows at one time
//     -> {rows: [[key, movement]], count, last: {value, key} | null}
//        count: the children the database returned; last: the last of
//        them (its ordering child as stored, its key), for continuing the
//        read with `after` (startAfter(value, key), the end bound kept);
//        rows: those with a push key and an object value, in query order
//   findOwners([{type, key}]) -> Map refId -> createdBy (strings only;
//                                reads that fail are left out)

const PATHS = Object.freeze({ departure: 'departures', arrival: 'arrivals' });
const MOVEMENT_KEY = /^[-0-9A-Za-z_]{1,128}$/;
// The database's limit for keys.
const MAX_CONTINUATION_KEY_LENGTH = 768;
// How many owner reads run at once.
const READ_CONCURRENCY = 10;
const { MAX_TIME_MS } = LIST_LIMITS;

const BY_TIME = 'negativeTimestamp';
const BY_OWNER = 'createdBy_orderKey';

function pathOf(type) {
  if (typeof type !== 'string' || !hasOwn(PATHS, type)) {
    throw new TypeError('Unknown movement type');
  }
  return PATHS[type];
}

function assertOwner(owner) {
  if (owner !== null && !isListOwner(owner)) {
    throw new TypeError('Invalid owner');
  }
}

function isValidContinuation(after, owner) {
  if (!isPlainObject(after)) {
    return false;
  }
  const { value, key } = after;
  const validValue = owner === null
    ? typeof value === 'number' && Number.isFinite(value) && value >= -MAX_TIME_MS && value <= 0
    : typeof value === 'string' && value.startsWith(`${owner}_`);
  return validValue && typeof key === 'string' && key.length >= 1 && key.length <= MAX_CONTINUATION_KEY_LENGTH;
}

function assertContinuation(after, owner) {
  if (after !== undefined && !isValidContinuation(after, owner)) {
    throw new TypeError('Invalid continuation');
  }
}

// Runs `task` for each item, at most `concurrency` at once.
async function forEachBounded(items, concurrency, task) {
  const queue = [...items];
  const worker = async () => {
    while (queue.length > 0) {
      await task(queue.shift());
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
}

function answerOf(snapshot, orderBy) {
  const rows = [];
  let count = 0;
  let last = null;
  snapshot.forEach(child => {
    count += 1;
    const value = child.val();
    last = { value: isPlainObject(value) && hasOwn(value, orderBy) ? value[orderBy] : null, key: child.key };
    if (MOVEMENT_KEY.test(child.key) && isPlainObject(value)) {
      rows.push([child.key, value]);
    }
  });
  return { rows, count, last };
}

// `startAfter(after.value, after.key)` when continuing, else the start
// bound the query names.
const startOf = (query, after, start) => (after !== undefined ? query.startAfter(after.value, after.key) : start(query));

function createRtdbMovementList({ db = getDatabase } = {}) {
  const run = async (type, orderBy, bound) => {
    const query = bound(db().ref(pathOf(type)).orderByChild(orderBy));
    return answerOf(await query.once('value'), orderBy);
  };

  return {
    async newest(type, { owner, beforeMs, limit, after }) {
      pathOf(type);
      assertOwner(owner);
      assertContinuation(after, owner);
      if (owner === null) {
        return run(type, BY_TIME, query => startOf(query, after, q => (beforeMs === null
          ? q.startAt(-MAX_TIME_MS)
          : q.startAfter(-beforeMs))).endAt(0).limitToFirst(limit));
      }
      return run(type, BY_OWNER, query => startOf(query, after, q => (beforeMs === null
        ? q.startAt(`${owner}_`)
        : q.startAfter(toOrderKey(owner, -beforeMs)))).endAt(`${owner}_\uf8ff`).limitToFirst(limit));
    },

    async between(type, { owner, fromMs, toMs, limit, after }) {
      pathOf(type);
      assertOwner(owner);
      assertContinuation(after, owner);
      if (owner === null) {
        return run(type, BY_TIME, query => startOf(query, after, q => q.startAt(-(toMs ?? MAX_TIME_MS)))
          // 0, not -0, for a span from the epoch.
          .endAt(fromMs === 0 ? 0 : -fromMs).limitToFirst(limit));
      }
      return run(type, BY_OWNER, query => startOf(query, after, q => q.startAt(toMs === null
        ? `${owner}_`
        : toOrderKey(owner, -toMs))).endAt(toOrderKey(owner, -fromMs)).limitToFirst(limit));
    },

    async at(type, { owner, ms, limit }) {
      pathOf(type);
      assertOwner(owner);
      if (owner === null) {
        return run(type, BY_TIME, query => query.equalTo(-ms).limitToFirst(limit));
      }
      return run(type, BY_OWNER, query => query.equalTo(toOrderKey(owner, -ms)).limitToFirst(limit));
    },

    async findOwners(refs) {
      const owners = new Map();
      const valid = refs.filter(ref => isPlainObject(ref)
        && typeof ref.type === 'string' && hasOwn(PATHS, ref.type)
        && typeof ref.key === 'string' && MOVEMENT_KEY.test(ref.key));
      await forEachBounded(valid, READ_CONCURRENCY, async (ref) => {
        try {
          const snapshot = await db().ref(`${PATHS[ref.type]}/${ref.key}/createdBy`).once('value');
          const createdBy = snapshot.val();
          if (typeof createdBy === 'string') {
            owners.set(`${ref.type}/${ref.key}`, createdBy);
          }
        } catch (error) {
          // Left out: the movement then counts as not the caller's.
        }
      });
      return owners;
    },
  };
}

module.exports = { createRtdbMovementList };
