'use strict';

const { isRecordKey } = require('../domain/recordKey');
const {
  REASONS,
  profileView,
  signInEmailOf,
  withChanges,
  withAircraftAdded,
  withAircraftUpdated,
  withAircraftRemoved,
  withPrivacyPolicyAccepted,
} = require('../domain/profile');

// Use cases of the caller's own profile (/users/me/profile and below): read
// it, change its texts and language, record the acceptance of the privacy
// policy, and add, change or remove a favourite aircraft. The uid is the
// actor's (appAuth), never one of the request.
//
// Port profileStore (adapters/rtdbOwnProfileStore.js):
//   load(uid)       -> the stored /profiles/<uid> | null
//   change(uid, fn) -> runs fn(current) -> next in a transaction and
//                      resolves with the value stored after the commit;
//                      fn must be total: it may run several times, the
//                      first time with null, and its null removes the node
//
// `policy` is {takesAppProfile}: whether the instance takes the pilot app's
// profile over. The address of every profile answered is then the one the
// actor signs in with (domain/profile.js signInEmailOf).
//
// Every write is one transaction, never a read followed by a write, so a
// write that lands in between is kept. The outcome of the last run of the
// transform (the committed one) is answered.
//
// The shared guest and kiosk sessions all share one uid and so one profile:
// refused without touching the store. A uid that is no database key (not a
// Firebase uid in practice) reads as an empty profile and cannot write.
//
// Results: {ok: true, profile, ...outcome} or {ok: false, code, reason}
// (updateAircraft: also {ok: false, code, validationErrors}).

const SHARED_SESSION = Object.freeze({ ok: false, code: 'permission-denied', reason: REASONS.sharedSession });
const UNSUPPORTED_UID = Object.freeze({ ok: false, code: 'failed-precondition', reason: REASONS.unsupportedUid });

const isSharedSession = actor => actor.isGuest === true || actor.isKiosk === true;

async function loadProfile({ actor, profileStore, policy = {} }) {
  if (isSharedSession(actor)) {
    return SHARED_SESSION;
  }
  const stored = isRecordKey(actor.uid) ? await profileStore.load(actor.uid) : null;
  return { ok: true, profile: profileView(stored, signInEmailOf(actor, policy)) };
}

// Why the actor may not write its profile, or null
function writeRefusal(actor) {
  if (isSharedSession(actor)) {
    return SHARED_SESSION;
  }
  return isRecordKey(actor.uid) ? null : UNSUPPORTED_UID;
}

// Runs `transform(current) -> {value, outcome}` in the transaction of the
// profile; answers the outcome of the committed run with the view of the
// stored value, or that outcome alone when it refuses.
async function changeOwnProfile({ actor, profileStore, policy = {} }, transform) {
  let outcome;
  const stored = await profileStore.change(actor.uid, current => {
    const result = transform(current);
    outcome = result.outcome;
    return result.value;
  });
  return outcome.ok ? { ...outcome, profile: profileView(stored, signInEmailOf(actor, policy)) } : outcome;
}

// `changes` of domain/profile.js profileChangesOf
async function changeProfile({ actor, profileStore, policy, changes }) {
  return writeRefusal(actor)
    || changeOwnProfile({ actor, profileStore, policy }, current => withChanges(current, changes));
}

// `aircraft` of domain/profile.js aircraftOf
async function addAircraft({ actor, profileStore, policy, aircraft }) {
  return writeRefusal(actor)
    || changeOwnProfile({ actor, profileStore, policy }, current => withAircraftAdded(current, aircraft));
}

// `immatriculation` of domain/profile.js immatriculationOf, `aircraft` of
// aircraftReplacementOf (a refused type answers {ok: false, code,
// validationErrors})
async function updateAircraft({ actor, profileStore, policy, immatriculation, aircraft }) {
  return writeRefusal(actor)
    || changeOwnProfile({ actor, profileStore, policy }, current => withAircraftUpdated(current, immatriculation, aircraft));
}

async function removeAircraft({ actor, profileStore, policy, immatriculation }) {
  return writeRefusal(actor)
    || changeOwnProfile({ actor, profileStore, policy }, current => withAircraftRemoved(current, immatriculation));
}

// At the time of the server clock `now` (() -> ms), read once
async function recordPrivacyPolicyAcceptance({ actor, profileStore, policy, now }) {
  const refusal = writeRefusal(actor);
  if (refusal) {
    return refusal;
  }
  const nowMs = now();
  return changeOwnProfile({ actor, profileStore, policy }, current => withPrivacyPolicyAccepted(current, nowMs));
}

module.exports = {
  loadProfile,
  changeProfile,
  addAircraft,
  updateAircraft,
  removeAircraft,
  recordPrivacyPolicyAcceptance,
};
