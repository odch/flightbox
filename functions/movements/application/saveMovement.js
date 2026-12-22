'use strict';

const {
  prepareWrite,
  validateMovement,
  checkAppRules,
  checkWriteAccess,
  CODES,
} = require('../domain');

// Use case: create or update (merge) a movement on behalf of an actor.
//
// Repository port (functions/movements/adapters/rtdbMovementRepository.js,
// Admin SDK; the database rules are not asked, the domain is the gate):
//   loadWriteSettings() -> {lockDate, lockDateIso, customsBaseUrl}
//   createMovement(type, movement) -> new key
//     pushes exactly `movement` under a new key.
//   updateMovementIf(type, key, decide) -> the decision on the last value
//     a transaction on the movement saw. decide(stored) runs on every value
//     the transaction sees (null: nothing, also first while nothing is
//     cached) and returns {ok: true, patch} or a refusal; the transaction
//     writes the value it saw merged with the patch like RTDB update()
//     (null removes a field) or, on a refusal, nothing. It never creates a
//     movement and rejects when an allowed update was not written.
// An update is decided inside the transaction. A write and a not-found
// are decided on the value the server confirms (the write is committed
// only over that value): existence, owner, lock, stored payment method
// and required fields are those of the movement at the commit. Another
// refusal may be decided on the value this instance has cached or is
// about to write (the SDK aborts it locally); it writes nothing. The
// settings (lock date, customs link) and the actor's admin flag
// (appAuth) are read before the transaction.

const OUTCOMES = Object.freeze({
  NOT_FOUND: 'not-found',
  INVALID: 'invalid-argument',
});

const reject = (code, details) => ({ ok: false, code, ...details });

// Validation errors are reported before a lock (so a create without dateTime
// is a 400, not a 409), but never to a caller that may not touch the
// movement at all: they would describe a movement the caller cannot read.
function decide({ errors, access }) {
  if (!access.ok && access.code === CODES.PERMISSION_DENIED) {
    return reject(access.code, { reason: access.reason });
  }
  if (errors.length > 0) {
    return reject(OUTCOMES.INVALID, { validationErrors: errors });
  }
  if (!access.ok) {
    return reject(access.code, { reason: access.reason });
  }
  return null;
}

// The domain's decision on writing `input` over `existing` (null: create):
// {ok: true, prepared} or a refusal.
function decideWrite({ type, actor, existing, input, policy, settings }) {
  const isCreate = existing === null;
  const prepared = prepareWrite({ type, actor, existing, input });
  const errors = [
    ...validateMovement(type, prepared.movement, policy, {
      writtenFields: prepared.writtenFields,
      customsBaseUrl: settings.customsBaseUrl,
      // The payment method is compared with the stored one (null: create).
      existing,
    }),
    // What the app's wizard requires beyond validateMovement.js.
    ...checkAppRules(prepared.movement, policy, { writtenFields: prepared.writtenFields, isCreate }),
  ];
  const access = checkWriteAccess({ actor, existing, next: prepared.movement, policy, settings });
  return decide({ errors, access }) || { ok: true, prepared };
}

// The decision of an update on the value the transaction sees: not-found
// on nothing (a deleted movement is never re-created), else the domain's,
// with the patch to write over that value.
const decideUpdate = ({ type, actor, input, policy, settings }) => (stored) => {
  if (stored === null) {
    return reject(OUTCOMES.NOT_FOUND, { reason: OUTCOMES.NOT_FOUND });
  }
  const decision = decideWrite({ type, actor, existing: stored, input, policy, settings });
  return decision.ok ? { ok: true, patch: decision.prepared.patch } : decision;
};

/**
 * type:  'departure' | 'arrival';
 * key:   the movement to update, or null to create one;
 * input: the client's fields (a plain object), merged like RTDB update().
 * Resolves with {ok: true, key, created} or {ok: false, code, reason?,
 * validationErrors?}, code being 'not-found', 'invalid-argument',
 * 'permission-denied' or 'failed-precondition'.
 */
async function saveMovement({ repository, policy, actor, type, key = null, input }) {
  const settings = await repository.loadWriteSettings();
  if (key === null) {
    const decision = decideWrite({ type, actor, existing: null, input, policy, settings });
    if (!decision.ok) {
      return decision;
    }
    const newKey = await repository.createMovement(type, decision.prepared.movement);
    return { ok: true, key: newKey, created: true };
  }
  const decision = await repository.updateMovementIf(
    type, key, decideUpdate({ type, actor, input, policy, settings }));
  if (!decision.ok) {
    return decision;
  }
  return { ok: true, key, created: false };
}

module.exports = { saveMovement, OUTCOMES };
