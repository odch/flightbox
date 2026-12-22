'use strict';

const { LIST_LIMITS } = require('../domain/listQuery');
const {
  LIST_SCOPES, listScopeOf, scopeNeedsLoginAdmin, isAdmin,
} = require('../domain/listScope');
const {
  isListable, isOwnListable, frontierMs, cutWindow, mergeTies,
} = require('../domain/listWindow');
const { toListRow } = require('../domain/listView');
const { readAccess } = require('../domain/readAccess');
const { isSharedSession } = require('../domain/decideDelete');
const { associatedRefOf, associatedMovementView, refId } = require('../domain/associatedMovementView');

// Use case: the web app's movement list (GET /app/movements/list), a page
// of the newest movements of both types together or a span of time, for a
// Firebase user. Which rows (domain/listScope.js) and which fields of them
// (domain/listView.js) mirror what the app showed when it read the
// database itself, never more than the caller may read
// (domain/fullView.js, readView.js).
//
// Ports:
//   changeMarker.read()              -> version (number), read before any
//                                       movement, so a change after it is
//                                       never missed by the next poll
//   repository.loadReaderFacts(actor) -> {appUid, admin, onReadAccessList}
//   repository.loadLoginAdmin(actor) -> whether /logins/<uid>/admin is true
//                                       (the UI's admin flag; read once,
//                                       only where it chooses the scope or
//                                       the view)
//   repository.loadMovementAssociations([{type, key}])
//                                    -> Map refId -> stored association
//   listStore.newest(type, {owner, beforeMs, limit, after?})
//   listStore.between(type, {owner, fromMs, toMs, limit, after?})
//   listStore.at(type, {owner, ms, limit})
//                                    -> {rows: [[key, movement]], count,
//                                        last: {value, key} | null}
//                                       (adapters/rtdbMovementList.js)
//   listStore.findOwners([{type, key}]) -> Map refId -> createdBy
//
// Result: {ok: true, version, movements, next, truncated, skipped: {count,
// keys}, tieCuts: [{type, ms}]} or {ok: false, code: 'permission-denied',
// reason: 'shared-session'}. `skipped` (stored rows the list does not
// show) and `tieCuts` are for the log only.

const TYPES = Object.freeze(['departure', 'arrival']);
const MOVEMENT_KEY = /^[-0-9A-Za-z_]{1,128}$/;
// Keys of skipped rows named in the log of one request.
const MAX_SKIPPED_KEYS = 10;

const SHARED_SESSION = Object.freeze({ ok: false, code: 'permission-denied', reason: 'shared-session' });

// Counts a skipped row into `skipped` ({count, keys}), naming at most
// MAX_SKIPPED_KEYS of their keys (valid ones only).
const skipInto = skipped => key => {
  skipped.count += 1;
  if (skipped.keys.length < MAX_SKIPPED_KEYS && typeof key === 'string' && MOVEMENT_KEY.test(key)) {
    skipped.keys.push(key);
  }
};

const ignore = () => undefined;

// The rows of an answer the list shows, as {type, key, movement}; the
// others are counted as skipped (the adapter already dropped invalid keys
// and values that are no objects).
function keptRowsOf(type, answer, owner, skip) {
  for (let i = answer.rows.length; i < answer.count; i += 1) {
    skip(null);
  }
  const kept = [];
  answer.rows.forEach(([key, movement]) => {
    if (isListable(key, movement) && (owner === null || isOwnListable(movement, owner))) {
      kept.push({ type, key, movement });
    } else {
      skip(key);
    }
  });
  return kept;
}

// Reads one type down to `cap` kept rows: the first query, then follow-up
// queries after the last returned row while the type is not exhausted and
// unlisted rows took the place of listed ones (at most MAX_REFILLS). The
// frontier of a type that is not exhausted is where its read stopped.
async function readType({ listStore, query, owner, cap, limits, skip }, type) {
  const read = (limit, after) => (query.mode === 'page'
    ? listStore.newest(type, { owner, beforeMs: query.beforeMs, limit, ...(after ? { after } : {}) })
    : listStore.between(type, { owner, fromMs: query.fromMs, toMs: query.toMs, limit, ...(after ? { after } : {}) }));

  let asked = cap + 1;
  let answer = await read(asked);
  const kept = keptRowsOf(type, answer, owner, skip);
  let refills = 0;
  while (answer.count >= asked && kept.length < cap && refills < limits.MAX_REFILLS) {
    asked = cap + 1 - kept.length;
    refills += 1;
    answer = await read(asked, answer.last);
    kept.push(...keptRowsOf(type, answer, owner, skip));
  }

  if (answer.count < asked) {
    return { kept, exhausted: true, frontier: null };
  }
  const frontier = frontierMs(owner === null ? LIST_SCOPES.ALL : LIST_SCOPES.OWN, owner, answer.last);
  return frontier === null
    ? { kept, exhausted: true, frontier: null }
    : { kept, exhausted: false, frontier };
}

// The rows at the cut of the types whose frontier is the cut, read again
// (at most MAX_TIE per type; a longer tie group is cut and logged). Rows
// skipped there were counted by the first read already.
async function readTies({ listStore, owner, limits }, cut) {
  const tieCuts = [];
  const ties = await Promise.all(cut.tieTypes.map(async type => {
    const answer = await listStore.at(type, { owner, ms: cut.cutoffMs, limit: limits.MAX_TIE });
    if (answer.count >= limits.MAX_TIE) {
      tieCuts.push({ type, ms: cut.cutoffMs });
    }
    return keptRowsOf(type, answer, owner, ignore);
  }));
  return { ties: ties.flat(), tieCuts };
}

// Who created the associated movements of the result, for a caller who may
// not read all: the listed own rows and the partners outside the result,
// kept only where createdBy is exactly the caller's address.
async function ownersFor({ listStore, actor }, rows, associations) {
  const owners = new Map();
  const listed = new Set();
  rows.forEach(row => {
    listed.add(refId(row));
    if (row.movement.createdBy === actor.email) {
      owners.set(refId(row), row.movement.createdBy);
    }
  });
  const unlisted = new Map();
  rows.forEach(row => {
    const ref = associatedRefOf(associations.get(refId(row)));
    if (ref !== null && !listed.has(refId(ref))) {
      unlisted.set(refId(ref), ref);
    }
  });
  if (unlisted.size > 0) {
    const found = await listStore.findOwners([...unlisted.values()]);
    found.forEach((createdBy, id) => {
      if (createdBy === actor.email) {
        owners.set(id, createdBy);
      }
    });
  }
  return owners;
}

async function listMovementWindow({
  repository, listStore, changeMarker, policy, viewPolicy, limits = LIST_LIMITS,
}, { actor, query }) {
  if (isSharedSession(actor)) {
    return SHARED_SESSION;
  }
  const [version, facts] = await Promise.all([changeMarker.read(), repository.loadReaderFacts(actor)]);
  const skipped = { count: 0, keys: [] };
  let loginAdminRead = null;
  const loginAdmin = () => {
    if (loginAdminRead === null) {
      loginAdminRead = repository.loadLoginAdmin(actor);
    }
    return loginAdminRead;
  };
  const ui = scopeNeedsLoginAdmin(actor, policy, facts) ? { loginAdmin: await loginAdmin() } : {};
  const scope = listScopeOf(actor, policy, facts, ui);
  if (scope === LIST_SCOPES.NONE) {
    return { ok: true, version, movements: [], next: null, truncated: false, skipped, tieCuts: [] };
  }

  const owner = scope === LIST_SCOPES.OWN ? actor.email : null;
  const cap = query.mode === 'page' ? query.limit : limits.MAX_WINDOW;
  const low = query.mode === 'page' ? 0 : query.fromMs;
  const context = { listStore, query, owner, cap, limits, skip: skipInto(skipped) };

  const states = await Promise.all(TYPES.map(type => readType(context, type)));
  const cut = cutWindow({ types: { departure: states[0], arrival: states[1] }, cap, low });
  const { ties, tieCuts } = await readTies(context, cut);
  const rows = mergeTies(cut.rows, ties);

  const reader = readAccess(actor, policy, facts);
  const associations = rows.length > 0
    ? await repository.loadMovementAssociations(rows.map(({ type, key }) => ({ type, key })))
    : new Map();
  const owners = reader.all ? null : await ownersFor({ listStore, actor }, rows, associations);

  const admin = isAdmin(facts);
  // Where access is shared the UI's admin flag gives the full rows too
  // (domain/listView.js); read it only there, and only when it matters.
  const uiAdmin = viewPolicy.sharedAccess === true && !admin && rows.length > 0
    ? await loginAdmin()
    : false;
  const viewer = { admin, loginAdmin: uiAdmin, email: actor.email, emailVerified: actor.emailVerified === true };
  const movements = rows.map(row => toListRow(row.type, row.key, row.movement, {
    viewer,
    viewPolicy,
    association: associatedMovementView(associations.get(refId(row)), { reader, email: actor.email, owners }),
  }));

  const tieCut = tieCuts.length > 0;
  const next = cut.more ? cut.cutoffMs : null;
  const truncated = query.mode === 'page' ? tieCut : cut.more || tieCut;
  return { ok: true, version, movements, next, truncated, skipped, tieCuts };
}

module.exports = { listMovementWindow };
