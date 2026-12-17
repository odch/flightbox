'use strict';

const {
  HISTORY_LENGTH,
  statusChangeOf,
  statusRecord,
  statusHistoryFromStore,
} = require('../domain/aerodromeStatus');

// Use cases of the admin page of the aerodrome status: the last changes
// and a new one, which becomes the current status.
//
// Store port (adapters/rtdbStatusStore.js):
//   latest(count)  -> the `count` newest stored changes by time | null
//   add(record)    -> the key of the new change
// Authors port (adapters/rtdbAuthors.js):
//   nameOf(uid)    -> {firstname, lastname} of the profile, null if none
//
// Results: {ok: true, ...} or {ok: false, validationErrors}.

async function loadStatusHistory({ store }) {
  return { ok: true, history: statusHistoryFromStore(await store.latest(HISTORY_LENGTH)) };
}

async function changeStatus({ store, authors, actor, input, now }) {
  const { change, validationErrors } = statusChangeOf(input);
  if (validationErrors) {
    return { ok: false, validationErrors };
  }
  const author = await authors.nameOf(actor.uid);
  const record = statusRecord({ change, actor, author, now: now() });
  const key = await store.add(record);
  return { ok: true, entry: statusHistoryFromStore({ [key]: record })[0] };
}

module.exports = { loadStatusHistory, changeStatus };
