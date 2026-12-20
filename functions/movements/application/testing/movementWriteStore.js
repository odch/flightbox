'use strict';

// Test helper (specs only, never required by deployed code): the movement
// writes of the repository port on an in-memory store, as the Admin SDK
// adapter (adapters/rtdbMovementRepository.js) makes them:
//
//   createMovement(type, movement) -> the new key; stores a copy of exactly
//     the movement under it (push).
//   updateMovementIf(type, key, decide) -> the decision on the last value
//     the transaction saw. Like the SDK: decide(null) first (nothing
//     cached), then decide(value) for each value the server shows (by
//     default the stored one; `seen` replaces them, to model a change
//     before the transaction or between its attempts). The last decision
//     counts: {ok: true, patch} on a stored value writes that value merged
//     with the patch as RTDB update() would (null removes a field); on
//     nothing (null) nothing is written, whatever the decision says.
//
//   const store = movementWriteStore({ movements: {'departure/k1': {...}} });
//   store.created   [[type, movement]]   what createMovement stored
//   store.updates   [[type, key, patch]] the patches written
//   store.decisions [[type, key, value, decision]] every decide() call
//   store.movements the store ("<type>/<key>" -> movement)

const copy = value => (value === null || value === undefined ? null : JSON.parse(JSON.stringify(value)));

// RTDB update() of the top-level fields of `patch` over `value`.
function merge(value, patch) {
  const merged = { ...value };
  Object.keys(patch).forEach(field => {
    if (patch[field] === null) {
      delete merged[field];
    } else {
      merged[field] = copy(patch[field]);
    }
  });
  return merged;
}

function movementWriteStore({ movements = {}, keys = ['-Nnew'], seen } = {}) {
  const created = [];
  const updates = [];
  const decisions = [];
  const newKeys = [...keys];

  return {
    movements,
    created,
    updates,
    decisions,

    createMovement: jest.fn(async (type, movement) => {
      const key = newKeys.length > 1 ? newKeys.shift() : newKeys[0];
      movements[`${type}/${key}`] = copy(movement);
      created.push([type, copy(movement)]);
      return key;
    }),

    updateMovementIf: jest.fn(async (type, key, decide) => {
      const id = `${type}/${key}`;
      const stored = movements[id] === undefined ? null : movements[id];
      const values = seen ? seen(stored) : (stored === null ? [] : [stored]);
      let decision = null;
      let last = null;
      [null, ...values].forEach(value => {
        last = copy(value);
        decision = decide(last);
        decisions.push([type, key, copy(value), decision]);
      });
      if (decision && decision.ok === true && last !== null) {
        movements[id] = merge(last, decision.patch);
        updates.push([type, key, copy(decision.patch)]);
      }
      return decision;
    }),
  };
}

module.exports = { movementWriteStore, merge };
