'use strict';

const { wantsCentralProfile } = require('../../account/domain/profile');

// The pilot's profile in the Realtime Database (/profiles/<uid>), as the
// silent sign-in and the pilot app's PUT /app/profile (functions/pilotApp)
// take it over from the pilot app. Written with the Admin SDK; the web app
// reads it as any profile (src/modules/profile).

// Characters that are not allowed in a Realtime Database key.
const INVALID_KEY_CHARS = /[.#$[\]/]/;

// The single-aircraft fields from before `aircrafts`
// (src/modules/profile/migration.ts): replaced by the app's aircraft.
const LEGACY_AIRCRAFT_FIELDS = { immatriculation: null, aircraftType: null, mtow: null, aircraftCategory: null };

// A stored profile is an object. Any other value (a text, a number, a
// list) is none.
const isProfile = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function profilePath(uid) {
  if (typeof uid !== 'string' || uid === '' || INVALID_KEY_CHARS.test(uid)) {
    throw new Error('Invalid uid');
  }
  return `profiles/${uid}`;
}

// The takeover as an update of the profile (null removes the field).
function takeOverValues(fields, { email, now }) {
  return {
    ...LEGACY_AIRCRAFT_FIELDS,
    firstname: fields.firstname,
    lastname: fields.lastname,
    phone: fields.phone,
    aircrafts: fields.aircrafts,
    email,
    centralProfileSyncedAt: now().toISOString(),
  };
}

// Pure. The stored profile as update(values) leaves it: each key of
// `values` set, null removing it, every other key kept.
function withValues(profile, values) {
  const next = { ...profile };
  Object.keys(values).forEach(key => {
    if (values[key] === null) {
      delete next[key];
    } else {
      next[key] = values[key];
    }
  });
  return next;
}

/**
 * takeOver(uid, fields, {email, now}): sets name, phone and aircraft
 * (centralProfileOf; null removes a field), the sign-in's verified e-mail
 * address and centralProfileSyncedAt (ISO time), which marks the profile as
 * the pilot app's. Member number, language and the privacy fields stay.
 * Where there is no profile, the takeover is the new one.
 *
 * takeOverExisting(uid, fields, {email, now}): the same, but only into a
 * profile stored already (the pilot app's PUT /app/profile,
 * functions/pilotApp): checked and written in one transaction, so a
 * profile removed meanwhile does not come into being again. Resolves true
 * when it took the profile over, false when there is none (no value, or
 * one that is no object), which it leaves as it is.
 *
 * takeOverEmpty(uid, fields, {email, now}): the same, but only where the
 * pilot saved nothing yet (account/domain/profile.js wantsCentralProfile;
 * also without a profile), in one transaction too. Resolves true when it
 * took the profile over, false when there is something, which stays.
 */
function createRtdbProfiles({ db }) {
  return {
    async takeOver(uid, fields, options) {
      const path = profilePath(uid);
      await db().ref(path).update(takeOverValues(fields, options));
    },

    async takeOverExisting(uid, fields, options) {
      const path = profilePath(uid);
      const values = takeOverValues(fields, options);
      // Total, as the SDK runs it first with null and again with the stored
      // value: undefined would abort before the stored value is seen. What
      // is no profile it answers as it is, null included, so nothing is
      // written there.
      const { committed, snapshot } = await db().ref(path)
        .transaction(current => (isProfile(current) ? withValues(current, values) : current));
      return committed === true && isProfile(snapshot.val());
    },

    async takeOverEmpty(uid, fields, options) {
      const path = profilePath(uid);
      const values = takeOverValues(fields, options);
      // Of the last run, the one with the stored value (as above)
      let empty = false;
      await db().ref(path).transaction(current => {
        empty = wantsCentralProfile(current);
        return empty ? withValues(isProfile(current) ? current : {}, values) : current;
      });
      return empty;
    },
  };
}

module.exports = { createRtdbProfiles };
