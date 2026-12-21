'use strict';

// Test helper (specs only, never required by deployed code): the setup of
// the use case specs: a fake clock (ms), the CSPRNG of Node as the
// randomBytes port, and the in-memory store, whose contents the specs
// read.

const crypto = require('crypto');
const { issueSession } = require('../issueSession');
const { verifySession } = require('../verifySession');
const { IDLE_LIFETIME_MS } = require('../../domain/session');
const { createMemorySessionStore } = require('../../adapters/memorySessionStore');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const T0 = Date.parse('2027-01-10T08:00:00.000Z');
const SUB = 'b3c1d0e2-5f6a-4b7c-8d9e-0f1a2b3c4d5e';
const PERSONAL = Object.freeze({ kind: 'personal', email: 'Pilot@Example.com', sub: SUB });

const STORE_METHODS = Object.freeze([
  'create', 'get', 'touch', 'remove', 'listKeysOfKind', 'listExpiredKeys', 'removeAll',
]);

function setup({ store = createMemorySessionStore() } = {}) {
  const clock = { at: T0 };
  const now = () => clock.at;
  const randomBytes = jest.fn(size => crypto.randomBytes(size));
  const ports = { store, now, randomBytes };
  return {
    clock,
    store,
    ports,
    issue: request => issueSession({ ...ports, request }),
    verify: (token, onFailure) => verifySession({ store, now, token, onFailure }),
  };
}

// A store whose every method is a jest.fn around the memory store's
function spiedStore(records) {
  const inner = createMemorySessionStore({ records });
  const store = { contents: () => inner.contents() };
  STORE_METHODS.forEach(method => {
    store[method] = jest.fn((...args) => inner[method](...args));
  });
  return store;
}

const sessionRecord = (kind, createdAt, extra = {}) => ({
  kind, createdAt, lastUsedAt: createdAt, expiresAt: createdAt + IDLE_LIFETIME_MS, ...extra,
});

const keyOf = n => n.toString(16).padStart(64, '0');

const randomToken = () => crypto.randomBytes(32).toString('base64url');

module.exports = {
  MINUTE, HOUR, DAY, T0, SUB, PERSONAL, setup, spiedStore, sessionRecord, keyOf, randomToken,
};
