# Migration to the e-mail keys of session mode (`tasks/migrateToSessionKeys`)

An instance that switches to `firebaseAuth: false` (`projects/Configuration.md`, `firebaseAuth`) identifies a pilot
by the e-mail key of the verified address (`pilot@example.com` is `pilot@example%2Ecom`,
`functions/settings/domain/emailKey.js`, `functions/api/sessionIdentity.js`), no longer by the random uid of a
Firebase user. This script moves the data that is keyed by a Firebase uid to that key, in two phases, so the
instance has no downtime:

- **`copy`** (before the switching deploy, additive): writes `/admins/<key>`, `/logins/<key>` and `/profiles/<key>`
  next to the uid entries, each only where the key has no entry yet, and marks each uid entry it copied with a
  fingerprint (`/sessionKeyMigration/<node>/<uid>`: SHA-256 of the key and the value); it never removes or changes a
  uid entry and never overwrites an entry under a key that it did not write as it is. Run again before the switch, it
  brings an e-mail-key entry that is still exactly what it wrote up to date with the uid entry changed since in
  Firebase mode (`refresh`: a central sign-in rewrites the profile there, an admin may be revoked). Harmless in
  Firebase mode: every read there takes the uid of
  the caller (a Firebase uid, `guest`, `kiosk`, a static login), no Firebase uid contains `@`, nothing iterates these
  nodes or reads `/sessionKeyMigration`, and the database rules (closed to every client) define no index or
  validation on them. It refuses to run once the switch is live (the database holds instance sessions), except for
  the users who were not in the first export (`--only-uids-not-in`, below).
- **`prune`** (after the switch has been deployed and verified; it refuses to run before, see below): removes the uid
  entries that are still as `copy` copied them (and their marks), rewrites the owner of the card payments to the
  e-mail key, and drops the nodes of Firebase Authentication alone.

The runbook (the order of export, copy, deploy, verification, prune and the deletion of the Firebase users) is in
`projects/Configuration.md`, `firebaseAuth`. This file describes the script.

## Usage

At the root of a checkout (the one of the runbook, `projects/Configuration.md`), with its packages installed:
`npm ci && (cd functions && npm ci)` (the script loads the project configs and `tasks/generateServerConfig.js` of the
root, and `firebase-admin` from `functions/node_modules`). The export and the reports go to a directory **outside**
the repository; the script refuses a `--users`, `--report` or `--only-uids-not-in` path inside it.

```bash
gcloud auth application-default login --scopes=https://www.googleapis.com/auth/cloud-platform,https://www.googleapis.com/auth/userinfo.email,https://www.googleapis.com/auth/firebase.database
MIG="$HOME/lspl-migration"; mkdir -m 700 -p "$MIG"
firebase auth:export "$MIG/users-1.json" --format=json --project lspl-test
node tasks/migrateToSessionKeys/cli.js copy --project lspl --env test --database-url https://lspl-test-default-rtdb.europe-west1.firebasedatabase.app --users "$MIG/users-1.json" --report "$MIG/copy-report.json"
```

| Argument | |
|---|---|
| `copy` or `prune` | the phase (first argument) |
| `--project <name>` | the project of `projects/` (required) |
| `--env <environment>` | its environment, `test` or `production` (required) |
| `--database-url <url>` | the database to migrate (required); must be the environment's `firebaseDatabaseUrl` exactly (no trailing slash, case or emulator variant): the script never guesses a database |
| `--users <file>` | the Firebase Auth export, `firebase auth:export <file> --format=json --project <firebase project>` (required; outside the repository) |
| `--report <file>` | write the report (below) to this file (required, also for a dry run: the problems are reviewed there; outside the repository) |
| `--only-uids-not-in <file>` | `copy` after the switch only: the export the first `copy` ran with; the entries of its uids are not copied again (`copiedBefore`), only those of users created since |
| `--write` | carry the plan out; without it the run is a dry run that reads, prints counts and writes nothing |
| `--accept-problems` | carry out the rest of the plan although it has problems (they stay untouched either way) |
| `--allow-production` | needed for a `production` environment (checked before anything else of the project) |

The script refuses (exit 2, before it opens any database) unless the project and environment exist, the environment
is not `production` or `--allow-production` is given, its configuration says `firebaseAuth: false` (as the functions
deploy resolves it, `tasks/generateServerConfig.js`), `--database-url` is its `firebaseDatabaseUrl`, `--users` (and
`--only-uids-not-in`) is a readable export and no file it names is inside the repository. The local configuration says
`firebaseAuth: false` for lspl test only in a checkout that has the switch (FA7's branch before its merge, `develop`
after it): never edit it locally to get past this check. It then opens exactly that database with the Admin SDK of
`functions/node_modules` and the
**application-default credentials** of the operator (`gcloud auth application-default login`; the account needs
read and write access to the Realtime Database of the project) and reads `/sessions` first: only the functions of
session mode write instance sessions there, so they tell whether the switch is live. It refuses (exit 2, nothing
written):

- `copy` once there is any instance session, unless `--only-uids-not-in` is given (after the switch the e-mail-key
  entries are session mode's: copying a uid entry again would bring back an admin, a login record or a profile that
  was removed or changed there since), and `copy --only-uids-not-in` while there is none;
- `prune` while there is no personal instance session (a central sign-in in session mode, as the verification after
  the switch makes): run before the switch, it would remove the uid entries Firebase mode still reads.

So `/sessions` must hold instance sessions exactly while session mode is live: the way back to Firebase mode
(runbook) removes it once that deploy has succeeded.

It then reads `/admins`, `/logins`, `/profiles`, `/card-payments`, `/sessionKeyMigration` and the dropped nodes, plans
and, with `--write`, applies the plan. The credentials are tried before the
database is opened: without them the run ends with exit 3 (`no-application-default-credentials`) instead of waiting
for ever; a read that does not answer within two minutes ends it with exit 3 as well (nothing written). Where
`FIREBASE_DATABASE_EMULATOR_HOST` is set, the Admin SDK talks to that emulator instead, with the emulator's owner
token (the script says so on stderr); it must be the emulator on this machine (`127.0.0.1:<port>` or
`localhost:<port>`), anything else ends the run with exit 3. The tests and manual trials use this, never a real
project; make sure it is not set when you migrate the real database.

Exit codes:

- `0` done: a dry run, or every update written (also when there was nothing to do)
- `1` problems that were not accepted (`--accept-problems`): nothing written, also with `--write`; or, in `copy
  --write`, e-mail-key entries that someone else wrote or changed between the read and the create or refresh: left as
  they are, reported as `conflict` (`whenWriting`), the rest written
- `2` refused before the database was opened (arguments, project, environment, production, `firebaseAuth`, database
  URL, export, a file in the repository), or by the instance sessions (above), or the `--report` file could not be
  written before anything was written
- `3` the database failed: a read (nothing written) or an update (the run stops there; `written` says how many
  updates went through, each update is atomic), or the report could not be written after the writes

stdout carries counts only (`entries`, `operations`, `problems` with one line per problem class, the decisions per
action, `written`); stderr fixed messages and the class of an error, never its message. Neither ever names an
address, an e-mail key, a uid or a path with them.

## Decisions

Identity of a key of `/admins`, `/logins`, `/profiles` (and of a card payment's owner):

1. `guest`, `kiosk` (the shared sessions, the same uids in both modes, also when their Firebase user has an
   address), `login:<sub>` (callers of the central login) and keys with `@` (e-mail keys already, set by hand or by
   an earlier copy): **keep**.
2. Any other key is looked up as `localId` in the export. It is mapped to `emailKey` of the normalized address
   (trimmed, lower case, `functions/auth/signInEmail.js`) only when the user has an address that is valid and
   verified (`emailVerified: true`) and no other verified user of the export has the same normalized address.
   Otherwise it is a problem (below): reported and left untouched, never guessed.

Per path:

| Path | `copy` | `prune` |
|---|---|---|
| `/admins/<uid>` | `copy` to `/admins/<key>` where the key has no entry; an equal entry there: `unchanged`; before the switch, an entry there that is still what copy marked: `refresh` to the uid's value; the one merge rule: true wins, but only where it overrides nothing (a `true` already under the key stays, `unchanged`); a `true` under the uid never overrides a `false` (or any other value) under the key: `conflict` | as below |
| `/logins/<uid>`, `/profiles/<uid>` | `copy` to the key where it has no entry; an equal entry there: `unchanged`; before the switch, an entry there that is still what copy marked: `refresh` to the uid's value; any other differing one: `conflict` (never merged) | as below |
| all three, `prune` | | `remove` (with its mark) where the uid entry is still what `copy` marked, whatever the key's entry holds now or whether it is still there (since the switch session mode reads and changes it: a central sign-in rewrites the profile, an admin may be revoked); marked but changed since (in Firebase mode, between copy and switch, or the address changed): `changedAfterCopy`; not marked (resolved by hand): `remove` where the key's entry is equal, `conflict` where it differs, `notCopied` where it has none |
| `/sessionKeyMigration/<node>/<uid>` | set for each `copy`, `refresh` and `unchanged` (the fingerprint of the key and the uid entry) | removed with its uid entry; `forget` where the uid entry is gone |
| `/card-payments/<id>/owner` | untouched; `pendingOwner` counts the pending payments of mapped users | `rewriteOwner` to the key (only the `owner` field is written) |
| `/webauthnCredentials`, `/webauthnCredentialOwners`, `/webauthnChallenges` (passkeys), `/signInCodes`, `/signInRateLimits` (e-mail code), `/staticAuthRateLimits` (static login) | untouched | `drop`: Firebase Authentication alone, nothing reads or prunes them in session mode |

Everything else is kept as it is and not even read: movements and PPR requests are owned by the address
(`createdBy`), `/settings/readAccess` is keyed by e-mail keys already, `/pprRateLimits` and
`/movementCounterpartRateLimits` are transient windows (pruned daily, re-keying would only reset them),
`/centralSignInTokens`, `/sessions`, `/status` and `/apiKeys` (attribution only) take no access decision by uid.

In `copy` each e-mail-key entry is one create, written in a transaction only where the key is still absent (so a
central sign-in or an edit that writes it meanwhile is never overwritten; that entry becomes a `conflict`), or one
`refresh`, written in a transaction only where the key's entry still holds what was read (else a `conflict` as well),
followed by its mark; a run that stops between the two is completed by the next run (the entry is then `unchanged` and
marked). In `prune` all changes of one user (with the owners of their card payments) are one multi-path update,
atomic; each dropped node is one update of its own. A second run of either phase plans no update (idempotent). A `refresh` happens only before the switch (a plain `copy`,
which is refused once there are instance sessions); `copy --only-uids-not-in` never refreshes: after the switch the
e-mail-key entries are session mode's.

Card payment owners are rewritten only in `prune` (the owner cannot be keyed twice, and Firebase mode compares it with
the uid). Between the switch and `prune` a pilot can therefore not read or cancel a card payment they started before
the switch (an admin can); the copy's `pendingOwner` count says how many such payments are still pending.

## Problems

Each is reported (count on stdout, the entry in the report), left untouched, and makes the exit code 1 unless
`--accept-problems` is given:

- `disabled`: the Firebase user is disabled (blocked in Firebase mode). Never mapped, whatever its address: session mode
  has no such flag, so the address would get its admin rights, login record and profile back. Session mode has no
  per-address block on the instance: block the account at the central login (and keep no `/admins/<key>` for it).
- `disabledAfterCopy`: the same, for a user disabled after a copy wrote (or found) their e-mail-key entries (the uid
  entry is marked). Those entries would give the address its rights back in session mode, so the problem names them
  (`target`, e.g. `/admins/<key>`): remove them and the user's marks (`/sessionKeyMigration/<node>/<uid>`) in the
  Firebase console and block the address at the central login. Before the switch the user is then a plain
  `disabled`; after it (in `copy --only-uids-not-in` or `prune`) remove the key's entries at once and the uid entries
  and marks by hand once they are no longer needed. The runbook runs the copy again just before the merge to find
  these.
- `unverified`: the user's address is not verified (e.g. an old username/password user). Nobody can sign in as this
  uid in session mode.
- `noEmail`: the user has no address (e.g. a static operator login that signed in once with a custom token).
- `invalidEmail`: the address is not one the sign-in accepts.
- `unknownUid`: the key is in no user of the export: a static operator login of `AUTH_STATIC_CREDENTIALS` (e.g.
  `admin`; refused in session mode, an operator signs in with the central login and is admin by `/admins/<key>`), a
  deleted user, or a user created after the export (export again).
- `sharedAddress`: two or more verified users have the same address; which one's data is the pilot's is not guessed.
- `conflict`: the key already has a differing entry that is not what `copy` wrote (`/logins`, `/profiles`, or
  `/admins` unless the key's is `true`), or any differing one after the switch, also one written while `copy` created
  or refreshed it (`whenWriting` in the report); in `prune`, a uid entry without mark whose
  key's entry differs.
- `changedAfterCopy` (`prune` only): the uid entry is no longer what `copy` marked (a change in Firebase mode between
  the last copy and the switch, or its user's address changed); it is not removed, as that change is under the uid
  alone.
- `notCopied` (`prune` only): the key has no entry and the uid entry no mark; run `copy` first.

To resolve one, compare the entries in the Firebase console, set the e-mail-key entry by hand (e.g. the newer
profile, `/admins/<key>` `true`) and run the phase again: an equal entry is `unchanged` (and marked) in `copy` and is
removed by `prune`. After the switch, change only the e-mail-key entry and remove the uid entry by hand once it is
resolved. Entries of uids nobody can sign in as any more (`unverified`, `noEmail`, `invalidEmail`, `unknownUid`) stay
under their uid; remove them by hand once they are no longer needed (also for the way back of a static login).

## The report and the export are personal data

`--report <file>` writes, whenever the plan was made (exit 0, 1, and 3 after the plan), a JSON file with mode `0600`
(also over an existing file): `personalData` (this notice), `phase`, `project`, `env`, `databaseUrl`, `write`,
`afterSwitch`, `written`, `createdAt`, `counts`, `decisions` (one per entry examined: `path`, `action`, `target`,
`problem`, `whenWriting`) and `problems` (`type`, `uid`, `path`, `target`, `whenWriting`). It names uids and e-mail keys, i.e. addresses, and nothing else of the
export (no password hash, no salt, no provider data). It is the only place the script names them.

The reports and the exports (`users-1.json`, `users-2.json`: they also hold password hashes and salts) are **personal
data**: keep them on the operator's machine, in a directory of their own outside the repository (the script refuses
paths inside it; `.gitignore` also ignores `users*.json`, `*-report.json` and `check.json` at its root as a safety
net), never commit, upload or attach them, and **delete** them once the migration is done (after `prune`).

## Tests

- `domain/plan.spec.js`: the decisions per path and per problem class (also `disabledAfterCopy`, in copy and prune),
  the merge rule, the marks, the refresh before the switch, the copy after the switch, the phase checks, idempotency.
- `cli.spec.js`: the refusals (also of files in the repository and by the instance sessions), the dry run, exit
  codes, counts only on stdout, the report, a refresh, a create or refresh that finds its entry written meanwhile, a
  report named `..report.json` at the root (with a store in memory,
  `testing/memoryStore.js`), and the default store with a fake `firebase-admin` (no credentials, an emulator host
  that is not local).
- `test/rules/migrateToSessionKeys.rules.js` (in `npm run test:rules`): copy, a central sign-in in Firebase mode and
  the copy again that refreshes it (the store's transactions as well), the switch (a personal session, a
  profile taken over by the central sign-in's adapter, an admin revoked), copy of a new user and prune end to end on
  the database emulator with the Admin SDK adapter (`adapters/rtdbStore.js`) and the fixture `testing/fixture.js`;
  then `node cli.js` itself with its own store on the emulator.

The pure part (`domain/plan.js`) requires only Node and the e-mail key, address normalization and session key of the
functions.
