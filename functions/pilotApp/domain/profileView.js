'use strict';

// The part of a pilot's Flightbox profile (/profiles/<uid>) the pilot app
// takes over (GET /app/profile): name, phone and aircraft. Nothing else
// leaves: not the member number, e-mail, language, privacy fields or
// anything a future version stores there.
//
// A profile of the single-aircraft shape (immatriculation, aircraftType,
// mtow and aircraftCategory at its top level, from before `aircrafts`) is
// read as src/modules/profile/migration.ts converts it.

const LEGACY_AIRCRAFT_FIELDS = Object.freeze(['immatriculation', 'aircraftType', 'mtow', 'aircraftCategory']);

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isSet = value => value !== undefined && value !== null;

// Trimmed; null when empty or no string.
const text = value => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);
const mtowOf = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);

// migration.ts toAircraftsArray: a list as it is, the values of an object
// (the database returns a list with gaps as one), else null.
function storedAircrafts(profile) {
  const { aircrafts } = profile;
  if (Array.isArray(aircrafts)) {
    return aircrafts;
  }
  return isObject(aircrafts) ? Object.values(aircrafts) : null;
}

// migration.ts migrateProfile: without `aircrafts`, the top-level fields
// are the one aircraft when any of them is set.
function legacyAircrafts(profile) {
  return LEGACY_AIRCRAFT_FIELDS.some(field => isSet(profile[field])) ? [profile] : [];
}

function aircraftView(aircraft) {
  return {
    immatriculation: text(aircraft.immatriculation),
    aircraftType: text(aircraft.aircraftType),
    aircraftCategory: text(aircraft.aircraftCategory),
    mtow: mtowOf(aircraft.mtow),
  };
}

/**
 * Pure. The stored profile (the value at /profiles/<uid>) as the pilot app
 * gets it, {firstname, lastname, phone, aircrafts}, or null when there is
 * none. Strings trimmed, empty ones null; aircraft without an
 * immatriculation are left out; mtow a number or null.
 */
function profileView(stored) {
  if (!isObject(stored)) {
    return null;
  }
  const aircrafts = (storedAircrafts(stored) || legacyAircrafts(stored))
    .filter(isObject)
    .map(aircraftView)
    .filter(aircraft => aircraft.immatriculation !== null);
  return {
    firstname: text(stored.firstname),
    lastname: text(stored.lastname),
    phone: text(stored.phone),
    aircrafts,
  };
}

module.exports = { profileView };
