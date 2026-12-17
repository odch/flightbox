'use strict';

const { messageOf, messageRecord, messagesFromStore } = require('../domain/message');

// Use cases of the contact form: anybody signed in sends a message, the
// admins read them (and remove one, e.g. before the retention period of
// scheduledCleanupMessages ends).
//
// Store port (adapters/rtdbMessageStore.js):
//   loadAll()     -> the stored messages | null
//   add(record)   -> the key of the new message
//   remove(key)   -> removes the message, if there is one
//
// Results: {ok: true, ...} or {ok: false, validationErrors}.

async function sendMessage({ store, input, now }) {
  const { message, validationErrors } = messageOf(input);
  if (validationErrors) {
    return { ok: false, validationErrors };
  }
  const key = await store.add(messageRecord(message, now()));
  return { ok: true, key };
}

async function listMessages({ store }) {
  return { ok: true, messages: messagesFromStore(await store.loadAll()) };
}

async function removeMessage({ store, key }) {
  await store.remove(key);
  return { ok: true };
}

module.exports = { sendMessage, listMessages, removeMessage };
