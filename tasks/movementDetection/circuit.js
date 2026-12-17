'use strict';

// Circuit-pattern detection for aerodromes with a fixed traffic circuit
// (movementDetection.circuit). Where ADS-B coverage ends a few hundred
// feet above the field, the generic detection (detect.js) misses most
// take-offs and landings; the circuit legs are still seen:
// - take-off: the aircraft appears near the field low and climbing, or
//   climbs out of a low pass over the field;
// - landing: a descending base or final at an approach end, or a downwind
//   leg after which the aircraft is lost near the field;
// - touch-and-go: a landing after which it flies again within 5 minutes.
// A descent from the overhead join to the downwind is not a base: a base
// heads for the centreline or is the final itself. The runway follows from
// the approach end or the climb-out track.
//
// Frame: x along circuit.axisDeg from the reference point (the runway
// middle), y across it, positive on the side of the circuit.

const { angleDiff, nearestRunway } = require('./geo');

const RULES = {
  segmentGapS: 300,
  // Take-off seen from its first point: near, low, climbing.
  firstNearM: 3500,
  firstMaxAglFt: 1100,
  firstClimbFt: 100,
  climbWindowS: 90,
  climbRateFtPerMin: 600,
  // Climb-out of a low pass within a segment.
  lowNearM: 2200,
  lowMaxAglFt: 600,
  lowClimbFt: 150,
  lowRepeatS: 120,
  lowBeforeS: 60,
  lowBeforeDescentFt: 80,
  // Base or final at an approach end.
  baseFromEndM: -100,
  baseMaxAlongM: 2500,
  baseMinOffsetM: -500,
  baseMaxOffsetM: 1800,
  baseMaxAglFt: 750,
  baseHeadingTolDeg: 60,
  finalHeadingTolDeg: 30,
  descentWindowS: 60,
  descentFt: 60,
  baseLevelFt: 50,
  baseEndS: 120,
  // Downwind, then lost near the field.
  downwindTrackTolDeg: 35,
  downwindTurnDeg: 40,
  downwindMinS: 15,
  downwindMaxClimbFtPerMin: 200,
  lostWithinS: 240,
  lostNearM: 3500,
  lostMaxAglFt: 1000,
  lostLandingAfterS: 60,
  // Same approach, merged; touch-and-go when flying again.
  mergeS: 180,
  airborneAgainS: 300,
  airborneMinAglFt: 300,
  airborneMinGsKt: 50,
  airborneNearM: 4000,
  climbBeforeLandingS: 60,
  climbHeadingTolDeg: 45,
};

const DEG = Math.PI / 180;
const M_PER_DEG_LAT = 110540;
const M_PER_DEG_LON = 111320;

function frame(cfg) {
  const c = cfg.circuit;
  const axis = c.axisDeg;
  const side = c.side === 'right' ? 1 : -1;
  const ref = cfg.referencePoint;
  const cosLat = Math.cos(ref.lat * DEG);
  const runwayTowards = heading => nearestRunway(cfg.runways, heading);
  return {
    axis,
    halfLength: c.runwayHalfLengthM,
    downwind: c.downwind,
    // Heading of a base leg: from the circuit side to the centreline.
    baseHeading: (axis + side * 90 + 180 + 360) % 360,
    // The runway landed on (or taken off from) heading along / against the axis.
    alongRunway: runwayTowards(axis),
    againstRunway: runwayTowards((axis + 180) % 360),
    toXY(lat, lon) {
      const e = (lon - ref.lon) * M_PER_DEG_LON * cosLat;
      const n = (lat - ref.lat) * M_PER_DEG_LAT;
      const a = axis * DEG;
      return {
        x: e * Math.sin(a) + n * Math.cos(a),
        y: side * (e * Math.cos(a) - n * Math.sin(a)),
      };
    },
  };
}

// The height above the field of each point: geometric where known; else
// the baro altitude corrected by the median geom - baro offset of the
// trace (ADS-B baro is a pressure altitude, off by the QNH); 0 on the
// ground. Points without a usable height are dropped, so is a baro-only
// trace (a few hundred feet off on most days).
function framePoints(points, cfg, f) {
  const offsets = points
    .filter(p => typeof p.alt === 'number' && typeof p.geom === 'number')
    .map(p => p.geom - p.alt)
    .sort((a, b) => a - b);
  const offset = offsets.length > 0 ? offsets[Math.floor(offsets.length / 2)] : null;
  const result = [];
  for (const p of points) {
    let height = null;
    if (typeof p.geom === 'number') {
      height = p.geom - cfg.fieldElevationGeomFt;
    } else if (typeof p.alt === 'number') {
      height = offset === null ? null : p.alt + offset - cfg.fieldElevationGeomFt;
    } else if (p.alt === 'ground') {
      height = 0;
    }
    if (height === null) {
      continue;
    }
    const { x, y } = f.toXY(p.lat, p.lon);
    result.push({
      t: p.t,
      x,
      y,
      agl: height,
      gs: typeof p.gs === 'number' ? p.gs : null,
      track: typeof p.track === 'number' ? p.track : null,
    });
  }
  return result.sort((a, b) => a.t - b.t);
}

function splitSegments(pts) {
  const segments = [];
  for (const p of pts) {
    const segment = segments[segments.length - 1];
    if (segment && p.t - segment[segment.length - 1].t <= RULES.segmentGapS) {
      segment.push(p);
    } else {
      segments.push([p]);
    }
  }
  return segments;
}

// The point about `dtS` seconds after (> 0) or before (< 0) point i.
function pointAt(seg, i, dtS) {
  let j = i;
  if (dtS > 0) {
    while (j + 1 < seg.length && seg[j + 1].t - seg[i].t <= dtS) {
      j += 1;
    }
  } else {
    while (j - 1 >= 0 && seg[i].t - seg[j - 1].t <= -dtS) {
      j -= 1;
    }
  }
  return seg[j];
}

function circuitEvents(points, cfg) {
  const f = frame(cfg);
  const pts = framePoints(points, cfg, f);
  const half = f.halfLength;
  const dw = f.downwind;
  const near = (p, r) => Math.hypot(Math.max(0, Math.abs(p.x) - half), p.y) <= r;
  const onAxis = (track, tol) => track !== null
    && (angleDiff(track, f.axis) <= tol || angleDiff(track, f.axis + 180) <= tol);
  const inDownwind = p => p.y >= dw.minOffsetM && p.y <= dw.maxOffsetM && Math.abs(p.x) <= dw.maxAlongM
    && p.agl >= dw.minAglFt && p.agl <= dw.maxAglFt && onAxis(p.track, RULES.downwindTrackTolDeg);
  const climbRunway = p => {
    if (p.track !== null && angleDiff(p.track, f.axis + 180) <= RULES.climbHeadingTolDeg) {
      return f.againstRunway;
    }
    if (p.track !== null && angleDiff(p.track, f.axis) <= RULES.climbHeadingTolDeg) {
      return f.alongRunway;
    }
    // Crosswind: the turn after the runway end.
    return p.x < 0 ? f.againstRunway : f.alongRunway;
  };

  const events = [];
  for (const seg of splitSegments(pts)) {
    const first = seg[0];
    if (near(first, RULES.firstNearM) && first.agl < RULES.firstMaxAglFt
      && pointAt(seg, 0, RULES.climbWindowS).agl > first.agl + RULES.firstClimbFt) {
      // Back to the ground at a typical climb rate.
      const climbS = Math.max(0, first.agl) / RULES.climbRateFtPerMin * 60;
      events.push({ kind: 'climb', t: first.t - climbS, runway: climbRunway(first) });
    }

    for (let i = 1; i < seg.length; i += 1) {
      const p = seg[i];
      const prev = seg[i - 1];
      if (!(p.agl < RULES.lowMaxAglFt && near(p, RULES.lowNearM))) {
        continue;
      }
      if (prev.agl < RULES.lowMaxAglFt && near(prev, RULES.lowNearM) && p.t - prev.t < RULES.lowRepeatS) {
        continue;
      }
      const after = pointAt(seg, i, RULES.climbWindowS);
      const before = pointAt(seg, i, -RULES.lowBeforeS);
      if (after.agl > p.agl + RULES.lowClimbFt
        && !(before.agl > p.agl + RULES.lowBeforeDescentFt && before.t < p.t)) {
        events.push({ kind: 'climb', t: p.t, runway: climbRunway(p) });
      }
    }

    let candidate = null;
    const flush = () => {
      if (candidate) {
        events.push(candidate);
        candidate = null;
      }
    };
    for (let i = 0; i < seg.length; i += 1) {
      const p = seg[i];
      const end = p.x > 0 ? 1 : -1;
      const along = p.x * end;
      const finalHeading = (f.axis + (end > 0 ? 180 : 0)) % 360;
      const heading = p.track === null
        || angleDiff(p.track, f.baseHeading) <= RULES.baseHeadingTolDeg
        || angleDiff(p.track, finalHeading) <= RULES.finalHeadingTolDeg;
      const inBase = along > half + RULES.baseFromEndM && along < half + RULES.baseMaxAlongM
        && p.y > RULES.baseMinOffsetM && p.y < RULES.baseMaxOffsetM && p.agl < RULES.baseMaxAglFt && heading;
      const before = pointAt(seg, i, -RULES.descentWindowS);
      const descending = before.t < p.t && before.agl > p.agl + RULES.descentFt;
      if (inBase && (descending || (candidate && candidate.end === end && p.agl < candidate.agl + RULES.baseLevelFt))) {
        if (!candidate || candidate.end !== end) {
          flush();
          candidate = {
            kind: 'approach', t: p.t, runway: end > 0 ? f.againstRunway : f.alongRunway, end, agl: p.agl,
          };
        } else {
          candidate.t = p.t;
          candidate.agl = Math.min(candidate.agl, p.agl);
        }
      } else if (candidate && p.t - candidate.t > RULES.baseEndS) {
        flush();
      }
    }
    flush();

    for (let i = 0; i < seg.length; i += 1) {
      if (!inDownwind(seg[i])) {
        continue;
      }
      let j = i;
      while (j + 1 < seg.length && inDownwind(seg[j + 1])
        && angleDiff(seg[j + 1].track, seg[i].track) <= RULES.downwindTurnDeg) {
        j += 1;
      }
      const start = seg[i];
      const end = seg[j];
      i = j;
      if (end.t - start.t < RULES.downwindMinS) {
        continue;
      }
      const climbRate = (end.agl - start.agl) / Math.max(1, end.t - start.t) * 60;
      const last = seg[seg.length - 1];
      if (climbRate < RULES.downwindMaxClimbFtPerMin && last.t - end.t <= RULES.lostWithinS
        && near(last, RULES.lostNearM) && last.agl < RULES.lostMaxAglFt) {
        // Downwind along the axis lands against it.
        const runway = angleDiff(start.track, f.axis) <= RULES.downwindTrackTolDeg
          ? f.againstRunway
          : f.alongRunway;
        events.push({ kind: 'approach', t: last.t + RULES.lostLandingAfterS, runway });
      }
    }
  }
  events.sort((a, b) => a.t - b.t);

  // One event per approach (base and downwind-lost) or climb-out: the
  // later approach candidate wins.
  const merged = [];
  for (const e of events) {
    const same = merged.slice().reverse().find(o => o.kind === e.kind && Math.abs(o.t - e.t) < RULES.mergeS);
    if (same) {
      if (e.kind === 'approach' && e.t >= same.t) {
        same.t = e.t;
        same.runway = e.runway;
      }
      continue;
    }
    merged.push({ kind: e.kind, t: e.t, runway: e.runway });
  }

  const result = [];
  merged.forEach((e, k) => {
    if (e.kind === 'approach') {
      const airborneAgain = pts.some(p => p.t > e.t + 20 && p.t <= e.t + RULES.airborneAgainS
        && p.agl > RULES.airborneMinAglFt && (p.gs === null || p.gs > RULES.airborneMinGsKt)
        && near(p, RULES.airborneNearM));
      const climb = merged.slice(k + 1).find(n => n.kind === 'climb'
        && n.t - e.t <= RULES.airborneAgainS && n.t >= e.t - RULES.climbBeforeLandingS);
      if (climb) {
        climb.used = true;
      }
      result.push({ kind: airborneAgain || climb ? 'touch_and_go' : 'landing', t: e.t, runway: e.runway });
    } else if (!e.used && !result.some(o => o.kind === 'touch_and_go' && e.t - o.t >= 0
      && e.t - o.t <= RULES.airborneAgainS)) {
      result.push({ kind: 'takeoff', t: e.t, runway: e.runway });
    }
  });
  return result;
}

module.exports = { RULES, circuitEvents };
