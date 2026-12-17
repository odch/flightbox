'use strict';

// The aircraft register at /aircrafts: the aircraft of the public register,
// by registration without the hyphen (HBKOF), each with the app's category,
// the ICAO type and the MTOW in kg, as functions/updateAircraftList.js
// stores them. The wizard fills the aircraft fields from it.

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const stringField = (name, value) => (typeof value === 'string' && value !== '' ? { [name]: value } : {});
const numberField = (name, value) => (Number.isFinite(value) ? { [name]: value } : {});

// One aircraft; a field that is missing or of another shape is left out
function aircraftOf(registration, stored) {
  return {
    registration,
    ...stringField('type', stored.type),
    ...stringField('category', stored.category),
    ...numberField('mtow', stored.mtow),
  };
}

/** The stored register as [{registration, type?, category?, mtow?}], sorted. */
function aircraftFromStore(stored) {
  if (!isObject(stored)) {
    return [];
  }
  return Object.keys(stored)
    .filter(registration => isObject(stored[registration]))
    .sort()
    .map(registration => aircraftOf(registration, stored[registration]));
}

module.exports = { aircraftFromStore };
