# Instance sessions (`functions/sessions`)

Sessions this Flightbox instance issues itself, for instances that run without Firebase Authentication
(`firebaseAuth: false`, see `projects/Configuration.md`): Firebase Authentication runs globally, not in Europe.

**Verified, not issued yet.** Under `firebaseAuth: false` the API's authentication (`functions/api/http/appAuth.js`,
`functions/api/fbAuth.js`) verifies these sessions with `verifySession` against the Realtime Database store
(`functions/api/sessionIdentity.js`: a personal session is the uid of its e-mail key, guest and kiosk keep
`guest` and `kiosk`). Nothing issues or revokes them yet, and no scheduled function runs the cleanup: the sign-ins,
the sign-out, the token rotation and the cleanup follow (FA4).

## Model

- **Token**: 32 bytes of a CSPRNG, base64url without padding (43 characters). `issueSession` hands it out once; it is
  never stored or logged. A malformed token is refused before any database read.
- **Key**: the database keeps the record under the SHA-256 of the token in hex, `/sessions/<64 hex>`, so a copy of
  the database signs no one in. Every store checks a key to be 64 hex characters before it uses it.
- **Kinds**: `personal` (the central login; the verified, normalized e-mail is the identity, the login's `sub` is
  kept for information only) and the shared kinds `guest` and `kiosk` (no e-mail, no sub).
- **Lifetime**: at most 30 days after creation, and 7 days after the last use. The last use is written only when it
  is an hour old or older (at most 24 writes per session and day). An expired or malformed record verifies as no
  session and is removed (best effort).
- **Record**: `{kind, email?, sub?, createdAt, lastUsedAt, expiresAt}` (ms). `expiresAt` is derived from
  `createdAt` and `lastUsedAt` and stored for the cleanup's query; a record whose stored `expiresAt` is not the
  derived one is malformed, so the cleanup and `verifySession` decide alike. So is a record written more than
  5 minutes (`MAX_CLOCK_SKEW_MS`, the clocks of two instances) after the verifying instance's now: it cannot outlive
  the 30 days.
- **View** (what `issueSession` and `verifySession` give): `{kind, email?, sub?, createdAt, lastUsedAt, expiresAt,
  absoluteExpiresAt}`. `expiresAt` is the current end and moves out with every use; `absoluteExpiresAt` is the end
  no use extends. A client keeps the token until `absoluteExpiresAt` and learns the current end from a verify.

## Layout

- `domain/`: the token and key (`sessionToken.js`), the kinds, validation, lifetime and the session view
  (`session.js`), `InvalidSessionRequest` (`errors.js`).
- `application/`: one use case per file, `issueSession`, `verifySession`, `revokeSession` (sign-out),
  `revokeSessionsOfKind` (guest/kiosk token rotation) and `cleanupExpiredSessions`; the batches of the last two in
  `batches.js`.
- `adapters/`: the store in the Realtime Database (`rtdbSessionStore.js`, Admin SDK; indexes `kind` and
  `expiresAt` in `firebase-rules-template.json`, closed to every client) and in memory (`memorySessionStore.js`).
  Both keep one contract (`adapters/testing/sessionStoreContract.js`), run in the functions jest run (memory) and on
  the database emulator in `npm run test:rules` (`test/rules/sessionStore.rules.js`).

## Ports

The use cases take their ports as arguments:

- `now()`: the clock, in ms (`issueSession`, `verifySession`, `cleanupExpiredSessions`).
- `randomBytes(n)`: `n` bytes of a CSPRNG, `crypto.randomBytes` (`issueSession`).
- `onFailure(error)`, optional: hears of a failed best-effort removal or touch in `verifySession` (to log it);
  what it throws is dropped.
- `store`, by session key (64 lower-case hex; every method rejects any other key before it touches the data):
  - `create(key, record)` stores the record;
  - `get(key)` resolves to the record or null;
  - `touch(key, {lastUsedAt, expiresAt})` sets these fields of a stored record and creates nothing where none is
    stored (a session revoked meanwhile stays revoked);
  - `remove(key)` removes it, idempotent;
  - `listKeysOfKind(kind, limit)` and `listExpiredKeys(nowMs, limit)` resolve to `{keys, listed}`: of the first
    `limit` entries of that kind, or whose stored `expiresAt` is `nowMs` or earlier (in the Realtime Database's
    order: missing, booleans, then numbers), the session keys. Entries under a name that is no session key are
    removed (they verify no one, but would hold the first places of every listing); `listed` counts them too, so
    a page of them is not taken for the end;
  - `removeAll(keys)` removes them all at once.
