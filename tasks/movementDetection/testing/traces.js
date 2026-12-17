'use strict';

// Synthetic ADS-B traces around a reference point (default: the LSZE
// reference of spec §1.1) for specs and the parity fixtures. Nothing here
// is real data. Positions are [northM, eastM] offsets from the reference,
// converted with the same flat-earth formula as geo.js.

const { mulberry32 } = require('../../../functions/reports/airstat/testing/mulberry32');

const METERS_PER_DEGREE = 111320;
const REF = { lat: 47.0137, lon: 9.4845 };
const FIELD_GEOM_FT = 1830;
const FIELD_BARO_FT = 1620;

const toRad = deg => deg * Math.PI / 180;

// [north, east] in metres for a true bearing and distance.
function polar(bearingDeg, distM) {
  return [distM * Math.cos(toRad(bearingDeg)), distM * Math.sin(toRad(bearingDeg))];
}

function toLatLon(ref, [north, east]) {
  return {
    lat: Math.round((ref.lat + north / METERS_PER_DEGREE) * 1e6) / 1e6,
    lon: Math.round((ref.lon + east / (METERS_PER_DEGREE * Math.cos(toRad(ref.lat)))) * 1e6) / 1e6,
  };
}

const trackOf = (from, to) =>
  ((Math.atan2(to[1] - from[1], to[0] - from[0]) * 180 / Math.PI) + 360) % 360;

class TraceBuilder {
  /**
   * start: epoch seconds of the first point (use integers, so that event
   * times never end in .5 and Python's banker's rounding cannot differ).
   * altitude: 'geom' (baro + geometric), 'baro' (baro only) or 'none'.
   */
  constructor({ start, at = [0, 0], ref = REF, stepS = 4, seed = 1, noise = true, altitude = 'geom' }) {
    this.t = start;
    this.pos = at;
    this.agl = 0;
    this.ref = ref;
    this.stepS = stepS;
    this.rng = mulberry32(seed);
    this.noise = noise;
    this.altitude = altitude;
    this.list = [];
  }

  jitter(amount) {
    return this.noise ? (this.rng() * 2 - 1) * amount : 0;
  }

  setAltitude(mode) {
    this.altitude = mode;
    return this;
  }

  emit({ gs, track, ground }) {
    const { lat, lon } = toLatLon(this.ref, this.pos);
    let alt;
    let geom = null;
    if (ground) {
      alt = 'ground';
    } else if (this.altitude === 'none') {
      alt = null;
    } else {
      const agl = Math.max(0, this.agl + this.jitter(8));
      alt = Math.round(FIELD_BARO_FT + agl);
      if (this.altitude === 'geom') {
        geom = Math.round(FIELD_GEOM_FT + agl);
      }
    }
    this.list.push({
      t: this.t,
      lat,
      lon,
      alt,
      gs: gs === null ? null : Math.round((gs + (gs > 0 ? this.jitter(2) : 0)) * 10) / 10,
      track: track === null ? null : Math.round(((track + this.jitter(2) + 360) % 360) * 10) / 10,
      geom,
    });
  }

  // Standing at the current position (on the ground, gs 0).
  hold(seconds, { ground = true } = {}) {
    const steps = Math.max(1, Math.round(seconds / this.stepS));
    for (let k = 0; k < steps; k += 1) {
      this.t += this.stepS;
      this.emit({ gs: 0, track: null, ground });
    }
    return this;
  }

  // Straight line to `to` in `durationS`, interpolating height and speed.
  move(to, { durationS, agl, gs, gsFrom, aglFrom, ground = false }) {
    const from = this.pos;
    const track = trackOf(from, to);
    const startAgl = aglFrom === undefined ? this.agl : aglFrom;
    const endAgl = agl === undefined ? startAgl : agl;
    const startGs = gsFrom === undefined ? gs : gsFrom;
    const steps = Math.max(1, Math.round(durationS / this.stepS));
    for (let k = 1; k <= steps; k += 1) {
      const f = k / steps;
      this.t += this.stepS;
      this.pos = [from[0] + (to[0] - from[0]) * f, from[1] + (to[1] - from[1]) * f];
      this.agl = startAgl + (endAgl - startAgl) * f;
      this.emit({ gs: startGs + (gs - startGs) * f, track, ground });
    }
    return this;
  }

  // No points for `seconds` (receiver gap), then continue at `to`.
  gap(seconds, to = this.pos) {
    this.t += seconds;
    this.pos = to;
    return this;
  }

  points() {
    return this.list.slice();
  }
}

// Runway geometry: thresholds 350 m either side of the reference point.
const RUNWAY_HEADINGS = { 12: 120, 30: 300 };
const runwayHeading = runway => RUNWAY_HEADINGS[runway];
const threshold = runway => polar((runwayHeading(runway) + 180) % 360, 350);

// Take-off roll from the threshold and climb out on the runway heading.
function takeoff(b, runway, { liftoffGs = 60 } = {}) {
  const h = runwayHeading(runway);
  b.move(threshold(runway), { durationS: 8, gs: 10, gsFrom: 5, ground: true, agl: 0 });
  b.move(polar(h, 150), { durationS: 24, gs: liftoffGs, gsFrom: 15, agl: 0 });
  b.move(polar(h, 2500), { durationS: 60, gs: 80, agl: 700 });
  return b;
}

// After take-off: leave towards `bearing` to 7 km.
function departTo(b, bearing) {
  b.move(polar(bearing, 4500), { durationS: 80, gs: 95, agl: 1500 });
  b.move(polar(bearing, 7500), { durationS: 70, gs: 100, agl: 2500 });
  return b;
}

// From 7 km at `bearing` onto a long final for `runway`.
function arriveFrom(b, bearing, runway) {
  const h = runwayHeading(runway);
  b.gap(0, polar(bearing, 7500));
  b.agl = 2500;
  b.move(polar(bearing, 4500), { durationS: 70, gs: 100, agl: 1800 });
  b.move(polar((h + 180) % 360, 3000), { durationS: 80, gs: 90, agl: 900 });
  return b;
}

// Final approach from 3 km to the threshold, down to `minAgl`.
function final(b, runway, { minAgl = 0 } = {}) {
  const h = runwayHeading(runway);
  b.move(polar((h + 180) % 360, 1200), { durationS: 50, gs: 70, agl: 380 });
  b.move(threshold(runway), { durationS: 30, gs: 62, agl: Math.max(minAgl, 15) });
  return b;
}

// Touchdown, rollout to a stop and taxi to the apron.
function fullStop(b, runway) {
  const h = runwayHeading(runway);
  b.move(polar(h, 100), { durationS: 24, gs: 15, gsFrom: 55, agl: 0 });
  b.move(polar(h, 160), { durationS: 12, gs: 5, ground: true, agl: 0 });
  b.move([-150, 200], { durationS: 60, gs: 6, ground: true });
  b.hold(40);
  return b;
}

// Touch-and-go: a short roll without stopping, then climb out.
function touchAndGo(b, runway, { minAgl = 0 } = {}) {
  const h = runwayHeading(runway);
  b.move(polar(h, 0), { durationS: 12, gs: 55, agl: minAgl });
  b.move(polar(h, 300), { durationS: 12, gs: 60, agl: minAgl });
  b.move(polar(h, 2500), { durationS: 60, gs: 80, agl: 700 });
  return b;
}

// Low approach that stays above `minAgl`, then climb out (go-around).
function lowPass(b, runway, { minAgl = 200 } = {}) {
  const h = runwayHeading(runway);
  b.move(polar(h, 0), { durationS: 12, gs: 75, agl: minAgl });
  b.move(polar(h, 2500), { durationS: 60, gs: 85, agl: 900 });
  return b;
}

// Left-hand circuit back onto a 3 km final (from the climb-out end).
function circuit(b, runway) {
  const h = runwayHeading(runway);
  const side = (h + 270) % 360;
  const off = polar(side, 1300);
  const upwind = polar(h, 2500);
  const downwindEnd = polar((h + 180) % 360, 2500);
  b.move([upwind[0] + off[0], upwind[1] + off[1]], { durationS: 50, gs: 85, agl: 1000 });
  b.move([downwindEnd[0] + off[0], downwindEnd[1] + off[1]], { durationS: 120, gs: 90, agl: 1000 });
  b.move(polar((h + 180) % 360, 3000), { durationS: 50, gs: 80, agl: 900 });
  return b;
}

const toArrays = points => points.map(p => [p.t, p.lat, p.lon, p.alt, p.gs, p.track, p.geom]);
const fromArrays = rows => rows.map(([t, lat, lon, alt, gs, track, geom]) => ({ t, lat, lon, alt, gs, track, geom }));

// readsb trace_full JSON for an aircraft, as found in the adsb.lol archive.
function readsbTrace({ icao, registration, type, dayStartS, points }) {
  const json = {
    icao,
    timestamp: dayStartS,
    trace: points.map(p => [
      Math.round((p.t - dayStartS) * 100) / 100, p.lat, p.lon, p.alt, p.gs, p.track,
      0, 0, null, 'adsb_icao', p.geom, null, null, null,
    ]),
  };
  if (registration !== undefined) {
    json.r = registration;
  }
  if (type !== undefined) {
    json.t = type;
  }
  return json;
}

module.exports = {
  REF,
  FIELD_GEOM_FT,
  FIELD_BARO_FT,
  TraceBuilder,
  polar,
  toLatLon,
  threshold,
  takeoff,
  departTo,
  arriveFrom,
  final,
  fullStop,
  touchAndGo,
  lowPass,
  circuit,
  toArrays,
  fromArrays,
  readsbTrace,
};
