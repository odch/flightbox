'use strict';

const { readAccess } = require('../domain/readAccess');
const { mayReadInFull, toFullView } = require('../domain/fullView');

// Use case: one movement by its key for the web app (GET
// /app/movements/<type>/<key> with a Firebase ID token), in full where the
// database rules let the caller read it today (domain/fullView.js).
// Tokens of the central login get getMovement.js instead.
//
// Repository port (adapters/rtdbMovementRepository.js):
//   loadReaderFacts(actor) -> {appUid, admin, onReadAccessList}
//   findMovement(type, key) -> the stored movement (Admin SDK) or null;
//                              key must be a valid movement key

/**
 * type: 'departure' | 'arrival'; key: a valid movement key. Resolves with
 * {movement: full view}, or null when there is none the caller may read
 * (the same answer as for no movement at all, so a key tells nothing about
 * others' movements).
 */
async function getFullMovement({ repository, policy, actor, type, key }) {
  // Both reads always, in parallel: the time to answer tells nothing about
  // whether a movement the caller may not see exists.
  const [facts, stored] = await Promise.all([
    repository.loadReaderFacts(actor),
    repository.findMovement(type, key),
  ]);
  const reader = readAccess(actor, policy, facts);
  if (!mayReadInFull(actor, reader, stored)) {
    return null;
  }
  return { movement: toFullView(type, key, stored) };
}

module.exports = { getFullMovement };
