'use strict';

const { toReadView, isOwnMovement } = require('../domain/readView');
const { readAccess } = require('../domain/readAccess');
const { associatedRefOf, associatedMovementView, refId } = require('../domain/associatedMovementView');

// Use case: the movements of a period for a caller (GET /app/movements),
// for API clients such as the Open Digital MCP hub; the app reads the
// database directly. viewsOf also gives getMovement.js its view.
//
// Repository port (functions/movements/adapters/rtdbMovementRepository.js):
//   loadReaderFacts(actor)    -> {appUid, admin, onReadAccessList}
//   listMovements(type, {fromMs, toMs, owner, limit},
//                 caller {uid, email, emailVerified})
//                             -> [[key, movement]], newest first
//   loadMovementAssociations([{type, key}], caller)
//                             -> Map refId -> stored /movementAssociations
//                                entry (absent: none stored or unread)
//   findMovementOwners([{type, key}], caller)
//                             -> Map refId -> createdBy, of those the
//                                caller may read (others left out)
//
// As in the app: pilots get their own movements; admins and the logins
// with read access (and everyone where access is shared) all of them, those
// of others without personal data (domain/readView.js). Each with its
// `associatedMovement` (domain/associatedMovementView.js): whether
// Flightbox paired it, and with which movement if the caller may read
// that one. With `mine`, everyone gets only their own movements (the
// pilot app pairs its flights from them): an admin's list is then read by
// owner like a pilot's, so it is complete and small.

const MAX_PER_TYPE = 200;
const TYPES = Object.freeze(['departure', 'arrival']);

const timestampOf = (movement) => -movement.negativeTimestamp;

/**
 * from, to: ms since the epoch (from <= to); types: subset of TYPES; mine:
 * only the caller's own movements, also for those who may see all.
 * Resolves with {movements: [view], truncated}, views sorted by dateTime.
 */
async function listMovements({
  repository, policy, actor, fromMs, toMs, types = TYPES, limit = MAX_PER_TYPE, mine = false,
}) {
  const reader = readAccess(actor, policy, await repository.loadReaderFacts(actor));
  const ownOnly = mine || !reader.all;
  // Own movements are those created with the caller's e-mail; a caller
  // without one (guest, kiosk) has none.
  if (ownOnly && !actor.email) {
    return { movements: [], truncated: false };
  }
  const owner = ownOnly ? actor.email : null;
  const caller = { uid: reader.uid, email: actor.email, emailVerified: actor.emailVerified === true };

  let truncated = false;
  const lists = await Promise.all(types.map(async (type) => {
    const entries = await repository.listMovements(type, { fromMs, toMs, owner, limit: limit + 1 }, caller);
    if (entries.length > limit) {
      truncated = true;
    }
    return entries
      .slice(0, limit)
      // The query bounds already do this; a second check costs nothing.
      .filter(([, movement]) => typeof movement.negativeTimestamp === 'number'
        && timestampOf(movement) >= fromMs && timestampOf(movement) <= toMs
        && (!ownOnly || isOwnMovement(movement, actor.email)))
      .map(([key, movement]) => ({ type, key, movement }));
  }));

  const movements = (await viewsOf({ repository, reader, actor, caller, listed: lists.flat() }))
    .sort((a, b) => String(a.dateTime).localeCompare(String(b.dateTime)));
  return { movements, truncated };
}

/**
 * The read views (domain/readView.js) of `listed` ([{type, key, movement}],
 * movements the caller may read: `reader` from domain/readAccess.js), each
 * with its associatedMovement, in the order given.
 */
async function viewsOf({ repository, reader, actor, caller, listed }) {
  if (listed.length === 0) {
    return [];
  }
  const associations = await repository.loadMovementAssociations(listed.map(({ type, key }) => ({ type, key })), caller);
  const owners = reader.all ? null : await associatedOwners(repository, listed, associations, caller);
  return listed.map(({ type, key, movement }) => {
    const view = toReadView(type, key, movement, actor.email);
    const associatedMovement = associatedMovementView(
      associations.get(refId({ type, key })), { reader, email: actor.email, owners });
    return associatedMovement === null ? view : { ...view, associatedMovement };
  });
}

// For a caller who may not see all: who created the associated movements
// of the listed ones. Those in the list are known (the caller's own); the
// others are read as the caller, one small read each (the repository
// bounds how many run at once). Those the caller may not read stay
// unknown, which the domain takes as not readable.
async function associatedOwners(repository, listed, associations, caller) {
  const owners = new Map(listed.map(({ type, key, movement }) => [refId({ type, key }), movement.createdBy]));
  const missing = new Map();
  associations.forEach(stored => {
    const ref = associatedRefOf(stored);
    if (ref !== null && !owners.has(refId(ref))) {
      missing.set(refId(ref), ref);
    }
  });
  if (missing.size > 0) {
    const found = await repository.findMovementOwners([...missing.values()], caller);
    found.forEach((createdBy, id) => owners.set(id, createdBy));
  }
  return owners;
}

module.exports = { listMovements, viewsOf, MAX_PER_TYPE, TYPES };
