'use strict';

// Take-off / landing detection for one aircraft: a port of the Python
// prototype detect.py (classification) and dirrwy.py (runway, sector).
// Points are {t, lat, lon, alt, gs, track, geom}: t in epoch seconds, alt
// the baro altitude ('ground' | ft | null), geom the WGS84 height (ft).

const { distanceM, bearingDeg, circularMeanDeg, nearestRunway, sectorFor } = require('./geo');
const { localDateOf } = require('./dates');
const { circuitEvents } = require('./circuit');

const POSTED_KINDS = ['takeoff', 'landing', 'touch_and_go'];

// The API accepts minAglFt only within this range (ingest.js). A
// touch-and-go outside it comes from a faulty altitude source (e.g. a baro
// altitude stuck at -1000 ft); it is counted as invalidAltitude and not
// posted, since one rejected item would fail the whole upload.
const MIN_AGL_LIMIT_FT = 2000;

const isNumber = value => typeof value === 'number';

// Height above the field in ft, or null when the point has no altitude.
function agl(p, cfg) {
  if (p.alt === 'ground') {
    return 0;
  }
  if (isNumber(p.geom)) {
    return p.geom - cfg.fieldElevationGeomFt;
  }
  if (isNumber(p.alt)) {
    return p.alt - cfg.fieldElevationBaroFt;
  }
  return null;
}

const dist = (p, cfg) => distanceM(cfg.referencePoint, p.lat, p.lon);

// A gap of more than `gapS` between two points starts a new segment.
function splitSegments(pts, gapS) {
  const segments = [];
  let segment = [];
  for (const p of pts) {
    if (segment.length > 0 && p.t - segment[segment.length - 1].t > gapS) {
      segments.push(segment);
      segment = [];
    }
    segment.push(p);
  }
  if (segment.length > 0) {
    segments.push(segment);
  }
  return segments;
}

// Verbatim port of detect.classify. Returns raw events {kind, t[, minAgl]}
// with kind takeoff | landing | touch_and_go | low_pass | ground_only.
function classifySegment(pts, cfg) {
  const n = pts.length;
  const nearLow = pts.map(p => {
    const a = agl(p, cfg);
    return a !== null && a < cfg.lowAglFt && dist(p, cfg) < cfg.nearRadiusM;
  });
  const events = [];
  let i = 0;
  while (i < n) {
    if (!nearLow[i]) {
      i += 1;
      continue;
    }
    let j = i;
    while (j + 1 < n && nearLow[j + 1]) {
      j += 1;
    }
    const prev = pts[i - 1];
    // Python: `i > 0 and (agl or 0) >= LOW or (i > 0 and dist >= R)`.
    const beforeAir = i > 0
      && ((agl(prev, cfg) || 0) >= cfg.lowAglFt || dist(prev, cfg) >= cfg.nearRadiusM);
    const afterAir = j < n - 1;
    const first = i === 0;
    const last = j === n - 1;
    const contact = pts.slice(i, j + 1);
    const stopped = contact.some(p =>
      (isNumber(p.gs) && p.gs < cfg.stoppedMaxGsKt) || p.alt === 'ground');
    const tIn = pts[i].t;
    const tOut = pts[j].t;
    if (beforeAir && afterAir) {
      if (stopped) {
        events.push({ kind: 'landing', t: tIn });
        events.push({ kind: 'takeoff', t: tOut });
      } else {
        let minAgl = Infinity;
        for (const p of contact) {
          const a = agl(p, cfg);
          if (a !== null && a < minAgl) {
            minAgl = a;
          }
        }
        events.push(minAgl < cfg.touchAndGoMaxAglFt
          ? { kind: 'touch_and_go', t: tIn, minAgl }
          : { kind: 'low_pass', t: tIn, minAgl });
      }
    } else if (beforeAir && last) {
      events.push({ kind: 'landing', t: tIn });
    } else if (first && afterAir) {
      events.push({ kind: 'takeoff', t: tOut });
    } else if (first && last) {
      events.push({ kind: 'ground_only', t: tIn });
    }
    i = j + 1;
  }
  return events;
}

// Runway from the circular mean track of fast, low points near the field
// within +-windowS of the event: the first N for a take-off, the last N for
// a landing or touch-and-go. `pts` is the full, unsplit sorted trace.
function runwayFor(pts, ev, cfg) {
  const rt = cfg.runwayTrack;
  const tracks = [];
  for (const p of pts) {
    if (Math.abs(p.t - ev.t) > rt.windowS) {
      continue;
    }
    if (isNumber(p.track) && isNumber(p.gs) && p.gs > rt.minGsKt
      && dist(p, cfg) < rt.maxDistM && (agl(p, cfg) || 0) < rt.maxAglFt) {
      tracks.push(p.track);
    }
  }
  const selected = ev.kind === 'takeoff' ? tracks.slice(0, rt.points) : tracks.slice(-rt.points);
  if (selected.length === 0) {
    return null;
  }
  const heading = circularMeanDeg(selected);
  const runway = nearestRunway(cfg.runways, heading);
  if (!runway) {
    return null;
  }
  return { name: runway.name, headingDeg: Math.round(heading) % 360 };
}

// First point beyond the sector ring after a take-off (scanning forward
// from the point nearest the event) or before a landing (scanning back).
function sectorPoint(pts, ev, cfg) {
  if (pts.length === 0) {
    return null;
  }
  let nearest = 0;
  for (let k = 1; k < pts.length; k += 1) {
    if (Math.abs(pts[k].t - ev.t) < Math.abs(pts[nearest].t - ev.t)) {
      nearest = k;
    }
  }
  if (ev.kind === 'takeoff') {
    for (let k = nearest; k < pts.length; k += 1) {
      if (dist(pts[k], cfg) > cfg.sectorRingM) {
        return pts[k];
      }
    }
  } else {
    for (let k = nearest; k >= 0; k -= 1) {
      if (dist(pts[k], cfg) > cfg.sectorRingM) {
        return pts[k];
      }
    }
  }
  return null;
}

const byTime = (a, b) => a.t - b.t;

// Raw events of the generic detection, or of the circuit-pattern
// detection (circuit.js, with the runway) where the aerodrome has a
// circuit block.
function rawEvents(pts, cfg) {
  if (cfg.circuit) {
    return circuitEvents(pts, cfg);
  }
  return splitSegments(pts, cfg.segmentGapS).flatMap(seg => classifySegment(seg, cfg));
}

// Detections of one aircraft {address, registration?, aircraftType?,
// points}. With `date`, only detections on that Zurich date are kept (D10).
// `stats`, when given, counts the events that are not posted.
function detectAircraft(aircraft, cfg, { date, stats } = {}) {
  const pts = aircraft.points.slice().sort(byTime);
  const raw = rawEvents(pts, cfg);
  const detections = [];
  const count = key => {
    if (stats) {
      stats[key] = (stats[key] || 0) + 1;
    }
  };
  for (const ev of raw) {
    if (!POSTED_KINDS.includes(ev.kind)) {
      count(ev.kind);
      continue;
    }
    if (ev.kind === 'touch_and_go' && ev.minAgl !== undefined
      && !(Math.abs(Math.round(ev.minAgl)) <= MIN_AGL_LIMIT_FT)) {
      count('invalidAltitude');
      continue;
    }
    const det = {
      kind: ev.kind,
      time: Math.round(ev.t),
      address: aircraft.address,
      addressType: 'icao',
    };
    if (aircraft.registration) {
      det.registration = aircraft.registration;
    }
    if (aircraft.aircraftType) {
      det.aircraftType = aircraft.aircraftType;
    }
    det.category = 'unknown';
    const runway = ev.runway
      ? { name: ev.runway.name, headingDeg: Math.round(ev.runway.headingDeg) % 360 }
      : runwayFor(pts, ev, cfg);
    if (runway) {
      det.runway = runway.name;
      det.headingDeg = runway.headingDeg;
    }
    if (ev.kind !== 'touch_and_go') {
      const sp = sectorPoint(pts, ev, cfg);
      if (sp) {
        const bearing = Math.round(bearingDeg(cfg.referencePoint, sp.lat, sp.lon)) % 360;
        const sector = sectorFor(ev.kind === 'takeoff' ? cfg.departureSectors : cfg.arrivalSectors, bearing);
        if (sector !== undefined) {
          det.sector = sector;
        }
        det.bearingDeg = bearing;
      }
    } else if (ev.minAgl !== undefined) {
      det.minAglFt = Math.round(ev.minAgl);
    }
    if (date !== undefined && localDateOf(det.time) !== date) {
      count('otherDate');
      continue;
    }
    detections.push(det);
  }
  return detections;
}

module.exports = {
  POSTED_KINDS,
  MIN_AGL_LIMIT_FT,
  agl,
  splitSegments,
  classifySegment,
  runwayFor,
  sectorPoint,
  detectAircraft,
};
