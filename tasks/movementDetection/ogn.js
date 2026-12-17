'use strict';

// OGN source: the Flightbook logbook of the aerodrome for one local day.
// Port of the OGN part of the prototype combined.py, plus the OGN rules:
// devices that are untracked or unidentified are dropped entirely, and
// events older than maxAgeH at fetch time are never passed on.

const { nearestRunway } = require('./geo');
const { localDateOf } = require('./dates');
const { normalizeRegistration } = require('./payload');

const USER_AGENT = 'flightbox-movement-detection';
const ADDRESS_TYPES = { I: 'icao', F: 'flarm', O: 'ogn' };
const CATEGORIES = { 1: 'glider', 2: 'powered', 3: 'powered', 4: 'helicopter', 5: 'other', 6: 'other' };
const ADDRESS_RE = /^[0-9a-f]{6}$/;
const MAX_AIRCRAFT_TYPE_LENGTH = 40;

async function fetchLogbook({ code, date, fetch }) {
  const url = `https://flightbook.glidernet.org/api/logbook/${encodeURIComponent(code)}/${date}`;
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } });
  if (!(res.status >= 200 && res.status < 300)) {
    throw new Error(`OGN logbook ${code}/${date}: HTTP ${res.status}`);
  }
  const text = await res.text();
  let logbook;
  try {
    logbook = JSON.parse(text);
  } catch (error) {
    throw new Error(`OGN logbook ${code}/${date}: invalid JSON`);
  }
  if (!logbook || typeof logbook !== 'object' || Array.isArray(logbook)) {
    throw new Error(`OGN logbook ${code}/${date}: unexpected response`);
  }
  return logbook;
}

function trimType(value) {
  if (typeof value !== 'string') {
    return undefined;
  }
  const type = value.trim().slice(0, MAX_AIRCRAFT_TYPE_LENGTH);
  return type === '' ? undefined : type;
}

// Flightbook q = runway heading / 10 (e.g. 30, 12, 26).
function runwayFromQ(q, runways) {
  if (!Number.isInteger(q) || q < 1 || q > 36) {
    return {};
  }
  const headingDeg = (q * 10) % 360;
  const runway = nearestRunway(runways, headingDeg);
  return runway ? { runway: runway.name, headingDeg } : {};
}

function withoutUndefined(obj) {
  const result = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) {
      result[key] = value;
    }
  }
  return result;
}

/**
 * Logbook -> {detections, coverage}. `now` is the fetch time (ms).
 */
function ognToDetections(logbook, { date, cfg, now }) {
  const flights = Array.isArray(logbook.flights) ? logbook.flights : [];
  const devices = Array.isArray(logbook.devices) ? logbook.devices : [];
  const minEpoch = now / 1000 - cfg.ogn.maxAgeH * 3600;
  const droppedDevices = new Set();
  const detections = [];
  for (const flight of flights) {
    if (!flight || typeof flight !== 'object') {
      continue;
    }
    const device = Number.isInteger(flight.device) ? devices[flight.device] : undefined;
    if (!device || typeof device !== 'object') {
      continue;
    }
    if (device.tracked !== true || device.identified !== true) {
      droppedDevices.add(flight.device);
      continue;
    }
    const addressType = ADDRESS_TYPES[device.device_type];
    if (!addressType) {
      continue;
    }
    const address = String(device.address).toLowerCase();
    if (!ADDRESS_RE.test(address)) {
      continue;
    }
    const common = {
      address,
      addressType,
      registration: normalizeRegistration(device.registration) || undefined,
      aircraftType: trimType(device.aircraft),
      category: CATEGORIES[device.aircraft_type] || 'unknown',
      towed: flight.tow !== null && flight.tow !== undefined,
      towing: flight.towing === true,
    };
    if (!flight.start_code && typeof flight.start_tsp === 'number') {
      detections.push(withoutUndefined({
        kind: 'takeoff',
        time: Math.round(flight.start_tsp),
        ...common,
        ...runwayFromQ(flight.start_q, cfg.runways),
      }));
    }
    if (!flight.stop_code && typeof flight.stop_tsp === 'number') {
      detections.push(withoutUndefined({
        kind: 'landing',
        time: Math.round(flight.stop_tsp),
        ...common,
        ...runwayFromQ(flight.stop_q, cfg.runways),
      }));
    }
  }
  const kept = detections.filter(det => det.time >= minEpoch && det.time <= now / 1000
    && localDateOf(det.time) === date);
  return {
    detections: kept,
    coverage: {
      kind: 'fetched',
      fetchedAt: new Date(now).toISOString(),
      complete: true,
      flights: flights.length,
      devicesDropped: droppedDevices.size,
    },
  };
}

module.exports = {
  USER_AGENT,
  fetchLogbook,
  runwayFromQ,
  ognToDetections,
};
