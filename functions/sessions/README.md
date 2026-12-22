# Instance sessions (`functions/sessions`)

Sessions this Flightbox instance issues itself, for instances that run without Firebase Authentication
(`firebaseAuth: false`, see `projects/Configuration.md`): Firebase Authentication runs globally, not in Europe.

Under `firebaseAuth: false` this instance issues, verifies, revokes and cleans up these sessions itself and never
calls Firebase Authentication:

- **Issued** by the sign-ins: the central login's (`functions/centralSignIn`, `POST /auth/central` and
  `/auth/central/token`: a personal session of the login's verified address and its `sub`), the guest and kiosk
  sign-ins of the `auth` function (`functions/auth/sessionSignIn.js`: a guest or kiosk session after the same check
  of the access token, bound to it; `static` is refused) and the Cypress test sign-in
  (`functions/auth/createTestEmailToken.js`).
  Every one answers `{sessionToken, expiresAt, absoluteExpiresAt, kind}` (ms), `Cache-Control: no-store`, without a
  `token` key (`functions/sessions/http/sessionAnswer.js`).
- **Verified** by the API's authentication (`functions/api/http/appAuth.js`, `functions/api/fbAuth.js`) with
  `verifySession` (`functions/api/sessionIdentity.js`: a personal session is the uid of its e-mail key, guest and
  kiosk keep `guest` and `kiosk`). `GET /users/me/session` (`functions/account`) tells the web app who its session
  is: `identity: {uid, email|null, emailVerified, kind, expiresAt, absoluteExpiresAt}` from the verified session;
  the web app keeps it with the token (`src/util/sessionAuthClient.ts`).
- **Signed out** with `POST /auth/session/sign-out` (also under `/api`; `http/signOutRoutes.js`, registered only in
  this mode): the bearer's session alone, 204 also for an unknown or expired one. A sign-out at the central login
  ends no instance session (no back-channel).
- **Ended by kind** when the guest or kiosk access token rotates: every verify of a guest or kiosk session compares
  the token it was issued with to the current one (the grant, see Model), so a rotation ends them all at once. The
  trigger (`functions/auth/revokeSharedSessionsOnTokenRotation.js`) then removes them (`revokeSessionsOfKind`) as
  cleanup; what it does not remove is refused all the same.
- **Cleaned up** hourly by the scheduled `cleanupExpiredSessions` (`functions/auth/cleanupExpiredSessions.js`, which
  also prunes the counterpart check limits of the pilot app); it logs counts only.

The mode is decided once per function (`functions/api/http/authMode.js` `configuredAuthMode`: the project config, or
the generated file alone where it says `false`, as `functions/index.js` decides its exports), and
`functions/index.js` exports the functions of the mode (`projects/Configuration.md`, `firebaseAuth`).

## Model

- **Token**: 32 bytes of a CSPRNG, base64url without padding (43 characters). `issueSession` hands it out once; it is
  never stored or logged. A malformed token is refused before any database read.
- **Key**: the database keeps the record under the SHA-256 of the token in hex, `/sessions/<64 hex>`, so a copy of
  the database signs no one in. Every store checks a key to be 64 hex characters before it uses it.
- **Kinds**: `personal` (the central login; the verified, normalized e-mail is the identity, the login's `sub` is
  kept for information only) and the shared kinds `guest` and `kiosk` (no e-mail, no sub).
- **Grant** (guest and kiosk only): the SHA-256 (with a fixed prefix, `domain/sessionToken.js` `grantOf`) of the
  access token the sign-in checked (`/settings/guestAccessToken`, `/settings/kioskAccessToken`). Such a session is
  live only while the grant of the current access token of its kind is the same (one read per verify); otherwise it
  verifies as no session and is removed. So a rotation (or removal) of the token ends every session issued with the
  old one at once, however many there are, also one a sign-in wrote after the rotation with the token it had
  checked before. A rotation back to an earlier token would let its sessions that were not removed yet live again.
- **Lifetime**: at most 30 days after creation, and 7 days after the last use. The last use is written only when it
  is an hour old or older (at most 24 writes per session and day). An expired or malformed record verifies as no
  session and is removed (best effort).
- **Record**: `{kind, email?, sub?, grant?, createdAt, lastUsedAt, expiresAt}` (ms; `grant` on the shared kinds
  alone, required there). `expiresAt` is derived from `createdAt` and `lastUsedAt` and stored for the cleanup's
  query; a record whose stored `expiresAt` is not the derived one is malformed, so the cleanup and `verifySession`
  decide alike. So is a record written more than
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
- `index.js`: `createInstanceSessions({store, now, randomBytes})`, the use cases bound to their ports for the
  composition roots (default: the Realtime Database store, `Date.now`, `crypto.randomBytes`).
- `http/`: the sign-out route (`signOutRoutes.js`) of the api function, the answer of every sign-in that issues a
  session (`sessionAnswer.js`) and the store errors as they may be logged, without session keys
  (`loggableStoreError.js`).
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
  - `removeAll(keys)` removes them all at once;
  - `currentGrant(kind)` (guest or kiosk; any other kind is refused) resolves to the grant of the current access
    token of that kind, or null where none is set (the Realtime Database store reads `/settings/<kind>AccessToken`,
    its only read outside `/sessions`; the memory store takes `accessTokens`). Each adapter's spec covers it; the
    emulator runs cover it end to end (`test/rules/sessionAuth.rules.js`, `test/rules/sessionIssuing.rules.js`).
