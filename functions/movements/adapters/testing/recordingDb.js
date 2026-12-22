'use strict';

// Test helper (specs only, never required by deployed code): a fake of the
// Admin SDK database that records every query (path, the chain of
// orderBy/startAt/startAfter/endAt/equalTo/limit calls, the event) and every
// write, and answers each `once` with what `answer(path, chain)` gives:
//   children([[key, value], ...])  a query answer, in that order
//   any other value                the value at the path (null: none)
// `answer` may return a promise and may throw (the read fails).
//
//   const fake = recordingDb((path, chain) => ...);
//   fake.db        the database (db.ref(path)...)
//   fake.queries   [{path, chain: [[method, ...args]], event}]
//   fake.writes    [{path, method, value}]

const CHILDREN = Symbol('children');

const children = entries => ({ [CHILDREN]: entries });

const QUERY_METHODS = Object.freeze([
  'orderByChild', 'orderByKey', 'orderByValue', 'startAt', 'startAfter', 'endAt', 'endBefore', 'equalTo',
  'limitToFirst', 'limitToLast',
]);

function snapshotOf(key, answer) {
  if (answer && answer[CHILDREN]) {
    const entries = answer[CHILDREN];
    return {
      key,
      exists: () => entries.length > 0,
      val: () => (entries.length > 0 ? Object.fromEntries(entries) : null),
      forEach: callback => entries.some(([childKey, value]) => callback(snapshotOf(childKey, value)) === true),
      numChildren: () => entries.length,
    };
  }
  const value = answer === undefined ? null : answer;
  return {
    key,
    exists: () => value !== null,
    val: () => value,
    forEach: callback => (value !== null && typeof value === 'object'
      ? Object.entries(value).some(([childKey, child]) => callback(snapshotOf(childKey, child)) === true)
      : false),
    numChildren: () => (value !== null && typeof value === 'object' ? Object.keys(value).length : 0),
  };
}

function recordingDb(answer = () => null) {
  const queries = [];
  const writes = [];
  const refs = [];

  const lastSegment = path => String(path).split('/').filter(Boolean).pop() || null;

  function query(path, chain) {
    const node = {};
    QUERY_METHODS.forEach(method => {
      node[method] = (...args) => query(path, [...chain, [method, ...args]]);
    });
    node.once = async (event) => {
      queries.push({ path, chain, event });
      return snapshotOf(lastSegment(path), await answer(path, chain));
    };
    node.get = async () => {
      queries.push({ path, chain, event: 'get' });
      return snapshotOf(lastSegment(path), await answer(path, chain));
    };
    ['set', 'update', 'remove', 'push', 'transaction'].forEach(method => {
      node[method] = async (value) => {
        writes.push({ path, method, value });
      };
    });
    return node;
  }

  return {
    db: {
      ref: (path) => {
        refs.push(path);
        return query(path, []);
      },
    },
    queries,
    writes,
    refs,
  };
}

// The chain of a query as {method: args}, for comparisons that do not
// depend on the order of the calls (throws on a method called twice).
function chainOf(entry) {
  const methods = {};
  entry.chain.forEach(([method, ...args]) => {
    if (Object.prototype.hasOwnProperty.call(methods, method)) {
      throw new Error(`${method} called twice on ${entry.path}`);
    }
    methods[method] = args;
  });
  return methods;
}

module.exports = { recordingDb, children, chainOf };
