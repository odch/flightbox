'use strict';

const { readAccess } = require('../domain/readAccess');
const { decideDelete, isSharedSession } = require('../domain/decideDelete');
const { REASONS, CODES } = require('../domain/reasons');

// Use case: delete one movement (DELETE /app/movements/<type>/<key>), with
// the decision of domain/decideDelete.js made on the stored movement inside
// the transaction that removes it.
//
// Repository port (adapters/rtdbMovementRepository.js):
//   loadReaderFacts(actor) -> {appUid, admin, onReadAccessList}
//   loadWriteSettings() -> {lockDate, lockDateIso, ...}
//   deleteMovementIf(type, key, decide) -> the decision for the last stored
//     value seen: removes the movement iff decide(stored) is {ok: true};
//     decide(stored | null) is pure and may be called more than once
//     (transaction retries).

/**
 * type: 'departure' | 'arrival'; key: a valid movement key. Resolves with
 * {ok: true} once the movement is removed, or {ok: false, code, reason}
 * (decideDelete) when nothing was removed.
 */
async function deleteMovement({ repository, policy, actor, type, key }) {
  // decideDelete refuses them as well; here before any read.
  if (isSharedSession(actor)) {
    return { ok: false, code: CODES.PERMISSION_DENIED, reason: REASONS.SHARED_SESSION };
  }
  const [facts, settings] = await Promise.all([
    repository.loadReaderFacts(actor),
    repository.loadWriteSettings(),
  ]);
  const reader = readAccess(actor, policy, facts);
  return repository.deleteMovementIf(type, key,
    stored => decideDelete({ actor, reader, stored, policy, settings: settings || {} }));
}

module.exports = { deleteMovement };
