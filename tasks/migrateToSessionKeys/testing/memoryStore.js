'use strict';

// Test helper (specs only): the store port of the migration
// (tasks/migrateToSessionKeys, README.md) in memory.
//
//   read(node)        -> the value of the top-level node `node`, or null
//   update(updates)   -> one multi-path update at the root: every key an
//                        absolute path ('/admins/<key>'), null removes
//   createIfAbsent(path, value)
//                     -> sets the path only where it is absent; true if
//                        written, false if it held a value
//   updateIfUnchanged(path, expected, value)
//                     -> sets the path only where it holds `expected`
//                        (deep equal); true if written, false otherwise
//
// `data` is the whole database; `reads`, `updates`, `creates` and
// `refreshes` record the calls; `failOn` {read?: node, update?: n} makes the named read, or
// the n-th update (1-based), reject with `error`. `beforeCreate(path,
// store)`, optional, runs before each create and each updateIfUnchanged
// (to write meanwhile, as another writer would).

const { sameValue } = require('../domain/plan');

const clone = value => (value === undefined ? null : JSON.parse(JSON.stringify(value)));

const segmentsOf = (path) => {
  if (typeof path !== 'string' || !path.startsWith('/') || path === '/') {
    throw new Error(`Not an absolute path below the root: ${JSON.stringify(path)}`);
  }
  const segments = path.slice(1).split('/');
  if (segments.some(segment => segment === '')) {
    throw new Error(`Not a path of keys: ${JSON.stringify(path)}`);
  }
  return segments;
};

// The database drops empty objects, as the Realtime Database does
function prune(node) {
  if (node === null || typeof node !== 'object') {
    return node;
  }
  Object.keys(node).forEach((key) => {
    node[key] = prune(node[key]);
    if (node[key] === null) {
      delete node[key];
    }
  });
  return Object.keys(node).length === 0 ? null : node;
}

function setPath(root, segments, value) {
  let node = root;
  segments.slice(0, -1).forEach((segment) => {
    if (node[segment] === null || typeof node[segment] !== 'object') {
      node[segment] = {};
    }
    node = node[segment];
  });
  const last = segments[segments.length - 1];
  if (value === null) {
    delete node[last];
  } else {
    node[last] = clone(value);
  }
}

const valueAt = (root, segments) => segments.reduce(
  (node, segment) => (node !== null && typeof node === 'object' && segment in node ? node[segment] : null),
  root,
);

function createMemoryStore(data = {}, { failOn = {}, error = new Error('store failed'), beforeCreate } = {}) {
  const state = { data: clone(data) || {} };
  const reads = [];
  const updates = [];
  const creates = [];
  const refreshes = [];
  const store = {
    reads,
    updates,
    creates,
    refreshes,
    get data() {
      return clone(state.data) || {};
    },
    async read(node) {
      reads.push(node);
      if (failOn.read === node) {
        throw error;
      }
      if (typeof node !== 'string' || node === '' || node.includes('/')) {
        throw new Error(`Not a top-level node: ${JSON.stringify(node)}`);
      }
      return clone(state.data[node]);
    },
    async update(paths) {
      updates.push(clone(paths));
      if (failOn.update === updates.length) {
        throw error;
      }
      const next = clone(state.data) || {};
      Object.entries(paths).forEach(([path, value]) => setPath(next, segmentsOf(path), value));
      state.data = prune(next) || {};
    },
    async createIfAbsent(path, value) {
      const segments = segmentsOf(path);
      if (beforeCreate) {
        await beforeCreate(path, store);
      }
      creates.push({ path, value: clone(value) });
      if (valueAt(state.data, segments) !== null) {
        return false;
      }
      const next = clone(state.data) || {};
      setPath(next, segments, value);
      state.data = prune(next) || {};
      return true;
    },
    async updateIfUnchanged(path, expected, value) {
      const segments = segmentsOf(path);
      if (beforeCreate) {
        await beforeCreate(path, store);
      }
      refreshes.push({ path, expected: clone(expected), value: clone(value) });
      if (!sameValue(valueAt(state.data, segments), expected)) {
        return false;
      }
      const next = clone(state.data) || {};
      setPath(next, segments, value);
      state.data = prune(next) || {};
      return true;
    },
  };
  return store;
}

module.exports = { createMemoryStore };
