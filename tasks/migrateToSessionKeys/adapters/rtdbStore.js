'use strict';

// The store of the migration (../README.md) on the Realtime Database, with
// the Admin SDK. `db` is a getter of the Admin SDK Database, as in every
// adapter of functions/.
//
//   read(node)      -> the value of the top-level node `node`, or null
//   update(updates) -> one multi-path update at the root: every key an
//                      absolute path ('/admins/<key>'), null removes;
//                      atomic (all or nothing)
//   createIfAbsent(path, value)
//                   -> sets the absolute path `path` to `value` only where
//                      it is absent when written (a transaction); resolves
//                      to true if it was written, false if the path held a
//                      value (left as it is)
//   updateIfUnchanged(path, expected, value)
//                   -> sets the absolute path `path` to `value` only where
//                      it holds `expected` (deep equal) when written (a
//                      transaction); true if it was written, false if it
//                      held anything else (left as it is)

const { sameValue } = require('../domain/plan');

const TOP_LEVEL_NODE = /^[^/.#$[\]]+$/;
const ABSOLUTE_PATH = /^(\/[^/.#$[\]]+)+$/;

function createRtdbMigrationStore({ db }) {
  if (typeof db !== 'function') {
    throw new Error('createRtdbMigrationStore needs db, a getter of the Admin SDK Database');
  }
  return {
    async read(node) {
      if (typeof node !== 'string' || !TOP_LEVEL_NODE.test(node)) {
        throw new Error('read needs the name of a top-level node');
      }
      const snapshot = await db().ref(node).once('value');
      return snapshot.val();
    },
    async update(updates) {
      const paths = Object.keys(updates || {});
      if (paths.length === 0 || paths.some(path => !ABSOLUTE_PATH.test(path))) {
        throw new Error('update needs absolute paths below the root');
      }
      await db().ref().update(updates);
    },
    // The first run of the transaction may see null before the server's
    // value is known; the server refuses the write then and runs it again
    // with its value, which aborts it
    async createIfAbsent(path, value) {
      if (typeof path !== 'string' || !ABSOLUTE_PATH.test(path)) {
        throw new Error('createIfAbsent needs an absolute path below the root');
      }
      if (value === null || value === undefined) {
        throw new Error('createIfAbsent needs a value');
      }
      const { committed } = await db().ref(path.slice(1))
        .transaction(current => (current === null ? value : undefined), undefined, false);
      return committed;
    },
    // The first run may see null before the server's value is known:
    // where `expected` is not null it answers null (no change where the
    // server holds null too), so the server refuses it and runs it again
    // with its value; only a run that saw `expected` writes `value`
    async updateIfUnchanged(path, expected, value) {
      if (typeof path !== 'string' || !ABSOLUTE_PATH.test(path)) {
        throw new Error('updateIfUnchanged needs an absolute path below the root');
      }
      if (expected === null || expected === undefined || value === null || value === undefined) {
        throw new Error('updateIfUnchanged needs the expected value and a value');
      }
      let matched = false;
      const { committed } = await db().ref(path.slice(1)).transaction((current) => {
        matched = sameValue(current, expected);
        if (matched) {
          return value;
        }
        return current === null ? null : undefined;
      }, undefined, false);
      return committed && matched;
    },
  };
}

module.exports = { createRtdbMigrationStore };
