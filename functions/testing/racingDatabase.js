'use strict';

// Test helper (specs only, never required by deployed code): `memory`
// (memoryRtdb.js) running a transaction while `concurrently(current,
// memory, path)` writes the same node between the transaction's read and
// its write. The database then refuses the write and runs the transaction
// again; memoryRtdb applies a write when it is called.
// `attempts`: the values each run of the transaction saw.
function racingDatabase(memory, concurrently) {
  const attempts = [];
  const db = () => ({
    ref: path => {
      const ref = memory.ref(path);
      return {
        ...ref,
        transaction: fn => ref.transaction(current => {
          attempts.push(current);
          concurrently(current, memory, path);
          return fn(current);
        }),
      };
    },
  });
  return { db, attempts };
}

module.exports = { racingDatabase };
