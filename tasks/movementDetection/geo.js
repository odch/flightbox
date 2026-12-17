'use strict';

// Flat-earth geometry around the aerodrome reference point, exactly as the
// Python prototype (detect.py / dirrwy.py): equirectangular offsets with
// 111320 m per degree, which is accurate enough within ~10 km.

const METERS_PER_DEGREE = 111320;

const toRad = deg => deg * Math.PI / 180;
const toDeg = rad => rad * 180 / Math.PI;

function offsets(ref, lat, lon) {
  const dy = (lat - ref.lat) * METERS_PER_DEGREE;
  const dx = (lon - ref.lon) * METERS_PER_DEGREE * Math.cos(toRad(ref.lat));
  return { dx, dy };
}

function distanceM(ref, lat, lon) {
  const { dx, dy } = offsets(ref, lat, lon);
  return Math.hypot(dx, dy);
}

// True bearing from the reference point, in [0, 360).
function bearingDeg(ref, lat, lon) {
  const { dx, dy } = offsets(ref, lat, lon);
  return (toDeg(Math.atan2(dx, dy)) + 360) % 360;
}

// Circular mean of angles in degrees, in [0, 360). `list` must not be empty.
function circularMeanDeg(list) {
  let s = 0;
  let c = 0;
  for (const value of list) {
    s += Math.sin(toRad(value));
    c += Math.cos(toRad(value));
  }
  return (toDeg(Math.atan2(s, c)) + 360) % 360;
}

// Smallest absolute difference between two headings, in [0, 180].
function angleDiff(a, b) {
  const d = (((a - b) % 360) + 360) % 360;
  return Math.min(d, 360 - d);
}

// Runway with the nearest heading; on a tie the first one (client order).
function nearestRunway(runways, headingDeg) {
  let best = null;
  let bestDiff = Infinity;
  for (const runway of runways) {
    const diff = angleDiff(runway.headingDeg, headingDeg);
    if (diff < bestDiff) {
      best = runway;
      bestDiff = diff;
    }
  }
  return best;
}

// Sector name for an integer bearing: [fromDeg, toDeg), wrapping through 0
// when fromDeg > toDeg. First match wins; undefined in a gap.
function sectorFor(sectors, bearing) {
  for (const sector of sectors || []) {
    const { fromDeg, toDeg: to } = sector;
    const inside = fromDeg < to
      ? bearing >= fromDeg && bearing < to
      : bearing >= fromDeg || bearing < to;
    if (inside) {
      return sector.name;
    }
  }
  return undefined;
}

module.exports = {
  METERS_PER_DEGREE,
  distanceM,
  bearingDeg,
  circularMeanDeg,
  angleDiff,
  nearestRunway,
  sectorFor,
};
