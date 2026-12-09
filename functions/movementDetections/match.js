'use strict';

// Pure matching of one local day: detected movements (ADS-B / OGN) against
// the movements recorded in Flightbox. The result is stored as
// /movementDetections/days/<date>/match by recompute.js and only rendered by
// the client. See projects/Configuration.md (`movementDetection`).
//
// Rules (validated on LSZE, July 2026): same normalized registration, same
// movement kind (takeoff <-> departure, landing <-> arrival, touch-and-go =
// landing + takeoff), nearest time within `timeToleranceMin`, 1:1; arrivals
// with several landings ("absorbers": circuits, landingCount > 1, go-arounds)
// take the detections of the aircraft within [t - absorbBefore, t +
// absorbAfter]. Manual links and unlinks of the operator take precedence.

const { isoUtcToLocal, isStoredDateTime } = require('../reports/airstat/zurichTime');
const { normalizeRegistration, addressKey, movementRefKey, isPlainObject } = require('./model');

const SOURCE_ORDER = { adsb: 0, ogn: 1 };
const PART_NAMES = { L: 'landing', T: 'takeoff' };
const MIN = 60 * 1000;
const MAX_PREFILL_AIRCRAFT_TYPE = 20;

const compareStrings = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const toIso = t => new Date(t).toISOString();
const localOf = t => isoUtcToLocal(toIso(t));

// Arrays of the config may arrive packinized ({} for []).
const listOf = value => (Array.isArray(value) ? value : isPlainObject(value) ? Object.values(value) : []);

// Shallow copy without undefined / null values.
function defined(object) {
  const result = {};
  Object.keys(object).forEach(key => {
    if (object[key] !== undefined && object[key] !== null) {
      result[key] = object[key];
    }
  });
  return result;
}

const nonEmptyString = value => (typeof value === 'string' && value !== '' ? value : undefined);

function movementRef(m) {
  return defined({
    type: m.type,
    key: m.key,
    dateTime: m.dateTime,
    localTime: isoUtcToLocal(m.dateTime).time,
    immatriculation: m.immatriculation,
    runway: nonEmptyString(m.runway),
    route: nonEmptyString(m.route),
    landingCount: typeof m.landingCount === 'number' ? m.landingCount : undefined,
    goAroundCount: typeof m.goAroundCount === 'number' ? m.goAroundCount : undefined,
    flightType: nonEmptyString(m.flightType),
    aircraftType: nonEmptyString(m.aircraftType),
  });
}

const isAbsorber = m => m.type === 'arrival'
  && (m.arrivalRoute === 'circuits' || m.landingCount > 1 || m.goAroundCount > 0);

// Landings (and go-arounds) a recorded arrival stands for.
const landingsOf = m => (m.landingCount || 1) + (m.goAroundCount || 0);

const partFor = m => (m.type === 'departure' ? 'T' : 'L');

function identityEqual(a, b) {
  return Boolean((a.reg && b.reg && a.reg === b.reg)
    || (a.addressType === 'icao' && b.addressType === 'icao' && a.address === b.address));
}

function kindCompatible(a, b) {
  return a.kind === b.kind || a.kind === 'touch_and_go' || b.kind === 'touch_and_go';
}

// A group takes at most one member per source; the one exception is an
// ADS-B touch-and-go, which OGN reports as a landing plus a takeoff.
function canTake(group, d) {
  const sameSource = group.members.filter(m => m.source === d.source);
  if (sameSource.length === 0) {
    return true;
  }
  if (d.source !== 'ogn' || (d.kind !== 'landing' && d.kind !== 'takeoff')) {
    return false;
  }
  if (!group.members.some(m => m.source === 'adsb' && m.kind === 'touch_and_go')) {
    return false;
  }
  return sameSource.every(m => (m.kind === 'landing' || m.kind === 'takeoff') && m.kind !== d.kind);
}

// Flags of a detection kept after the OGN purge (§6.4): the OGN members
// are gone, but whether their group was towing, towed or of an OGN
// category still decides tow plane rows and the expectation.
const ognHintOf = (hints, id) => (isPlainObject(hints) && isPlainObject(hints[id]) ? hints[id] : null);

function buildGroups(D, duplicateWindowMs, ognHints = null) {
  const groups = [];
  D.forEach(d => {
    let best = null;
    let bestDt = Infinity;
    groups.forEach(group => {
      if (!canTake(group, d)) {
        return;
      }
      let minDt = Infinity;
      group.members.forEach(m => {
        if (m.source !== d.source && identityEqual(m, d) && kindCompatible(m, d)) {
          const dt = Math.abs(m.t - d.t);
          if (dt <= duplicateWindowMs && dt < minDt) {
            minDt = dt;
          }
        }
      });
      // Strictly smaller: on a tie the group created first wins.
      if (minDt < bestDt) {
        best = group;
        bestDt = minDt;
      }
    });
    if (best) {
      best.members.push(d);
    } else {
      groups.push({ members: [d] });
    }
  });

  // When the OGN landing and takeoff of a touch-and-go both lie before the
  // ADS-B touch-and-go time, the takeoff cannot join the landing's group:
  // move such a lone OGN detection into the touch-and-go group.
  const merged = groups.filter(group => {
    const [d] = group.members;
    if (group.members.length !== 1 || d.source !== 'ogn' || (d.kind !== 'landing' && d.kind !== 'takeoff')) {
      return true;
    }
    let best = null;
    let bestDt = Infinity;
    groups.forEach(other => {
      if (other === group || !canTake(other, d)) {
        return;
      }
      const tg = other.members.find(m => m.source === 'adsb' && m.kind === 'touch_and_go');
      const dt = tg && identityEqual(tg, d) ? Math.abs(tg.t - d.t) : Infinity;
      if (dt <= duplicateWindowMs && dt < bestDt) {
        best = other;
        bestDt = dt;
      }
    });
    if (!best) {
      return true;
    }
    best.members.push(d);
    return false;
  });

  return merged.map(group => {
    const { members } = group;
    const primary = members.find(m => m.source === 'adsb') || members[0];
    const ordered = [primary, ...members.filter(m => m !== primary)];
    const firstOf = pick => {
      const found = ordered.find(m => pick(m) !== undefined && pick(m) !== null && pick(m) !== '');
      return found ? pick(found) : undefined;
    };
    const ognMember = members.find(m => m.source === 'ogn');
    const hints = members.map(m => ognHintOf(ognHints, m.id)).filter(Boolean);
    const hintedCategory = hints.map(h => h.category).find(c => typeof c === 'string' && c !== '');
    const links = members.filter(m => isPlainObject(m.d.link))
      .sort((a, b) => (b.d.link.at || 0) - (a.d.link.at || 0));
    const kind = primary.kind;
    const parts = kind === 'touch_and_go' ? ['L', 'T'] : kind === 'landing' ? ['L'] : ['T'];
    return {
      id: primary.id,
      members,
      primary,
      kind,
      t: primary.t,
      reg: firstOf(m => m.reg) || null,
      towed: members.some(m => m.d.towed === true) || hints.some(h => h.towed === true),
      towing: members.some(m => m.d.towing === true) || hints.some(h => h.towing === true),
      category: ognMember ? ognMember.d.category : (hintedCategory || primary.d.category),
      parts,
      landingUnits: parts.includes('L') ? 1 : 0,
      link: links.length > 0 ? links[0].d.link : null,
      unlinked: new Set(members.flatMap(m => (isPlainObject(m.d.unlinked) ? Object.keys(m.d.unlinked) : []))),
      runway: firstOf(m => m.d.runway),
      sector: firstOf(m => m.d.sector),
      aircraftType: members.map(m => m.d.aircraftType).find(type => typeof type === 'string' && type.trim() !== ''),
      linkMissing: false,
    };
  });
}

// The review of the member detection updated last decides the status.
function latestReview(details) {
  let latest = null;
  details.forEach(d => {
    if (isPlainObject(d.review) && (latest === null || (d.review.updatedAt || 0) > (latest.updatedAt || 0))) {
      latest = d.review;
    }
  });
  return latest;
}

function reviewFields(review) {
  return defined({
    status: review.status,
    resolution: review.resolution,
    reason: review.reason,
    note: review.note,
    reviewedAt: review.updatedAt,
    reviewedBy: review.updatedBy,
  });
}

// §7.6: missing and count_differs rows.
function openRowStatus(details) {
  const review = latestReview(details);
  if (!review || !review.status) {
    return { status: 'open' };
  }
  if (review.status === 'done' && (review.resolution === 'linked' || review.resolution === 'recorded')) {
    return { status: 'open', linkLost: true };
  }
  return reviewFields(review);
}

function notExpectedRowStatus(details) {
  const review = latestReview(details);
  return review && review.status ? reviewFields(review) : { status: 'done', resolution: 'not_expected' };
}

// §7.1: live detections (D) and superseded ones (S), with the registration
// resolved through the address memory.
function prepareDetections(detections, memory) {
  const resolveReg = d => normalizeRegistration(d.registration)
    || normalizeRegistration((memory[addressKey(d.addressType, d.address)] || {}).registration)
    || null;

  const entries = Object.entries(isPlainObject(detections) ? detections : {})
    .filter(([, d]) => isPlainObject(d) && isStoredDateTime(d.time));
  const S = entries.filter(([, d]) => d.superseded === true)
    .sort(([a, x], [b, y]) => compareStrings(x.time, y.time) || compareStrings(a, b));
  const D = entries.filter(([, d]) => d.superseded !== true)
    .map(([id, d]) => ({
      id,
      d,
      source: d.source,
      kind: d.kind,
      t: Date.parse(d.time),
      addressType: d.addressType,
      address: d.address,
      reg: resolveReg(d),
    }))
    .sort((a, b) => a.t - b.t || (SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source]) || compareStrings(a.id, b.id));
  return { S, D, resolveReg };
}

/**
 * Pure. What the OGN purge (cleanup.js) keeps of the OGN members: for each
 * remaining detection grouped with a purged OGN detection, the flags of the
 * group ({towing?, towed?, category?}), keyed by detection id. Stored as
 * sources.ogn.retained, so that a tow plane stays a tow plane and a towed
 * glider stays not expected after the purge. Holds no registration,
 * address or type.
 */
function ognPurgeHints({ detections, sources, addressMemory, cfg, purgeIds }) {
  const memory = isPlainObject(addressMemory) ? addressMemory : {};
  const purged = new Set(Array.isArray(purgeIds) ? purgeIds : []);
  const ogn = isPlainObject(sources) && isPlainObject(sources.ogn) ? sources.ogn : {};
  const { D } = prepareDetections(detections, memory);
  const groups = buildGroups(D, cfg.matching.duplicateWindowS * 1000, ogn.retained);
  const hints = {};
  groups.forEach(g => {
    const ognMember = g.members.find(m => m.source === 'ogn' && purged.has(m.id));
    if (!ognMember) {
      return;
    }
    g.members.filter(m => m.source !== 'ogn').forEach(m => {
      const hint = defined({
        towing: g.towing ? true : undefined,
        towed: g.towed ? true : undefined,
        category: g.category !== m.d.category ? g.category : undefined,
      });
      if (Object.keys(hint).length > 0) {
        hints[m.id] = hint;
      }
    });
  });
  return hints;
}

/**
 * computeDayMatch({date, detections, sources, movements, addressMemory, cfg,
 * icao}) -> {rows, groups, movements, summary}
 *
 * detections: {id: detection} of the day; sources: {adsb?, ogn?} ingest
 * metadata; movements: [{type, key, dateTime, immatriculation, runway,
 * departureRoute|arrivalRoute, landingCount, goAroundCount, flightType,
 * aircraftType, anonymized}]; addressMemory: {'<addressType>_<address>':
 * {registration}}; cfg: the movementDetection block; icao: the aerodrome.
 */
function computeDayMatch({ date, detections, sources, movements, addressMemory, cfg, icao }) {
  const matching = cfg.matching;
  const gliders = cfg.gliders || {};
  const toleranceMs = matching.timeToleranceMin * MIN;
  const absorbBeforeMs = matching.absorbBeforeMin * MIN;
  const absorbAfterMs = matching.absorbAfterMin * MIN;
  const duplicateWindowMs = matching.duplicateWindowS * 1000;
  const notExpectedCategories = listOf(cfg.notExpectedCategories);
  const memory = isPlainObject(addressMemory) ? addressMemory : {};

  // --- 7.1 preparation ------------------------------------------------------
  const M = (Array.isArray(movements) ? movements : [])
    .filter(m => m && m.anonymized !== true
      && (m.type === 'departure' || m.type === 'arrival')
      && typeof m.key === 'string'
      && normalizeRegistration(m.immatriculation)
      && isStoredDateTime(m.dateTime)
      && isoUtcToLocal(m.dateTime).date === date)
    .map(m => ({
      ...m,
      reg: normalizeRegistration(m.immatriculation),
      t: Date.parse(m.dateTime),
      route: m.type === 'departure' ? m.departureRoute : m.arrivalRoute,
      refKey: movementRefKey(m.type, m.key),
    }))
    .sort((a, b) => a.t - b.t || compareStrings(a.refKey, b.refKey));

  const coverage = Object.values(isPlainObject(sources) ? sources : {})
    .filter(s => isPlainObject(s) && isPlainObject(s.coverage) && !s.purgedAt
      && isStoredDateTime(s.coverage.startAt) && isStoredDateTime(s.coverage.endAt))
    .map(s => [Date.parse(s.coverage.startAt), Date.parse(s.coverage.endAt)]);
  const covered = m => coverage.some(([start, end]) => start <= m.t && m.t <= end);

  const { S, D, resolveReg } = prepareDetections(detections, memory);

  const regsWithMovement = new Set(M.map(m => m.reg));

  // --- 7.2 cross-source groups ------------------------------------------------
  const ogn = isPlainObject(sources) && isPlainObject(sources.ogn) ? sources.ogn : {};
  const groups = buildGroups(D, duplicateWindowMs, ogn.retained);

  // --- 7.3 expectation ---------------------------------------------------------
  const selfLaunch = new Set(listOf(gliders.selfLaunchRegistrations));
  const notExpectedReason = g => {
    if (g.link) return null;
    if (g.towed && gliders.aerotowed === 'not_expected') return 'aerotowed';
    if (g.category === 'glider' && !g.towed && gliders.untowed === 'not_expected'
      && !(g.reg && (selfLaunch.has(g.reg) || regsWithMovement.has(g.reg)))) return 'untowed_glider';
    if (notExpectedCategories.includes(g.category)) return 'category';
    return null;
  };
  groups.forEach(g => {
    g.notExpected = notExpectedReason(g);
  });
  const expected = groups.filter(g => !g.notExpected);

  // --- 7.4 matching state ------------------------------------------------------
  const used = new Map(groups.map(g => [g.id, new Set()]));
  const partMatch = new Map(groups.map(g => [g.id, new Map()])); // part -> refKey
  const movementMatches = new Map(M.map(m => [m.refKey, []])); // [{g, parts}]
  const cap = new Map(M.map(m => {
    if (m.type === 'departure') return [m.refKey, { T: 1, L: 0 }];
    if (!isAbsorber(m)) return [m.refKey, { L: 1, T: 0 }];
    const n = landingsOf(m);
    return [m.refKey, { L: n, T: n - 1 }];
  }));
  const isUsed = (g, part) => used.get(g.id).has(part);
  const hasUnusedPart = g => g.parts.some(part => !isUsed(g, part));
  const isMatched = g => partMatch.get(g.id).size > 0;
  const excluded = (g, m) => g.unlinked.has(m.refKey);

  const consumeMatch = (g, part, m) => {
    used.get(g.id).add(part);
    partMatch.get(g.id).set(part, m.refKey);
    const list = movementMatches.get(m.refKey);
    let entry = list.find(item => item.g === g);
    if (!entry) {
      entry = { g, parts: new Set() };
      list.push(entry);
    }
    entry.parts.add(part);
  };
  const consumeForRow = g => g.parts.forEach(part => used.get(g.id).add(part));

  const towRegs = new Set(gliders.towPlanes === 'daily_count'
    ? [
      ...groups.filter(g => g.towing).map(g => g.reg).filter(Boolean),
      ...listOf(gliders.towPlaneRegistrations),
    ]
    : []);
  const isTowReg = reg => Boolean(reg) && towRegs.has(reg);

  // Pass 0: manual links override everything and ignore capacity.
  expected.filter(g => g.link).forEach(g => {
    const m = M.find(x => x.type === g.link.type && x.key === g.link.key);
    if (!m) {
      g.linkMissing = true; // dangling: treated as unmatched
      return;
    }
    const c = cap.get(m.refKey);
    g.parts.forEach(part => {
      if (!isUsed(g, part)) {
        consumeMatch(g, part, m);
        c[part] = Math.max(0, (c[part] || 0) - 1);
      }
    });
  });

  // Pass 1: tow planes, compared per aircraft and day by landing count.
  const towRows = [];
  const towMovementRow = new Map(); // refKey -> rowId (non-missing tow rows)
  [...towRegs].sort().forEach(reg => {
    const G = expected.filter(g => !g.link && g.reg === reg && hasUnusedPart(g) && !isMatched(g));
    const Mr = M.filter(m => m.reg === reg);
    if (G.length === 0) {
      return;
    }
    const detectedLandings = G.reduce((sum, g) => sum + g.landingUnits, 0);
    const recordedLandings = Mr.filter(m => m.type === 'arrival').reduce((sum, m) => sum + landingsOf(m), 0);
    const kind = Mr.length === 0 ? 'missing'
      : recordedLandings < detectedLandings - gliders.towCountTolerance ? 'count_differs' : 'matched';
    const id = `t_${reg}`;
    G.forEach(consumeForRow);
    if (kind !== 'missing') {
      Mr.forEach(m => towMovementRow.set(m.refKey, id));
    }
    towRows.push({ id, reg, kind, groups: G, movements: Mr, counts: { recordedLandings, detectedLandings } });
  });

  // Pass 2: 1:1, global greedy by time difference.
  const greedy = (movementList, groupList) => {
    const pairs = [];
    movementList.forEach(m => {
      const part = partFor(m);
      if (!(cap.get(m.refKey)[part] > 0)) {
        return;
      }
      groupList.forEach(g => {
        if (g.reg !== m.reg || !g.parts.includes(part) || isUsed(g, part) || excluded(g, m)) {
          return;
        }
        const dt = Math.abs(g.t - m.t);
        if (dt <= toleranceMs) {
          pairs.push({ m, g, part, dt });
        }
      });
    });
    pairs.sort((a, b) => a.dt - b.dt || compareStrings(a.m.key, b.m.key) || compareStrings(a.g.id, b.g.id));
    const matched = [];
    pairs.forEach(({ m, g, part }) => {
      const c = cap.get(m.refKey);
      if (c[part] > 0 && !isUsed(g, part)) {
        consumeMatch(g, part, m);
        c[part] -= 1;
        matched.push(g);
      }
    });
    return matched;
  };

  greedy(
    M.filter(m => !isTowReg(m.reg) && !isAbsorber(m)),
    expected.filter(g => !isTowReg(g.reg)),
  );

  // Pass 3: absorbers. All absorbers of an aircraft share its groups:
  // pairs (group, absorber) are filled globally by time difference, and
  // the excess is decided only after every absorber has consumed, so the
  // next circuits session's landings are not taken by the previous one.
  const countRows = [];
  const inWindow = (g, m) => g.t >= m.t - absorbBeforeMs && g.t <= m.t + absorbAfterMs;
  const absorbers = M.filter(m => isAbsorber(m) && !isTowReg(m.reg));
  absorbers.forEach(m => {
    const c = cap.get(m.refKey);
    if (m.arrivalRoute === 'circuits') {
      // Flightbox records circuits as a departure plus an arrival; the
      // arrival's 2N movements already include the first takeoff. Only the
      // circuits departures of this session count: after the previous
      // absorber arrival of the aircraft and not after this one.
      const n = landingsOf(m);
      const previous = absorbers.filter(x => x.reg === m.reg && x.t < m.t).map(x => x.t);
      const sessionStart = previous.length > 0 ? Math.max(...previous) : -Infinity;
      const takenByLinks = Math.max(0, (n - 1) - c.T);
      const k = M.filter(d => d.type === 'departure' && d.reg === m.reg && d.departureRoute === 'circuits'
        && d.t > sessionStart && d.t <= m.t
        && movementMatches.get(d.refKey).some(({ g }) => inWindow(g, m))).length;
      c.T = Math.max(0, n - k - takenByLinks);
    }
  });
  const isCandidate = (g, m) => g.reg === m.reg && inWindow(g, m) && !excluded(g, m);
  const absorberPool = expected.filter(g => hasUnusedPart(g) && absorbers.some(m => isCandidate(g, m)));
  const pairs = [];
  absorbers.forEach(m => absorberPool.forEach(g => {
    if (isCandidate(g, m)) pairs.push({ g, m, dt: Math.abs(g.t - m.t) });
  }));
  pairs.sort((a, b) => a.dt - b.dt || a.m.t - b.m.t || compareStrings(a.m.refKey, b.m.refKey) || compareStrings(a.g.id, b.g.id));
  // A pure takeoff after the arrival cannot belong to its pattern (it is a
  // new departure) unless it lies before a landing the arrival absorbed.
  const lastLanding = new Map();
  const consumePair = ({ g, m }) => {
    const c = cap.get(m.refKey);
    g.parts.forEach(part => {
      if (!isUsed(g, part) && c[part] > 0) {
        consumeMatch(g, part, m);
        c[part] -= 1;
        if (part === 'L') lastLanding.set(m.refKey, Math.max(lastLanding.get(m.refKey) || -Infinity, g.t));
      }
    });
  };
  const lateTakeoff = ({ g, m }) => g.kind === 'takeoff' && g.t > m.t;
  pairs.filter(pair => !lateTakeoff(pair)).forEach(consumePair);
  pairs.filter(lateTakeoff)
    .filter(({ g, m }) => g.t < (lastLanding.get(m.refKey) || -Infinity))
    .forEach(consumePair);

  // Excess landings go to the nearest absorber whose window holds them.
  const excessOf = new Map(absorbers.map(m => [m.refKey, []]));
  absorberPool
    .filter(g => g.parts.includes('L') && !isUsed(g, 'L'))
    .forEach(g => {
      const nearest = pairs.find(pair => pair.g === g);
      excessOf.get(nearest.m.refKey).push(g);
    });
  absorbers.forEach(m => {
    const excess = excessOf.get(m.refKey);
    if (excess.length === 0) {
      return;
    }
    excess.forEach(consumeForRow);
    const matchedLandings = movementMatches.get(m.refKey).filter(({ parts }) => parts.has('L')).length;
    countRows.push({
      id: `c_${m.type}_${m.key}`,
      m,
      groups: excess,
      counts: { recordedLandings: landingsOf(m), detectedLandings: matchedLandings + excess.length },
    });
  });

  // Pass 3b: extra landings of an aircraft around a regular arrival that
  // has its landing (count compared per aircraft and day).
  const landingMatchedTo = m => movementMatches.get(m.refKey).filter(({ parts }) => parts.has('L'));
  const R = M.filter(m => m.type === 'arrival' && !isAbsorber(m) && !isTowReg(m.reg) && landingMatchedTo(m).length > 0);
  const extraLandings = new Map(R.map(m => [m.refKey, []]));
  expected
    .filter(g => !isTowReg(g.reg) && used.get(g.id).size === 0 && g.parts.includes('L'))
    .sort((a, b) => a.t - b.t || compareStrings(a.id, b.id))
    .forEach(g => {
      const cands = R.filter(m => m.reg === g.reg && inWindow(g, m) && !excluded(g, m))
        .sort((a, b) => Math.abs(g.t - a.t) - Math.abs(g.t - b.t) || compareStrings(a.key, b.key));
      if (cands.length > 0) {
        extraLandings.get(cands[0].refKey).push(g);
      }
    });
  R.forEach(m => {
    const excess = extraLandings.get(m.refKey);
    if (excess.length === 0) {
      return;
    }
    excess.forEach(consumeForRow);
    countRows.push({
      id: `c_arrival_${m.key}`,
      m,
      groups: excess,
      counts: { recordedLandings: 1, detectedLandings: landingMatchedTo(m).length + excess.length },
    });
  });

  // Pass 4: not-expected groups against movements still without detection
  // (recorded glider flights, recorded 'other' traffic).
  const inCountRow = new Set(countRows.map(row => row.m.refKey));
  const NE = groups.filter(g => g.notExpected && used.get(g.id).size === 0);
  const U = M.filter(m => !isTowReg(m.reg) && movementMatches.get(m.refKey).length === 0 && !inCountRow.has(m.refKey));
  const matchedNotExpected = new Set(greedy(U, NE).map(g => g.id));

  // --- 7.5 rows --------------------------------------------------------------------
  const rows = {};
  const byTime = (a, b) => a.t - b.t || compareStrings(a.id, b.id);

  const detailsOf = list => list.flatMap(g => g.members.map(m => m.d));

  const display = list => {
    const sorted = [...list].sort(byTime);
    const first = sorted[0];
    const fields = {
      sortTime: toIso(first.t),
      localTime: localOf(first.t).time,
    };
    const kinds = new Set(sorted.map(g => g.kind));
    fields.detectionKind = kinds.size === 1 ? first.kind : 'mixed';
    const withReg = sorted.find(g => g.reg);
    if (withReg) {
      fields.registration = withReg.reg;
    } else {
      fields.address = first.primary.address;
      fields.addressType = first.primary.addressType;
    }
    const aircraftType = sorted.map(g => g.aircraftType).find(Boolean);
    if (aircraftType) fields.aircraftType = aircraftType;
    const runway = sorted.map(g => g.runway).find(Boolean);
    if (runway) fields.runway = runway;
    const sector = sorted.map(g => g.sector).find(Boolean);
    if (sector) fields.sector = sector;
    fields.sources = {};
    fields.detectionIds = {};
    sorted.forEach(g => g.members.forEach(m => {
      fields.sources[m.source] = true;
      fields.detectionIds[m.id] = true;
    }));
    return fields;
  };

  const prefillFor = g => {
    const local = localOf(g.t);
    const aircraftType = g.aircraftType && g.aircraftType.length <= MAX_PREFILL_AIRCRAFT_TYPE ? g.aircraftType : undefined;
    const base = { date: local.date, time: local.time, immatriculation: g.reg || undefined, aircraftType, runway: g.runway };
    if (g.kind === 'takeoff') {
      return defined({ movementType: 'departure', ...base, departureRoute: g.sector });
    }
    return defined({ movementType: 'arrival', ...base, arrivalRoute: g.sector, landingCount: 1 });
  };

  const towPrefill = (row) => {
    const sorted = [...row.groups].sort(byTime);
    const landings = sorted.filter(g => g.parts.includes('L'));
    const pool = landings.length > 0 ? landings : sorted;
    const last = pool[pool.length - 1];
    const local = localOf(last.t);
    const runwayCounts = new Map();
    sorted.forEach(g => {
      if (g.runway) runwayCounts.set(g.runway, (runwayCounts.get(g.runway) || 0) + 1);
    });
    let runway;
    runwayCounts.forEach((count, name) => {
      if (runway === undefined || count > runwayCounts.get(runway)) runway = name;
    });
    const aircraftType = sorted.map(g => g.aircraftType).find(Boolean);
    return defined({
      movementType: 'arrival',
      date: local.date,
      time: local.time,
      immatriculation: row.reg,
      aircraftType: aircraftType && aircraftType.length <= MAX_PREFILL_AIRCRAFT_TYPE ? aircraftType : undefined,
      runway,
      arrivalRoute: 'circuits',
      location: icao,
      flightType: 'aerotow',
      landingCount: row.counts.detectedLandings,
    });
  };

  // Matched rows: one per movement with at least one matched group.
  const movementRowId = new Map();
  M.forEach(m => {
    const matches = movementMatches.get(m.refKey);
    if (matches.length === 0) {
      return;
    }
    const matchedGroups = matches.map(({ g }) => g);
    const id = `m_${m.type}_${m.key}`;
    const row = { kind: 'matched', status: 'matched', ...display(matchedGroups) };
    const linkedMember = detailsOf(matchedGroups)
      .find(d => isPlainObject(d.link) && d.link.type === m.type && d.link.key === m.key);
    if (linkedMember) {
      const review = isPlainObject(linkedMember.review) ? linkedMember.review : {};
      row.resolution = review.resolution === 'recorded' ? 'recorded' : 'linked';
      if (review.updatedAt) row.reviewedAt = review.updatedAt;
      if (review.updatedBy) row.reviewedBy = review.updatedBy;
    } else {
      row.resolution = 'auto';
    }
    row.movement = movementRef(m);
    if (isAbsorber(m)) {
      row.counts = {
        recordedLandings: landingsOf(m),
        detectedLandings: matches.filter(({ parts }) => parts.has('L')).length,
      };
    }
    if (matches.length === 1) {
      const g = matches[0].g;
      const deviations = { timeDiffMin: Math.round((g.t - m.t) / MIN) || 0 };
      if (m.runway && g.runway && m.runway !== g.runway) {
        deviations.runway = { recorded: m.runway, detected: g.runway };
      }
      if (m.route && g.sector && m.route !== 'circuits' && m.route !== g.sector) {
        deviations.route = { recorded: m.route, detected: g.sector };
      }
      if (g.kind === 'touch_and_go' && partMatch.get(g.id).size === 1) {
        const uncovered = g.parts.find(part => !partMatch.get(g.id).has(part));
        deviations.partial = PART_NAMES[uncovered];
      }
      row.deviations = deviations;
    }
    rows[id] = row;
    movementRowId.set(m.refKey, id);
  });

  // Count differs: absorber and regular-arrival excess rows.
  countRows.forEach(({ id, m, groups: excess, counts }) => {
    rows[id] = {
      kind: 'count_differs',
      ...openRowStatus(detailsOf(excess)),
      ...display(excess),
      movement: movementRef(m),
      counts,
    };
  });

  // Tow plane aggregates.
  towRows.forEach(row => {
    const status = row.kind === 'matched'
      ? { status: 'matched', resolution: 'auto' }
      : openRowStatus(detailsOf(row.groups));
    const result = {
      kind: row.kind,
      ...status,
      ...display(row.groups),
      detectionKind: 'mixed',
      counts: row.counts,
      towPlane: true,
    };
    if (row.movements.length > 0) {
      result.movements = {};
      row.movements.forEach(m => {
        result.movements[m.refKey] = movementRef(m);
      });
    }
    if (row.kind !== 'matched') {
      result.prefill = towPrefill(row);
    }
    rows[row.id] = result;
  });

  // Missing: expected groups without any matched or row-consumed part.
  const missingGroups = expected.filter(g => used.get(g.id).size === 0);
  missingGroups.forEach(g => {
    rows[`d_${g.id}`] = {
      kind: 'missing',
      ...openRowStatus(detailsOf([g])),
      ...display([g]),
      prefill: prefillFor(g),
    };
  });

  // Not expected (unless matched in Pass 4).
  const notExpectedGroups = groups.filter(g => g.notExpected && !matchedNotExpected.has(g.id));
  notExpectedGroups.forEach(g => {
    rows[`x_${g.id}`] = {
      kind: 'not_expected',
      ...notExpectedRowStatus(detailsOf([g])),
      ...display([g]),
      notExpectedReason: g.notExpected,
    };
  });

  // Superseded: kept for their operator state, never matched.
  S.forEach(([id, d]) => {
    const t = Date.parse(d.time);
    const reg = resolveReg(d);
    const row = {
      kind: 'superseded',
      status: 'none',
      sortTime: d.time,
      localTime: localOf(t).time,
      detectionKind: d.kind,
    };
    if (reg) {
      row.registration = reg;
    } else {
      row.address = d.address;
      row.addressType = d.addressType;
    }
    if (nonEmptyString(d.aircraftType)) row.aircraftType = d.aircraftType;
    if (nonEmptyString(d.runway)) row.runway = d.runway;
    if (nonEmptyString(d.sector)) row.sector = d.sector;
    row.sources = { [d.source]: true };
    row.detectionIds = { [id]: true };
    if (isPlainObject(d.review)) {
      const { history, ...review } = d.review;
      row.review = review;
    }
    rows[`s_${id}`] = row;
  });

  // Not detected, and the movements map.
  const movementsOut = {};
  M.forEach(m => {
    const hasGroup = movementMatches.get(m.refKey).length > 0;
    const towRowId = towMovementRow.get(m.refKey);
    let state;
    let rowId;
    if (hasGroup || towRowId) {
      state = 'matched';
      rowId = hasGroup ? movementRowId.get(m.refKey) : towRowId;
    } else if (!covered(m)) {
      state = 'not_covered';
    } else {
      state = 'not_detected';
      rowId = `n_${m.type}_${m.key}`;
      rows[rowId] = {
        kind: 'not_detected',
        status: 'none',
        sortTime: m.dateTime,
        localTime: isoUtcToLocal(m.dateTime).time,
        registration: m.reg,
        movement: movementRef(m),
      };
    }
    movementsOut[m.refKey] = defined({ ...movementRef(m), state, rowId });
  });

  // Groups (the actions expand detection ids with them).
  const groupsOut = {};
  groups.forEach(g => {
    groupsOut[g.id] = defined({
      detectionIds: Object.fromEntries(g.members.map(m => [m.id, true])),
      kind: g.kind,
      registration: g.reg || undefined,
      time: toIso(g.t),
    });
  });

  // --- 7.7 summary -----------------------------------------------------------------
  const rowList = Object.values(rows);
  const matchedTowGroups = new Set(towRows.filter(row => row.kind === 'matched').flatMap(row => row.groups.map(g => g.id)));
  const isOpenish = row => row.status === 'open' || row.status === 'in_clarification';
  let missing = missingGroups.filter(g => isOpenish(rows[`d_${g.id}`])).length;
  countRows.forEach(({ id, groups: excess }) => {
    if (isOpenish(rows[id])) missing += excess.length;
  });
  towRows.forEach(row => {
    if (row.kind !== 'matched' && isOpenish(rows[row.id])) missing += row.groups.length;
  });
  const movementStates = Object.values(movementsOut).map(m => m.state);
  const summary = {
    detected: expected.length,
    matched: expected.filter(g => isMatched(g) || matchedTowGroups.has(g.id)).length,
    missing,
    notExpected: notExpectedGroups.length,
    notDetected: rowList.filter(row => row.kind === 'not_detected').length,
    superseded: rowList.filter(row => row.kind === 'superseded').length,
    open: rowList.filter(row => row.status === 'open').length,
    inClarification: rowList.filter(row => row.status === 'in_clarification').length,
    done: rowList.filter(row => row.status === 'done').length,
    coverage: {
      recorded: movementStates.filter(state => state !== 'not_covered').length,
      withDetection: movementStates.filter(state => state === 'matched').length,
    },
  };

  return { rows, groups: groupsOut, movements: movementsOut, summary };
}

module.exports = { computeDayMatch, ognPurgeHints, isAbsorber, landingsOf };
