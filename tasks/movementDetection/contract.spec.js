/** @jest-environment node */
'use strict';

// Integration contract between the job (stream A) and the functions API
// (stream B), spec §11.3 step 1. Synthetic data only: the archive and the
// logbook below are built by the test helpers, nothing is real.

// The route module requires these from functions/node_modules. Virtual
// mocks keep the spec running where only the root packages are
// installed (the test:app CI job).
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }), { virtual: true });
jest.mock('firebase-functions/logger', () => ({ info: jest.fn(), error: jest.fn() }), {
  virtual: true,
});
// serviceTokenAuth falls back to fbAuth (admins), which loads firebase-admin/auth.
jest.mock('../../functions/api/fbAuth', () => ({ fbAdminAuth: jest.fn() }));

const { buildServerConfigFor } = require('../generateServerConfig');
const { main } = require('./run');
const { runAdsb } = require('./adsb');
const { ognToDetections } = require('./ogn');
const { buildPayload } = require('./payload');
const { detectAircraft } = require('./detect');
const T = require('./testing/traces');
const { lszeServerConfig } = require('./testing/lszeConfig');
const { buildArchive, archiveFetch } = require('./testing/archive');
const { response } = require('./testing/fakeFetch');
const { parseIngestRequest } = require('../../functions/movementDetections/ingest');
const { createFakeDb } = require('../../functions/movementDetections/testing/fakeDb');
const { projectConfig: functionsFixtureConfig } = require('../../functions/movementDetections/testing/fixtures');
const { INGEST_PATHS, registerMovementDetectionRoutes } = require('../../functions/api/movementDetections');
const { serviceTokenOrAdminAuth } = require('../../functions/api/serviceTokenAuth');
const { createMemoryDb } = require('../../functions/apiKeys/testing/memoryDb');

const ADSB_DATE = '2026-07-14';
const ADSB_NOW = Date.parse('2026-07-15T06:00:00.000Z'); // the 05:37 UTC run of the next morning
const OGN_NOW = Date.parse('2026-07-14T21:10:00.000Z'); // a run in the evening of the same day
const API_URL = 'https://europe-west1-lsze-test.cloudfunctions.net/api';
const TOKEN = 'synthetic-service-token-0123456789abcdef';

const at = hhmm => Date.parse(`${ADSB_DATE}T${hhmm}:00Z`) / 1000;

const device = overrides => ({
  address: 'DD0001',
  aircraft: 'ASK 21',
  aircraft_type: 1,
  device_type: 'F',
  identified: true,
  tracked: true,
  registration: 'HB-TST2',
  ...overrides,
});

const flight = overrides => ({
  device: 0,
  start_tsp: at('10:00'),
  start_q: 30,
  stop_tsp: at('10:30'),
  stop_q: 30,
  tow: null,
  towing: false,
  ...overrides,
});

// A towed glider, its tow plane, a powered aircraft with an ICAO address, an
// OGN-id device and an untracked device (dropped).
function logbook() {
  return {
    airfield: { code: 'LSZE' },
    date: ADSB_DATE,
    devices: [
      device(),
      device({ address: 'DD0002', aircraft: 'Robin DR 400', aircraft_type: 2, registration: 'HB-TST3' }),
      device({ address: '4B0003', device_type: 'I', aircraft: 'C172', aircraft_type: 2, registration: 'HB-TST4' }),
      device({ address: '0A0004', device_type: 'O', aircraft: '', aircraft_type: 4, registration: '' }),
      device({ address: 'DD0005', tracked: false }),
    ],
    flights: [
      flight({ device: 0, tow: 1, start_q: 12, stop_q: 12 }),
      flight({ device: 1, towing: true, start_q: 12, stop_tsp: at('10:12') }),
      flight({ device: 2, start_tsp: at('12:00'), stop_tsp: at('13:15'), stop_q: 29 }),
      flight({ device: 3, start_tsp: at('14:00'), start_code: 'LSZT', stop_tsp: at('14:40') }),
      flight({ device: 4 }),
    ],
  };
}

// Serves PUT requests of the job with the real route handlers of stream B
// (registered on a minimal app) behind the real service token check, with
// the hash of the synthetic token stored as the maintainer stores it.
function apiServer({ db, now }) {
  const routes = [];
  const app = {
    put: (paths, auth, handler) => routes.push({ method: 'PUT', paths, auth, handler }),
    post: (paths, ...handlers) => routes.push({ method: 'POST', paths, handlers }),
  };
  const adminAuth = () => {
    throw new Error('the job never calls an admin route');
  };
  const actionGate = () => {
    throw new Error('the job never calls an action route');
  };
  const tokenDb = createMemoryDb({
    serviceTokens: { movementDetection: { sha256: require('crypto').createHash('sha256').update(TOKEN).digest('hex') } },
  });
  const ingestAuth = serviceTokenOrAdminAuth('/serviceTokens/movementDetection', 'movement-detection', {
    db: () => tokenDb, adminAuth,
  });
  registerMovementDetectionRoutes(app, buildServerConfigFor('lsze', 'test'), {
    ingestAuth, adminAuth, actionGate, db: () => db, now: () => now,
  });

  const toRegExp = route => new RegExp(`^${route.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`);
  const requests = [];
  const handle = async (url, init) => {
    const { pathname } = new URL(url);
    let match = null;
    const route = routes.find(r => r.method === init.method && r.paths.some(p => {
      match = toRegExp(p).exec(pathname);
      return match !== null;
    }));
    if (!route) {
      return response(404, { json: { error: 'not_found' } });
    }
    const headers = {};
    Object.keys(init.headers || {}).forEach(key => {
      headers[key.toLowerCase()] = init.headers[key];
    });
    expect(headers['content-type']).toBe('application/json');
    const req = { params: { ...match.groups }, headers, body: JSON.parse(init.body) };
    requests.push(req);
    const reply = { status: 200, body: undefined, headers: {} };
    const res = {
      status(code) {
        reply.status = code;
        return res;
      },
      send(body) {
        reply.body = body;
        return res;
      },
      setHeader(name, value) {
        reply.headers[name] = value;
      },
    };
    let passed = false;
    await route.auth(req, res, () => {
      passed = true;
    });
    if (passed) {
      await route.handler(req, res);
    }
    return response(reply.status, { json: reply.body, headers: reply.headers });
  };
  return { handle, requests };
}

// The OGN logbook of ADSB_DATE has the flights above; other days are empty.
// fetch.ognDates lists the days fetched.
function jobFetch({ archive, api }) {
  const ognDates = [];
  const fetch = async (url, init = {}) => {
    if (url.startsWith(API_URL)) {
      return api.handle(url, init);
    }
    if (url.startsWith('https://flightbook.glidernet.org/')) {
      const date = url.slice('https://flightbook.glidernet.org/api/logbook/LSZE/'.length);
      ognDates.push(date);
      const book = date === ADSB_DATE ? logbook() : { airfield: { code: 'LSZE' }, date, devices: [], flights: [] };
      return response(200, { text: JSON.stringify(book) });
    }
    return archive(url, init);
  };
  fetch.ognDates = ognDates;
  return fetch;
}

const noSleep = async () => {};

describe('tasks', () => {
  describe('movementDetection/contract (job -> functions API)', () => {
    const serverConfig = buildServerConfigFor('lsze', 'test');

    // The fixtures model what movement detection reads; the generated
    // config also carries fields of other features (movement API, PPR, ...).
    const detectionView = config => ({
      project: config.project,
      env: config.env,
      firebaseProjectId: config.firebaseProjectId,
      reportApiEnabled: config.reportApiEnabled,
      memberManagement: config.memberManagement,
      movementDetectionEnabled: config.movementDetectionEnabled,
      aerodrome: { ICAO: config.aerodrome.ICAO, runways: config.aerodrome.runways },
      movementDetection: config.movementDetection,
    });

    it('the A and B fixtures match the real lsze test config', () => {
      expect(lszeServerConfig()).toEqual(detectionView(lszeServerConfig()));
      expect(functionsFixtureConfig()).toEqual(detectionView(functionsFixtureConfig()));
      expect(lszeServerConfig()).toEqual(detectionView(serverConfig));
      expect(functionsFixtureConfig()).toEqual(detectionView(serverConfig));
    });

    it('the job uploads to a registered ingest path', () => {
      const pathname = new URL(`${API_URL}/v1/movement-detections/${ADSB_DATE}/adsb`).pathname;
      const patterns = INGEST_PATHS.map(p => new RegExp(`^${p.replace(/:\w+/g, '[^/]+')}$`));
      expect(patterns.some(re => re.test(pathname))).toBe(true);
    });

    it('an ADS-B payload passes parseIngestRequest', async () => {
      const archive = buildArchive(ADSB_DATE);
      const result = await runAdsb({
        date: ADSB_DATE,
        cfg: serverConfig.movementDetection,
        fetch: archiveFetch(ADSB_DATE, { parts: archive.parts }),
        sleep: noSleep,
      });
      const payload = buildPayload({ icao: serverConfig.aerodrome.ICAO, date: ADSB_DATE, source: 'adsb', ...result });
      expect(payload.detections.length).toBeGreaterThan(0);
      const request = parseIngestRequest({ date: ADSB_DATE, source: 'adsb' }, payload, serverConfig, ADSB_NOW);
      expect(request.detections).toHaveLength(payload.detections.length);
      expect(request.detections.map(d => d.kind)).toEqual(payload.detections.map(d => d.kind));
    });

    it('a stuck negative baro altitude does not make the API reject the upload', () => {
      // faulty encoder: baro altitude stuck at -1000 ft, no geometric height
      const point = (t, north, east, alt) => ({ t: at('10:00') + t, ...T.toLatLon(T.REF, [north, east]), alt, gs: 90, track: 300, geom: null });
      const glitched = {
        address: '4b0001',
        registration: 'HBTST1',
        points: [
          point(0, 0, -6000, 3600),
          point(10, 0, -3000, 2400),
          point(20, 0, -200, -1000),
          point(30, 0, 200, -1000),
          point(40, 0, 3000, 2500),
          point(50, 0, 6000, 3600),
        ],
      };
      // a normal touch-and-go of another aircraft in the same upload
      const normal = { ...glitched, address: '4b0002', points: glitched.points.map(p => ({ ...p, alt: p.alt < 0 ? 1640 : p.alt })) };
      const stats = {};
      const detections = [glitched, normal].flatMap(a => detectAircraft(a, serverConfig.movementDetection, { date: ADSB_DATE, stats }));
      expect(stats.invalidAltitude).toBe(1);
      const payload = buildPayload({
        icao: serverConfig.aerodrome.ICAO,
        date: ADSB_DATE,
        source: 'adsb',
        coverage: { kind: 'utc_day', utcDay: ADSB_DATE, complete: true, scannedTraces: 2, aircraft: 2 },
        detections,
      });
      const request = parseIngestRequest({ date: ADSB_DATE, source: 'adsb' }, payload, serverConfig, ADSB_NOW);
      expect(request.detections.map(d => [d.kind, d.address, d.minAglFt])).toEqual([['touch_and_go', '4b0002', 20]]);
    });

    it('an OGN payload passes parseIngestRequest', () => {
      const result = ognToDetections(logbook(), { date: ADSB_DATE, cfg: serverConfig.movementDetection, now: OGN_NOW });
      const payload = buildPayload({ icao: serverConfig.aerodrome.ICAO, date: ADSB_DATE, source: 'ogn', ...result });
      expect(payload.detections.map(d => [d.kind, d.addressType])).toEqual([
        ['takeoff', 'flarm'],
        ['takeoff', 'flarm'],
        ['landing', 'flarm'],
        ['landing', 'flarm'],
        ['takeoff', 'icao'],
        ['landing', 'icao'],
        ['landing', 'ogn'],
      ]);
      const request = parseIngestRequest({ date: ADSB_DATE, source: 'ogn' }, payload, serverConfig, OGN_NOW + 5000);
      expect(request.detections).toHaveLength(payload.detections.length);
      expect(request.coverage).toEqual({ flights: 5, devicesDropped: 1 });
    });

    it('run.js uploads an ADS-B day through the real route and ingest', async () => {
      const db = createFakeDb();
      const api = apiServer({ db, now: ADSB_NOW });
      const archive = buildArchive(ADSB_DATE);
      const lines = [];
      const code = await main(
        ['--project', 'lsze', '--env', 'test', '--source', 'adsb', '--expect-firebase-project', 'lsze-test'],
        {
          fetch: jobFetch({ archive: archiveFetch(ADSB_DATE, { parts: archive.parts }), api }),
          now: () => ADSB_NOW,
          log: line => lines.push(line),
          sleep: noSleep,
          env: { MOVEMENT_DETECTION_TOKEN: TOKEN },
        },
      );
      expect(lines.join('\n')).toMatch(/uploaded: stored=2 carried=0 superseded=0 removed=0/);
      expect(code).toBe(0);
      expect(api.requests).toHaveLength(1);
      expect(api.requests[0].params).toEqual({ date: ADSB_DATE, source: 'adsb' });

      const day = (await db.ref(`/movementDetections/days/${ADSB_DATE}`).once('value')).val();
      expect(Object.values(day.detections).map(d => [d.source, d.kind, d.address])).toEqual(expect.arrayContaining([
        ['adsb', 'takeoff', '4b0001'],
        ['adsb', 'landing', '4b0002'],
      ]));
      expect(day.sources.adsb).toMatchObject({
        ingestedBy: { job: 'movement-detection' },
        count: 2,
        coverage: { complete: true, scannedTraces: 4, aircraft: 2, startAt: '2026-07-14T00:00:00.000Z' },
      });
      expect(day.match.summary).toMatchObject({ detected: 2, missing: 2 });
    });

    // One OGN run of run.js at `now` (without --date: yesterday and today).
    const runOgn = async (db, now) => {
      const fetch = jobFetch({ archive: () => response(404, { text: '' }), api: apiServer({ db, now: now + 5000 }) });
      const lines = [];
      const code = await main(
        ['--project', 'lsze', '--env', 'test', '--source', 'ogn', '--expect-firebase-project', 'lsze-test'],
        { fetch, now: () => now, log: line => lines.push(line), sleep: noSleep, env: { MOVEMENT_DETECTION_TOKEN: TOKEN } },
      );
      return { code, log: lines.join('\n'), ognDates: fetch.ognDates };
    };

    it('run.js uploads the OGN days through the real route and ingest', async () => {
      const db = createFakeDb();
      const run = await runOgn(db, OGN_NOW);
      expect(run.ognDates).toEqual(['2026-07-13', ADSB_DATE]);
      expect(run.log).toMatch(/uploaded: stored=7 carried=0 superseded=0 removed=0/);
      expect(run.code).toBe(0);

      const root = (await db.ref('/movementDetections').once('value')).val();
      const day = root.days[ADSB_DATE];
      expect(Object.keys(day.detections)).toHaveLength(7);
      expect(day.sources.ogn).toMatchObject({ count: 7, coverage: { flights: 5, devicesDropped: 1 } });
      expect(root.ognDays).toEqual({ '2026-07-13': true, [ADSB_DATE]: true });
      const rows = Object.values(day.match.rows);
      expect(rows.filter(r => r.notExpectedReason === 'aerotowed')).toHaveLength(2);
      expect(rows.filter(r => r.towPlane === true)).toHaveLength(1);
    });

    // The schedule relies on this: a run that starts late fetches the day
    // again with only its last 24 h, and the API keeps the detections that
    // earlier fetches found before that window.
    it('keeps what an earlier OGN fetch found outside the window of a later one', async () => {
      const db = createFakeDb();
      await runOgn(db, OGN_NOW);
      const nextAfternoon = Date.parse('2026-07-15T16:00:00.000Z');
      const later = await runOgn(db, nextAfternoon);
      expect(later.code).toBe(0);
      expect(later.ognDates).toEqual([ADSB_DATE, '2026-07-15']);
      expect(later.log).toMatch(/uploaded: stored=0 carried=0 superseded=0 removed=0/);

      const day = (await db.ref(`/movementDetections/days/${ADSB_DATE}`).once('value')).val();
      expect(Object.keys(day.detections)).toHaveLength(7);
      expect(day.sources.ogn.coverage).toMatchObject({
        startAt: '2026-07-13T22:00:00.000Z',
        endAt: '2026-07-14T21:59:59.999Z',
      });
    });
  });
});
