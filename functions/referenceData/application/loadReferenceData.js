'use strict';

const { aircraftFromStore } = require('../domain/aircraftRegister');
const { aerodromesFromStore, aerodromeFromStore } = require('../domain/aerodromes');

// Use cases: the registers every signed-in user of the app reads.
//
// Store port (adapters/rtdbReferenceStore.js, cached by
// adapters/cachedReferenceStore.js):
//   load(register)  -> the stored register | null, register one of REGISTERS
//
// Results: {ok: true, aircraft | aerodromes | aerodrome} or
// {ok: false, code, reason}.

const REGISTERS = Object.freeze({
  AIRCRAFT: 'aircrafts',
  AERODROMES: 'aerodromes',
});

const REASONS = Object.freeze({
  AERODROME_NOT_FOUND: 'aerodrome-not-found',
});

async function loadAircraftRegister({ store }) {
  return { ok: true, aircraft: aircraftFromStore(await store.load(REGISTERS.AIRCRAFT)) };
}

async function loadAerodromes({ store }) {
  return { ok: true, aerodromes: aerodromesFromStore(await store.load(REGISTERS.AERODROMES)) };
}

async function findAerodrome({ store, icao }) {
  const aerodrome = aerodromeFromStore(await store.load(REGISTERS.AERODROMES), icao);
  return aerodrome
    ? { ok: true, aerodrome }
    : { ok: false, code: 'not-found', reason: REASONS.AERODROME_NOT_FOUND };
}

module.exports = { REGISTERS, REASONS, loadAircraftRegister, loadAerodromes, findAerodrome };
