'use strict';

// ADS-B source: streams the adsb.lol daily archive (GitHub release parts
// of one tar, ~3.5 GB), keeps the traces near the aerodrome and detects
// movements. Port of the prototype extract.py. Nothing is written to disk.

const zlib = require('zlib');
const { parseTar, toBuffer } = require('./tar');
const { detectAircraft } = require('./detect');
const { normalizeRegistration } = require('./payload');

const USER_AGENT = 'flightbox-movement-detection';
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
const RESUME_DELAYS_MS = [5000, 15000, 45000];
const RUN_ATTEMPTS = 3;
const RUN_RETRY_DELAY_MS = 60000;
const ICAO_RE = /^[0-9a-f]{6}$/;

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function archiveTag(utcDay) {
  return `v${utcDay.replace(/-/g, '.')}-planes-readsb-prod-0`;
}

function getHeader(res, name) {
  const headers = res.headers;
  if (!headers) {
    return null;
  }
  if (typeof headers.get === 'function') {
    return headers.get(name);
  }
  const key = Object.keys(headers).find(k => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? null : headers[key];
}

const isOk = res => res.status >= 200 && res.status < 300;

function httpError(res, what) {
  const error = new Error(`${what}: HTTP ${res.status}`);
  error.status = res.status;
  return error;
}

function notPublished(message) {
  const error = new Error(message);
  error.code = 'NOT_PUBLISHED';
  return error;
}

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Download URLs of the archive parts (.tar.aa, .tar.ab, ...) in order.
async function listArchiveParts({ utcDay, fetch, token }) {
  const tag = archiveTag(utcDay);
  const url = `https://api.github.com/repos/adsblol/globe_history_${utcDay.slice(0, 4)}/releases/tags/${tag}`;
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': USER_AGENT };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(url, { headers });
  if (res.status === 404) {
    throw notPublished(`ADS-B archive ${tag} is not published yet`);
  }
  if (!isOk(res)) {
    throw httpError(res, `GitHub release ${tag}`);
  }
  const release = await res.json();
  const partRe = new RegExp(`^${escapeRegExp(tag)}\\.tar\\.[a-z]{2}$`);
  const assets = (Array.isArray(release.assets) ? release.assets : [])
    .filter(asset => asset && typeof asset.name === 'string' && partRe.test(asset.name))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (assets.length === 0 || assets.some(asset => asset.state !== undefined && asset.state !== 'uploaded')) {
    throw notPublished(`ADS-B archive ${tag} is not completely published yet`);
  }
  return assets.map(asset => asset.browser_download_url);
}

function contentRangeStart(res) {
  const match = /^bytes (\d+)-\d+\/(\d+|\*)$/.exec(String(getHeader(res, 'content-range') || '').trim());
  return match ? { start: Number(match[1]), total: match[2] === '*' ? null : Number(match[2]) } : null;
}

// Worth retrying: a network error, a 5xx or a 429 (not a 403 or 404).
const isRetryableStatus = status => status >= 500 || status === 429;

// One continuous stream over all parts. The first request of a part (a
// network error, 5xx or 429 before the first byte) and a part interrupted
// while reading are retried with backoff (up to 3 times per part); an
// interrupted part resumes with a Range request. Anything else throws.
async function* streamParts(urls, fetch, { sleep = defaultSleep, log = () => {} } = {}) {
  const headers = { 'User-Agent': USER_AGENT };
  for (const url of urls) {
    let total = null;
    let offset = 0;
    let retries = 0;
    let failure = null;
    for (;;) {
      if (failure) {
        if (retries >= RESUME_DELAYS_MS.length) {
          throw failure;
        }
        log(offset === 0
          ? `archive part request failed (${failure.message}); retrying`
          : `archive part interrupted at byte ${offset} (${failure.message}); resuming`);
        await sleep(RESUME_DELAYS_MS[retries]);
        retries += 1;
        failure = null;
      }
      let res;
      try {
        // Nothing of this part was yielded yet at offset 0, so a plain
        // request is safe to repeat (the tar parser state carries over).
        res = await fetch(url, { headers: offset === 0 ? headers : { ...headers, Range: `bytes=${offset}-` } });
      } catch (error) {
        failure = error;
        continue;
      }
      if (offset === 0) {
        if (!isOk(res)) {
          failure = httpError(res, 'archive download');
          if (!isRetryableStatus(res.status)) {
            throw failure;
          }
          continue;
        }
        const length = Number(getHeader(res, 'content-length'));
        total = res.status === 200 && Number.isFinite(length) && length > 0 ? length : null;
      } else if (res.status === 206) {
        const range = contentRangeStart(res);
        if (!range || range.start !== offset) {
          throw new Error('resume not supported');
        }
        total = range.total;
      } else if (isOk(res)) {
        throw new Error('resume not supported');
      } else {
        failure = httpError(res, 'archive resume');
        continue;
      }
      try {
        for await (const chunk of res.body) {
          const buffer = toBuffer(chunk);
          offset += buffer.length;
          yield buffer;
        }
        if (total !== null && offset < total) {
          failure = new Error(`archive part ended after ${offset} of ${total} bytes`);
        }
      } catch (error) {
        // Every byte of the part arrived: a Range request could not be
        // satisfied (416), so the part counts as complete.
        failure = total !== null && offset >= total ? null : error;
      }
      if (!failure) {
        break;
      }
    }
  }
}

// Prefilter on the raw JSON text, e.g. /,(?:46|47)\.\d+,(?:9\.3|9\.4|9\.5)/
// for LSZE (same semantics as the prototype's /,4[67]\.\d+,9\.[345]/).
function quickFilter(box) {
  const intText = n => (n >= 0 ? `${n}` : `-${-n - 1}`);
  const tenthText = n => {
    const m = n >= 0 ? n : -n - 1;
    return `${n >= 0 ? '' : '-'}${Math.floor(m / 10)}\\.${m % 10}`;
  };
  const latInts = [];
  for (let n = Math.floor(box.minLat); n <= Math.floor(box.maxLat); n += 1) {
    latInts.push(intText(n));
  }
  const lonPrefixes = [];
  for (let n = Math.floor(box.minLon * 10); n <= Math.floor(box.maxLon * 10); n += 1) {
    lonPrefixes.push(tenthText(n));
  }
  return new RegExp(`,(?:${latInts.join('|')})\\.\\d+,(?:${lonPrefixes.join('|')})`);
}

// readsb trace_full JSON -> {address, registration?, aircraftType?, points}
// with the points inside the box and below maxAltBaroFt, or null.
function extractTrace(json, cfg) {
  if (!json || typeof json !== 'object') {
    return null;
  }
  const address = String(json.icao).toLowerCase();
  if (!ICAO_RE.test(address) || typeof json.timestamp !== 'number' || !Array.isArray(json.trace)) {
    return null;
  }
  const { box, maxAltBaroFt } = cfg.adsb;
  const points = [];
  for (const row of json.trace) {
    if (!Array.isArray(row)) {
      continue;
    }
    const [dt, lat, lon, rawAlt] = row;
    const alt = rawAlt === undefined ? null : rawAlt;
    if (typeof dt !== 'number' || typeof lat !== 'number' || typeof lon !== 'number') {
      continue;
    }
    if (lat < box.minLat || lat > box.maxLat || lon < box.minLon || lon > box.maxLon) {
      continue;
    }
    if (!(alt === 'ground' || alt === null || (typeof alt === 'number' && alt <= maxAltBaroFt))) {
      continue;
    }
    points.push({
      t: Math.round((json.timestamp + dt) * 10) / 10,
      lat,
      lon,
      alt,
      gs: typeof row[4] === 'number' ? row[4] : null,
      track: typeof row[5] === 'number' ? row[5] : null,
      geom: row.length > 10 && typeof row[10] === 'number' ? row[10] : null,
    });
  }
  if (points.length === 0) {
    return null;
  }
  const trace = { address, points };
  const registration = normalizeRegistration(json.r);
  if (registration) {
    trace.registration = registration;
  }
  if (typeof json.t === 'string' && json.t.trim() !== '') {
    trace.aircraftType = json.t.trim();
  }
  return trace;
}

function decompress(data) {
  if (data[0] === 0x1f && data[1] === 0x8b) {
    try {
      return zlib.gunzipSync(data);
    } catch (error) {
      return data;
    }
  }
  return data;
}

// A text matches when any of the filters matches it.
function anyFilter(filters) {
  return { test: text => filters.some(filter => filter.test(text)) };
}

// One pass over the archive for all configs: {aircraft: [Map(address ->
// trace) per cfg], scannedTraces}. A member is parsed once and kept for
// every cfg whose box it touches.
async function extractArchive(urls, cfgs, { fetch, sleep, log }) {
  const filters = cfgs.map(cfg => quickFilter(cfg.adsb.box));
  const filter = anyFilter(filters);
  const aircraft = cfgs.map(() => new Map());
  let scannedTraces = 0;
  let invalidMembers = 0;
  const wantEntry = ({ name }) => {
    if (!name.includes('trace_full')) {
      return false;
    }
    scannedTraces += 1;
    return name.includes('trace_full_');
  };
  const entries = parseTar(streamParts(urls, fetch, { sleep, log }), { wantEntry, maxEntryBytes: MAX_ENTRY_BYTES });
  for await (const entry of entries) {
    const data = decompress(entry.data);
    const text = data.toString('latin1');
    if (!filter.test(text)) {
      continue;
    }
    let json;
    try {
      json = JSON.parse(data.toString('utf8'));
    } catch (error) {
      invalidMembers += 1;
      continue;
    }
    cfgs.forEach((cfg, index) => {
      if (!filters[index].test(text)) {
        return;
      }
      const trace = extractTrace(json, cfg);
      if (trace) {
        aircraft[index].set(trace.address, trace);
      }
    });
  }
  if (invalidMembers > 0) {
    log(`skipped ${invalidMembers} archive members with invalid JSON`);
  }
  return { aircraft, scannedTraces };
}

const countBy = (list, key) => list.reduce((acc, item) => {
  acc[item[key]] = (acc[item[key]] || 0) + 1;
  return acc;
}, {});

function detectTarget({ date, key, cfg, aircraft, scannedTraces, log }) {
  const dayStartS = Date.parse(`${date}T00:00:00.000Z`) / 1000;
  const stats = {};
  const detections = [];
  for (const trace of aircraft.values()) {
    for (const det of detectAircraft(trace, cfg, { date, stats })) {
      if (det.time >= dayStartS) {
        detections.push(det);
      }
    }
  }
  log(`adsb ${date}${key === undefined ? '' : ` ${key}`}: scanned ${scannedTraces} traces, `
    + `${aircraft.size} aircraft near the field, `
    + `detections ${JSON.stringify(countBy(detections, 'kind'))}, not posted ${JSON.stringify(stats)}`);
  return {
    detections,
    coverage: {
      kind: 'utc_day',
      utcDay: date,
      complete: true,
      scannedTraces,
      aircraft: aircraft.size,
    },
  };
}

/**
 * ADS-B detections of local date `date` from the UTC-day-`date` archive
 * (D10) for several aerodromes from one download: `targets` is a list of
 * {key, cfg}, the result a Map key -> {detections, coverage}. Throws an
 * error with code NOT_PUBLISHED when the archive is not there yet; stream
 * errors are retried as a whole run (all or nothing).
 */
async function runAdsbTargets({ date, targets, fetch, token, log = () => {}, sleep = defaultSleep }) {
  if (!Array.isArray(targets) || targets.length === 0) {
    throw new Error('runAdsbTargets needs at least one target');
  }
  const urls = await listArchiveParts({ utcDay: date, fetch, token });
  log(`adsb ${date}: ${urls.length} archive parts`);
  const cfgs = targets.map(target => target.cfg);
  let extracted;
  for (let attempt = 1; !extracted; attempt += 1) {
    try {
      extracted = await extractArchive(urls, cfgs, { fetch, sleep, log });
    } catch (error) {
      log(`adsb ${date}: attempt ${attempt} failed: ${error.message}`);
      if (attempt >= RUN_ATTEMPTS) {
        throw error;
      }
      await sleep(RUN_RETRY_DELAY_MS);
    }
  }
  const results = new Map();
  targets.forEach(({ key }, index) => {
    results.set(key, detectTarget({
      date,
      key: targets.length > 1 ? key : undefined,
      cfg: cfgs[index],
      aircraft: extracted.aircraft[index],
      scannedTraces: extracted.scannedTraces,
      log,
    }));
  });
  return results;
}

// ADS-B detections of one aerodrome (see runAdsbTargets).
async function runAdsb({ date, cfg, fetch, token, log = () => {}, sleep = defaultSleep }) {
  const results = await runAdsbTargets({ date, targets: [{ key: 'only', cfg }], fetch, token, log, sleep });
  return results.get('only');
}

module.exports = {
  USER_AGENT,
  archiveTag,
  listArchiveParts,
  streamParts,
  quickFilter,
  extractTrace,
  anyFilter,
  extractArchive,
  runAdsb,
  runAdsbTargets,
};
