'use strict';

// In-memory stand-in for the Admin SDK Realtime Database in the movement
// detection specs. Supports ref(path).once('value'), set, update (multi-path),
// remove, transaction, push().key, child() and the queries orderByKey /
// orderByChild with startAt / endAt / equalTo / limitToFirst / limitToLast.
//
// Like the Admin SDK it throws on `undefined` anywhere in a set/update value
// or a transaction result (checked before cloning, so JSON cloning cannot
// hide it). Stored data has no null values and no empty objects. A
// transaction runs like functions/apiKeys/testing/memoryDb.js: first with
// null, then again with the stored value if that differs.

const clone = value => (value === undefined || value === null ? null : JSON.parse(JSON.stringify(value)));

const parts = path => String(path).split('/').filter(Boolean);

function assertNoUndefined(value, where, path = '') {
  if (value === undefined) {
    throw new Error(`${where} failed: value argument contains undefined in property '${path || '/'}'`);
  }
  if (value !== null && typeof value === 'object') {
    Object.keys(value).forEach(key => assertNoUndefined(value[key], where, path ? `${path}.${key}` : key));
  }
}

// Removes null children and empty objects; returns null for nothing left.
function prune(value) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'object') {
    return value;
  }
  const result = {};
  Object.keys(value).forEach(key => {
    const child = prune(value[key]);
    if (child !== null) {
      result[key] = child;
    }
  });
  return Object.keys(result).length > 0 ? result : null;
}

const INT_KEY = /^-?(0|[1-9]\d{0,9})$/;

// RTDB key order: 32-bit integer keys numerically first, then strings.
function compareKeys(a, b) {
  const ai = INT_KEY.test(a) && Math.abs(Number(a)) <= 2147483647;
  const bi = INT_KEY.test(b) && Math.abs(Number(b)) <= 2147483647;
  if (ai && bi) {
    return Number(a) - Number(b);
  }
  if (ai !== bi) {
    return ai ? -1 : 1;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

// RTDB value order: null, false, true, numbers, strings, objects.
function typeRank(value) {
  if (value === null || value === undefined) return 0;
  if (value === false) return 1;
  if (value === true) return 2;
  if (typeof value === 'number') return 3;
  if (typeof value === 'string') return 4;
  return 5;
}

function compareValues(a, b) {
  const ra = typeRank(a);
  const rb = typeRank(b);
  if (ra !== rb) return ra - rb;
  if (ra === 3) return a - b;
  if (ra === 4) return a < b ? -1 : a > b ? 1 : 0;
  return 0;
}

function createFakeDb(initial = {}) {
  let root = prune(clone(initial));
  const log = { reads: [], queries: [], writes: [] };
  const hooks = { beforeWrite: null };

  const read = path => parts(path).reduce(
    (node, part) => (node !== null && typeof node === 'object' && part in node ? node[part] : null), root);

  const writeAt = (path, value) => {
    const keys = parts(path);
    const pruned = prune(clone(value));
    if (keys.length === 0) {
      root = pruned;
      return;
    }
    const next = root === null ? {} : root;
    let node = next;
    keys.slice(0, -1).forEach(key => {
      if (node[key] === null || typeof node[key] !== 'object') {
        node[key] = {};
      }
      node = node[key];
    });
    const last = keys[keys.length - 1];
    if (pruned === null) {
      delete node[last];
    } else {
      node[last] = pruned;
    }
    root = prune(next);
  };

  function snapshot(path, value, order) {
    const key = parts(path).pop() || null;
    const entries = () => {
      if (value === null || typeof value !== 'object') {
        return [];
      }
      const list = Object.entries(value);
      return order ? order(list) : list.sort(([a], [b]) => compareKeys(a, b));
    };
    return {
      key,
      exists: () => value !== null,
      val: () => clone(value),
      numChildren: () => entries().length,
      hasChildren: () => entries().length > 0,
      child: childPath => snapshot(`${path}/${childPath}`, parts(childPath).reduce(
        (node, part) => (node !== null && typeof node === 'object' && part in node ? node[part] : null), value)),
      forEach(callback) {
        for (const [childKey, child] of entries()) {
          if (callback(snapshot(`${path}/${childKey}`, child)) === true) {
            return true;
          }
        }
        return false;
      },
    };
  }

  function runQuery(path, query) {
    const value = read(path);
    log.queries.push({ path: `/${parts(path).join('/')}`, ...query });
    if (value === null || typeof value !== 'object') {
      return snapshot(path, null);
    }
    const sortKey = ([key, child]) => (query.orderBy === 'key' ? key
      : (child !== null && typeof child === 'object' ? child[query.orderBy] : undefined));
    const compare = query.orderBy === 'key'
      ? (a, b) => compareKeys(a, b)
      : (a, b) => compareValues(a, b);
    let list = Object.entries(value).sort((a, b) => {
      const byValue = compare(sortKey(a), sortKey(b));
      return byValue !== 0 ? byValue : compareKeys(a[0], b[0]);
    });
    if (query.equalTo !== undefined) {
      list = list.filter(entry => compare(sortKey(entry), query.equalTo) === 0);
    }
    if (query.startAt !== undefined) {
      list = list.filter(entry => compare(sortKey(entry), query.startAt) >= 0);
    }
    if (query.endAt !== undefined) {
      list = list.filter(entry => compare(sortKey(entry), query.endAt) <= 0);
    }
    if (query.limitToFirst !== undefined) {
      list = list.slice(0, query.limitToFirst);
    }
    if (query.limitToLast !== undefined) {
      list = list.slice(-query.limitToLast);
    }
    const result = list.length > 0 ? Object.fromEntries(list) : null;
    return snapshot(path, clone(result), () => list.map(([key, child]) => [key, child]));
  }

  function makeQuery(path, query) {
    const next = extra => makeQuery(path, { ...query, ...extra });
    return {
      orderByKey: () => next({ orderBy: 'key' }),
      orderByChild: child => next({ orderBy: child }),
      startAt: value => next({ startAt: value }),
      endAt: value => next({ endAt: value }),
      equalTo: value => next({ equalTo: value }),
      limitToFirst: n => next({ limitToFirst: n }),
      limitToLast: n => next({ limitToLast: n }),
      once: async event => {
        if (event !== 'value') {
          throw new Error(`fakeDb: unsupported event ${event}`);
        }
        return runQuery(path, query);
      },
    };
  }

  const beforeWrite = (type, path, value) => {
    log.writes.push({ type, path: `/${parts(path).join('/')}`, value: clone(value) });
    if (hooks.beforeWrite) {
      hooks.beforeWrite(type, `/${parts(path).join('/')}`, value);
    }
  };

  let pushCounter = 0;

  function ref(path = '/') {
    const normalized = `/${parts(path).join('/')}`;
    return {
      key: parts(path).pop() || null,
      child: childPath => ref(`${normalized}/${childPath}`),
      once: async event => {
        if (event !== 'value') {
          throw new Error(`fakeDb: unsupported event ${event}`);
        }
        log.reads.push(normalized);
        return snapshot(normalized, clone(read(normalized)));
      },
      orderByKey: () => makeQuery(normalized, { orderBy: 'key' }),
      orderByChild: child => makeQuery(normalized, { orderBy: child }),
      set: async value => {
        assertNoUndefined(value, 'set');
        beforeWrite('set', normalized, value);
        writeAt(normalized, value);
      },
      update: async values => {
        assertNoUndefined(values, 'update');
        beforeWrite('update', normalized, values);
        Object.keys(values).forEach(key => writeAt(`${normalized}/${key}`, values[key]));
      },
      remove: async () => {
        beforeWrite('remove', normalized, null);
        writeAt(normalized, null);
      },
      push: value => {
        pushCounter += 1;
        const key = `-Fake${String(pushCounter).padStart(15, '0')}`;
        const child = ref(`${normalized}/${key}`);
        if (value !== undefined) {
          child.set(value);
        }
        return child;
      },
      transaction: async update => {
        let expected = null;
        for (;;) {
          const result = update(clone(expected));
          if (result === undefined) {
            return { committed: false, snapshot: snapshot(normalized, clone(read(normalized))) };
          }
          assertNoUndefined(result, 'transaction');
          const stored = clone(read(normalized));
          if (JSON.stringify(stored) !== JSON.stringify(expected)) {
            expected = stored;
            continue;
          }
          beforeWrite('transaction', normalized, result);
          writeAt(normalized, result);
          return { committed: true, snapshot: snapshot(normalized, clone(read(normalized))) };
        }
      },
    };
  }

  return {
    ref,
    read: path => clone(read(path)),
    log,
    hooks,
  };
}

module.exports = { createFakeDb, compareKeys, compareValues };
