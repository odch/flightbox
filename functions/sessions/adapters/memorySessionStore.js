'use strict';

const { isSessionKey } = require('../domain/sessionToken');
const {
  checkedKey, checkedKeys, checkedLimit, checkedSharedKind, grantOfStored,
} = require('./storeArguments');

// The session store in memory (../README.md, Ports, documents the
// port), for the specs and the composition of tests. It keeps the same
// contract as the Realtime Database store
// (testing/sessionStoreContract.js). It hands out copies only.

const copy = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

// The order of the Realtime Database's orderByChild: a missing value
// first, then booleans, then numbers; anything else after every number
// (never listed as expired).
function expiryRank(expiresAt) {
  if (expiresAt === undefined || expiresAt === null) {
    return [0, 0];
  }
  if (typeof expiresAt === 'boolean') {
    return [1, expiresAt ? 1 : 0];
  }
  return typeof expiresAt === 'number' ? [2, expiresAt] : [3, 0];
}

const compareRanks = ([a1, a2], [b1, b2]) => (a1 - b1) || (a2 - b2);

// The Realtime Database's order of keys: those that read as a 32-bit
// integer first, by value, then the others as strings.
const INT32_KEY = /^-?(0|[1-9][0-9]*)$/;
const asInt32 = key => (INT32_KEY.test(key) && Number(key) === (Number(key) | 0) ? Number(key) : null);
function compareKeys(a, b) {
  const [ia, ib] = [asInt32(a), asInt32(b)];
  if (ia !== null || ib !== null) {
    return ia === null ? 1 : ib === null ? -1 : ia - ib;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

const recordOf = value => (value !== null && typeof value === 'object' ? value : {});

// `accessTokens`: {guest?, kiosk?}, the access tokens of the shared kinds
// (in the database /settings/<kind>AccessToken), which currentGrant
// hashes; setAccessToken changes one (a rotation).
function createMemorySessionStore({ records = {}, accessTokens = {} } = {}) {
  const stored = new Map(Object.entries(copy(records)));
  const tokens = { ...accessTokens };

  // The first `limit` of the entries in that order, as the Realtime
  // Database store lists them: the session keys among them, and the
  // entries under any other name removed (see rtdbSessionStore.js).
  function listed(entries, limit) {
    const first = entries.slice(0, limit).map(([key]) => key);
    const keys = first.filter(isSessionKey);
    first.filter(key => !isSessionKey(key)).forEach(key => stored.delete(key));
    return { keys, listed: first.length };
  }

  return {
    async create(key, record) {
      stored.set(checkedKey(key), copy(record));
    },

    async get(key) {
      const record = stored.get(checkedKey(key));
      return record === undefined ? null : copy(record);
    },

    async touch(key, { lastUsedAt, expiresAt }) {
      const record = stored.get(checkedKey(key));
      if (record !== undefined) {
        stored.set(key, { ...record, lastUsedAt, expiresAt });
      }
    },

    async remove(key) {
      stored.delete(checkedKey(key));
    },

    async listKeysOfKind(kind, limit) {
      checkedLimit(limit);
      const entries = [...stored.entries()]
        .filter(([, record]) => recordOf(record).kind === kind)
        .sort(([a], [b]) => compareKeys(a, b));
      return listed(entries, limit);
    },

    async listExpiredKeys(nowMs, limit) {
      checkedLimit(limit);
      const limitRank = expiryRank(nowMs);
      const entries = [...stored.entries()]
        .map(([key, record]) => [key, expiryRank(recordOf(record).expiresAt)])
        .filter(([, rank]) => compareRanks(rank, limitRank) <= 0)
        .sort(([keyA, rankA], [keyB, rankB]) => compareRanks(rankA, rankB) || compareKeys(keyA, keyB));
      return listed(entries, limit);
    },

    async removeAll(keys) {
      checkedKeys(keys).forEach(key => stored.delete(key));
    },

    async currentGrant(kind) {
      return grantOfStored(tokens[checkedSharedKind(kind)]);
    },

    // Sets (or with null removes) the access token of a shared kind
    setAccessToken(kind, accessToken) {
      tokens[checkedSharedKind(kind)] = accessToken;
    },

    // Everything stored ({key: record}), a copy
    contents() {
      return copy(Object.fromEntries(stored));
    },
  };
}

module.exports = { createMemorySessionStore };
