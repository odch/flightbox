'use strict';

const { toReadView } = require('../domain/readView');
const { readAccess, ownsMovements, isCreatedBy } = require('../domain/readAccess');
const { associatedRefOf, associatedMovementView, refId, timeOf } = require('../domain/associatedMovementView');
const { landingFeePayable } = require('../domain/paymentOptions');
const { isSharedSession } = require('../domain/decideDelete');
const { CODES, REASONS } = require('../domain/reasons');

// Use case: the movements of a period for a caller (GET /app/movements),
// for API clients such as the Open Digital MCP hub; the web app has its own
// list (listMovementWindow.js). viewsOf also gives getMovement.js its view
// for tokens of the central login.
//
// Repository port (functions/movements/adapters/rtdbMovementRepository.js);
// the reads are the server's (Admin SDK): they give everything asked for,
// whoever created it, and the database rules filter nothing, so this use
// case alone decides what reaches the caller:
//   loadReaderFacts(actor)    -> {appUid, admin, onReadAccessList}
//   listMovements(type, {fromMs, toMs, owner, limit})
//                             -> [[key, movement]], newest first: every
//                                movement of the type in the period, or
//                                with owner every one whose
//                                createdBy_orderKey lies in the owner's
//                                range for the period (also another
//                                address's whose order keys sort into it)
//   loadMovementAssociations([{type, key}])
//                             -> Map refId -> stored /movementAssociations
//                                entry (absent: none stored or unread),
//                                read by the server (the node is locked
//                                for clients); the domain decides which
//                                keys go out
//   findMovementOwners([{type, key}])
//                             -> Map refId -> createdBy, whoever created
//                                them (none stored or unread: left out)
//   findMovementTimes([{type, key}])
//                             -> Map refId -> time (ms since the epoch),
//                                read by the server for the order alone
//                                (missing ones left out)
//   loadBasedAircraft()       -> Set of the registrations of the club and
//                                home-base aircraft (/settings/aircrafts)
//
// As in the app: pilots get their own movements; admins and the logins
// with read access (and everyone where access is shared) all of them, those
// of others without personal data (domain/readView.js). Each with its
// `associatedMovement` (domain/associatedMovementView.js): whether
// Flightbox paired it, and with which movement if the caller may read
// that one, and whether it lies before or after it; and `homeBase`, whether
// its aircraft is based at the aerodrome (a club or home-base aircraft, as
// the landing fee and the pairing see it); an arrival also with
// `landingFeePayable`, whether its pilot pays the landing fee in Flightbox
// (domain/paymentOptions.js: not a based aircraft's unless homebasePayment). With `mine`, everyone gets only their own movements (the
// pilot app pairs its flights from them): an admin's list is then read by
// owner like a pilot's, so it is complete and small.
// Guest and kiosk get nothing (403 shared-session), as on the web app's
// list: their sessions are shared, so nobody's movements are theirs to list.
//
// Exactly what the database rules let the caller read while the API read
// as the caller (domain/readAccess.js): all (readAccess, the rules'
// CAN_SEE_ALL_MOVEMENTS), or own, a movement created with exactly the
// caller's address (isCreatedBy; letter case counts, as in the rules'
// item read), and only by a caller who can own movements (ownsMovements:
// where logins are personal a verified address). Each row of the owner
// query is checked: its range holds the order keys of other addresses
// that begin with the caller's too. The key of an associated movement
// goes to such a caller only where that movement is exactly its own.

const MAX_PER_TYPE = 200;
const TYPES = Object.freeze(['departure', 'arrival']);

const timestampOf = (movement) => -movement.negativeTimestamp;

/**
 * from, to: ms since the epoch (from <= to); types: subset of TYPES; mine:
 * only the caller's own movements, also for those who may see all.
 * Resolves with {movements: [view], truncated}, views sorted by dateTime,
 * or {ok: false, code: 'permission-denied', reason: 'shared-session'} for
 * guest and kiosk.
 */
async function listMovements({
  repository, policy, actor, fromMs, toMs, types = TYPES, limit = MAX_PER_TYPE, mine = false,
}) {
  if (isSharedSession(actor)) {
    return { ok: false, code: CODES.PERMISSION_DENIED, reason: REASONS.SHARED_SESSION };
  }
  const reader = readAccess(actor, policy, await repository.loadReaderFacts(actor));
  const ownOnly = mine || !reader.all;
  // Own movements are those created with the caller's e-mail; a caller
  // without one has none, nor where logins are personal a caller whose
  // address is not verified (it may be another pilot's). Tokens of the
  // central login always carry a verified address.
  if (ownOnly && !ownsMovements(actor, policy)) {
    return { movements: [], truncated: false };
  }
  const owner = ownOnly ? actor.email : null;

  let truncated = false;
  const lists = await Promise.all(types.map(async (type) => {
    const entries = await repository.listMovements(type, { fromMs, toMs, owner, limit: limit + 1 });
    if (entries.length > limit) {
      truncated = true;
    }
    return entries
      .slice(0, limit)
      // The period: the query bounds already do this. The owner: the
      // owner query's range also holds other addresses' rows, and nothing
      // filters what the server reads.
      .filter(([, movement]) => typeof movement.negativeTimestamp === 'number'
        && timestampOf(movement) >= fromMs && timestampOf(movement) <= toMs
        && (!ownOnly || isCreatedBy(movement, actor.email)))
      .map(([key, movement]) => ({ type, key, movement }));
  }));

  const movements = (await viewsOf({ repository, policy, reader, actor, listed: lists.flat() }))
    .sort((a, b) => String(a.dateTime).localeCompare(String(b.dateTime)));
  return { movements, truncated };
}

/**
 * The read views (domain/readView.js) of `listed` ([{type, key, movement}],
 * movements the caller may read, as the use cases decided: `reader` from
 * domain/readAccess.js), each with its associatedMovement, in the order
 * given.
 */
async function viewsOf({ repository, policy, reader, actor, listed }) {
  if (listed.length === 0) {
    return [];
  }
  const [associations, based] = await Promise.all([
    repository.loadMovementAssociations(listed.map(({ type, key }) => ({ type, key }))),
    repository.loadBasedAircraft(),
  ]);
  const [owners, times] = await Promise.all([
    reader.all ? null : associatedOwners(repository, listed, associations, actor),
    associatedTimes(repository, listed, associations),
  ]);
  return listed.map(({ type, key, movement }) => {
    const homeBase = isBasedHere(movement, based);
    const view = {
      ...toReadView(type, key, movement, actor.email),
      homeBase,
      ...(type === 'arrival' ? { landingFeePayable: landingFeePayable(policy, homeBase) } : {}),
    };
    const associatedMovement = associatedMovementView(
      associations.get(refId({ type, key })), { reader, email: actor.email, owners, at: timeOf(movement), times });
    return associatedMovement === null ? view : { ...view, associatedMovement };
  });
}

// The movement's aircraft is a club or home-base aircraft of the aerodrome.
const isBasedHere = (movement, based) =>
  typeof movement.immatriculation === 'string' && based.has(movement.immatriculation);

// The associated movements not in `listed` ({type, key} by refId).
function unlistedRefs(listed, associations) {
  const ids = new Set(listed.map(({ type, key }) => refId({ type, key })));
  const missing = new Map();
  associations.forEach(stored => {
    const ref = associatedRefOf(stored);
    if (ref !== null && !ids.has(refId(ref))) {
      missing.set(refId(ref), ref);
    }
  });
  return [...missing.values()];
}

// When the associated movements of the listed ones were: those in the list
// are known; the others are read by the server (the caller learns only
// whether each lies before or after, domain/associatedMovementView.js).
async function associatedTimes(repository, listed, associations) {
  const times = new Map(listed.map(({ type, key, movement }) => [refId({ type, key }), timeOf(movement)]));
  const missing = unlistedRefs(listed, associations);
  if (missing.length > 0) {
    const found = await repository.findMovementTimes(missing);
    found.forEach((ms, id) => times.set(id, ms));
  }
  return times;
}

// For a caller who may not see all: the associated movements of the
// listed ones that are the caller's own, by refId (-> createdBy). Those in
// the list are known; who created the others the server reads, one small
// read each (the repository bounds how many run at once), whoever created
// them. Only a movement created with exactly the caller's address is kept
// (the rules' item read); the others stay unknown, which the domain takes
// as not readable.
async function associatedOwners(repository, listed, associations, actor) {
  const owners = new Map();
  const keepOwn = (id, createdBy) => {
    if (isCreatedBy({ createdBy }, actor.email)) {
      owners.set(id, createdBy);
    }
  };
  listed.forEach(({ type, key, movement }) => keepOwn(refId({ type, key }), movement.createdBy));
  const missing = unlistedRefs(listed, associations);
  if (missing.length > 0) {
    const found = await repository.findMovementOwners(missing);
    found.forEach((createdBy, id) => keepOwn(id, createdBy));
  }
  return owners;
}

module.exports = { listMovements, viewsOf, MAX_PER_TYPE, TYPES };
