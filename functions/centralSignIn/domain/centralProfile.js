'use strict';

// The pilot's profile from the pilot app (its answer to GET <profileUrl>,
// odch/flightbox-app: {givenName, familyName, phone, aircraft}) as this
// instance keeps it in /profiles/<uid>: name, phone and aircraft within the
// limits of the database rules (firebase-rules-template.json, profiles).
// Pure.

const MAX_NAME_LENGTH = 100;
const MAX_PHONE_LENGTH = 30;
const MAX_IMMATRICULATION_LENGTH = 20;
const MAX_AIRCRAFT_TYPE_LENGTH = 20;
const MAX_AIRCRAFT = 20;

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// Trimmed, within maxLength; null otherwise.
const text = (value, maxLength) => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed !== '' && trimmed.length <= maxLength ? trimmed : null;
};

function aircraftOf(value, aircraftCategories) {
  if (!isObject(value)) {
    return null;
  }
  const immatriculation = text(value.immatriculation, MAX_IMMATRICULATION_LENGTH);
  if (immatriculation === null) {
    return null;
  }
  const aircraft = { immatriculation: immatriculation.toUpperCase() };
  const aircraftType = text(value.aircraftType, MAX_AIRCRAFT_TYPE_LENGTH);
  if (aircraftType !== null) {
    aircraft.aircraftType = aircraftType;
  }
  if (aircraftCategories.includes(value.aircraftCategory)) {
    aircraft.aircraftCategory = value.aircraftCategory;
  }
  if (typeof value.mtow === 'number' && Number.isFinite(value.mtow) && value.mtow > 0) {
    aircraft.mtow = value.mtow;
  }
  return aircraft;
}

/**
 * The fields of /profiles/<uid> the pilot app's profile sets:
 * {firstname, lastname, phone, aircrafts}, null where the app has none (the
 * field is removed: the app's profile is the pilot's). Aircraft in the
 * pilot's order, the first of each immatriculation, at most 20; type,
 * category and MTOW only where the app has valid ones.
 *
 * null when there is nothing to take over: no profile, or one without
 * first and last name (a pilot who has not completed the app's profile
 * keeps the one here).
 */
function centralProfileOf(appProfile, { aircraftCategories }) {
  if (!isObject(appProfile)) {
    return null;
  }
  const firstname = text(appProfile.givenName, MAX_NAME_LENGTH);
  const lastname = text(appProfile.familyName, MAX_NAME_LENGTH);
  if (firstname === null || lastname === null) {
    return null;
  }
  const aircrafts = [];
  for (const value of Array.isArray(appProfile.aircraft) ? appProfile.aircraft : []) {
    const aircraft = aircraftOf(value, aircraftCategories);
    if (aircraft && !aircrafts.some(other => other.immatriculation === aircraft.immatriculation)) {
      aircrafts.push(aircraft);
    }
    if (aircrafts.length === MAX_AIRCRAFT) {
      break;
    }
  }
  return {
    firstname,
    lastname,
    phone: text(appProfile.phone, MAX_PHONE_LENGTH),
    aircrafts: aircrafts.length > 0 ? aircrafts : null,
  };
}

module.exports = { centralProfileOf };
