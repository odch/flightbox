'use strict';

// The pilot's profile in the Realtime Database (/profiles/<uid>), as the
// silent sign-in takes it over from the pilot app. Written with the Admin
// SDK; the web app reads it as any profile (src/modules/profile).

// Characters that are not allowed in a Realtime Database key.
const INVALID_KEY_CHARS = /[.#$[\]/]/;

// The single-aircraft fields from before `aircrafts`
// (src/modules/profile/migration.ts): replaced by the app's aircraft.
const LEGACY_AIRCRAFT_FIELDS = { immatriculation: null, aircraftType: null, mtow: null, aircraftCategory: null };

/**
 * takeOver(uid, fields, {email, now}): sets name, phone and aircraft
 * (centralProfileOf; null removes a field), the sign-in's verified e-mail
 * address and centralProfileSyncedAt (ISO time), which marks the profile as
 * the pilot app's. Member number, language and the privacy fields stay.
 */
function createRtdbProfiles({ db }) {
  return {
    async takeOver(uid, fields, { email, now }) {
      if (typeof uid !== 'string' || uid === '' || INVALID_KEY_CHARS.test(uid)) {
        throw new Error('Invalid uid');
      }
      await db().ref(`profiles/${uid}`).update({
        ...LEGACY_AIRCRAFT_FIELDS,
        firstname: fields.firstname,
        lastname: fields.lastname,
        phone: fields.phone,
        aircrafts: fields.aircrafts,
        email,
        centralProfileSyncedAt: now().toISOString(),
      });
    },
  };
}

module.exports = { createRtdbProfiles };
