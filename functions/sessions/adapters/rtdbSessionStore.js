'use strict';

const { getDatabase } = require('firebase-admin/database');
const { isSessionKey } = require('../domain/sessionToken');
const { checkedKey, checkedKeys, checkedLimit } = require('./storeArguments');

// The session store in the Realtime Database (../README.md, Ports,
// documents the port): /sessions/<session key> = record. Written and read
// by the functions alone (Admin SDK); the rules give clients no access.
// Indexed by kind (revoking the guest or kiosk sessions) and expiresAt
// (the cleanup) in firebase-rules-template.json. Every key is checked to
// be 64 hex characters before it becomes part of a path.
//
// A listing removes the entries it meets under a name that is no session
// key (only an Admin SDK writer can put one there): they verify no one,
// but they would take the first places of every later listing and keep
// the sessions after them from being listed. Their names come from the
// database itself, children of the fixed node, never from a caller.

const PATH = 'sessions';

function createRtdbSessionStore({ db = getDatabase } = {}) {
  const sessions = () => db().ref(PATH);
  const session = key => db().ref(`${PATH}/${checkedKey(key)}`);

  async function listed(query, limit) {
    const snapshot = await query.limitToFirst(limit).once('value');
    const keys = [];
    const strays = [];
    snapshot.forEach((entry) => {
      (isSessionKey(entry.key) ? keys : strays).push(entry.key);
    });
    if (strays.length > 0) {
      await sessions().update(Object.fromEntries(strays.map(name => [name, null])));
    }
    return { keys, listed: keys.length + strays.length };
  }

  return {
    async create(key, record) {
      await session(key).set(record);
    },

    async get(key) {
      const snapshot = await session(key).once('value');
      const record = snapshot.val();
      return record === undefined ? null : record;
    },

    // A transaction, so that a session revoked meanwhile is not brought
    // back as a record of the two fields alone. The first run may see
    // null before the server's value is known; writing null there is
    // checked against the server like any other value.
    async touch(key, { lastUsedAt, expiresAt }) {
      await session(key).transaction(current => (
        current === null ? null : { ...current, lastUsedAt, expiresAt }
      ), undefined, false);
    },

    async remove(key) {
      await session(key).remove();
    },

    async listKeysOfKind(kind, limit) {
      checkedLimit(limit);
      return listed(sessions().orderByChild('kind').equalTo(kind), limit);
    },

    async listExpiredKeys(nowMs, limit) {
      checkedLimit(limit);
      return listed(sessions().orderByChild('expiresAt').endAt(nowMs), limit);
    },

    // One multi-path update: all keys or none
    async removeAll(keys) {
      checkedKeys(keys);
      if (keys.length === 0) {
        return;
      }
      await sessions().update(Object.fromEntries(keys.map(key => [key, null])));
    },
  };
}

module.exports = { createRtdbSessionStore, PATH };
