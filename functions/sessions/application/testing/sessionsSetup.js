'use strict';

// Test helper (specs only, never required by deployed code): the setup of
// the use case specs: a fake clock (ms), the CSPRNG of Node as the
// randomBytes port, and the in-memory store, whose contents the specs
// read.

const crypto = require('crypto');
const { issueSession } = require('../issueSession');
const { verifySession } = require('../verifySession');
const { IDLE_LIFETIME_MS } = require('../../domain/session');
const { grantOf } = require('../../domain/sessionToken');
const { createMemorySessionStore } = require('../../adapters/memorySessionStore');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const T0 = Date.parse('2027-01-10T08:00:00.000Z');
const SUB = 'b3c1d0e2-5f6a-4b7c-8d9e-0f1a2b3c4d5e';
const PERSONAL = Object.freeze({ kind: 'personal', email: 'Pilot@Example.com', sub: SUB });
// The access tokens of the guest and kiosk sign-ins the memory store
// starts with, and the requests of sessions bound to them
const ACCESS_TOKENS = Object.freeze({ guest: 'guest-access-token', kiosk: 'kiosk-access-token' });
const GUEST = Object.freeze({ kind: 'guest', grant: grantOf(ACCESS_TOKENS.guest) });
const KIOSK = Object.freeze({ kind: 'kiosk', grant: grantOf(ACCESS_TOKENS.kiosk) });

const STORE_METHODS = Object.freeze([
  'create', 'get', 'touch', 'remove', 'listKeysOfKind', 'listExpiredKeys', 'removeAll', 'currentGrant',
]);

function setup({ store = createMemorySessionStore({ accessTokens: ACCESS_TOKENS }) } = {}) {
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
  const inner = createMemorySessionStore({ records, accessTokens: ACCESS_TOKENS });
  const store = {
    contents: () => inner.contents(),
    setAccessToken: (kind, accessToken) => inner.setAccessToken(kind, accessToken),
  };
  STORE_METHODS.forEach(method => {
    store[method] = jest.fn((...args) => inner[method](...args));
  });
  return store;
}

// A record as issueSession writes it (a shared one bound to ACCESS_TOKENS)
const sessionRecord = (kind, createdAt, extra = {}) => ({
  kind,
  ...(kind === 'guest' ? { grant: GUEST.grant } : {}),
  ...(kind === 'kiosk' ? { grant: KIOSK.grant } : {}),
  createdAt,
  lastUsedAt: createdAt,
  expiresAt: createdAt + IDLE_LIFETIME_MS,
  ...extra,
});

const keyOf = n => n.toString(16).padStart(64, '0');

const randomToken = () => crypto.randomBytes(32).toString('base64url');

module.exports = {
  MINUTE, HOUR, DAY, T0, SUB, PERSONAL, ACCESS_TOKENS, GUEST, KIOSK, setup, spiedStore, sessionRecord, keyOf, randomToken,
};
