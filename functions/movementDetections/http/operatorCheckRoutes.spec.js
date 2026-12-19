/** @jest-environment node */
'use strict';

jest.mock('firebase-functions/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const http = require('node:http');
const express = require('express');
const logger = require('firebase-functions/logger');
const { getAuth } = require('firebase-admin/auth');
const { getDatabase } = require('firebase-admin/database');
const { registerOperatorCheckRoutes, PATHS } = require('./operatorCheckRoutes');
const { listen } = require('../../api/http/testing/listen');
const { createFakeDb } = require('../testing/fakeDb');
const { projectConfig } = require('../testing/fixtures');

// Synthetic data only.
const DATE = '2026-07-14';
const EMPTY_DATE = '2026-07-13';
const DAY = `/movementDetections/days/${DATE}`;
const MISSING_ID = 'adsb_icao_4b0001_T_29733840';
const SUPERSEDED_ID = 'adsb_icao_4b0005_L_29733960';
const TOW_IDS = ['ogn_flarm_dd2001_G_29733670', 'ogn_flarm_dd2001_G_29733672'];
const ROW_ID = `d_${MISSING_ID}`;
const BY = { uid: 'admin-uid', email: 'admin@example.ch' };

// Tokens are "token-<uid>"; Firebase rejects everything else.
const TOKEN_CLAIMS = {
  'admin-uid': { email: 'admin@example.ch', email_verified: true },
  // The static admin login of a project with shared access: no address
  admin: {},
  'noflag-uid': { email: 'noflag@example.ch', email_verified: true },
  'stale-uid': { email: 'stale@example.ch', email_verified: true },
  'uiadmin-uid': { email: 'uiadmin@example.ch', email_verified: true },
  'pilot-uid': { email: 'pilot@example.ch', email_verified: true },
  'reader-uid': { email: 'reader@example.ch', email_verified: true },
  guest: {},
  kiosk: {},
};
const authClient = {
  verifyIdToken: jest.fn(async token => {
    if (!token.startsWith('token-')) {
      throw Object.assign(new Error('Decoding Firebase ID token failed.'), { code: 'auth/argument-error' });
    }
    const uid = token.slice('token-'.length);
    return { uid, ...(TOKEN_CLAIMS[uid] || {}) };
  }),
};

// An access token of the central login: a JWT of its issuer (only its shape
// matters) and an API key of the customer API.
function loginShapedToken() {
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  return [
    part({ alg: 'RS256', typ: 'at+jwt', kid: 'k1' }),
    part({ iss: 'https://login.example.com', sub: 'acc-1', aud: 'flightbox-test', email: 'admin@example.ch' }),
    'c2lnbmF0dXJl',
  ].join('.');
}
const API_KEY = 'fbk_live_0123456789abcdefghijklmnopqrstuv';

const SUMMARY = {
  detected: 7, matched: 0, missing: 6, notExpected: 0, notDetected: 0, superseded: 1,
  open: 2, inClarification: 0, done: 0, coverage: { recorded: 1, withDetection: 1 },
};
const PREFILL = {
  movementType: 'departure', date: DATE, time: '10:04', immatriculation: 'HBXYZ', aircraftType: 'C172',
  runway: '30', departureRoute: 'W',
};
const TOW_REF = {
  type: 'arrival', key: '-Ntow1', dateTime: '2026-07-14T09:20:00.000Z', localTime: '11:20',
  immatriculation: 'HB-TOW1', landingCount: 1,
};
const MISSING_ROW = {
  kind: 'missing', status: 'open', sortTime: '2026-07-14T08:04:00.000Z', localTime: '10:04',
  detectionKind: 'takeoff', registration: 'HBXYZ', aircraftType: 'C172', runway: '30', sector: 'W',
  sources: { adsb: true }, detectionIds: { [MISSING_ID]: true }, prefill: PREFILL,
};
const SUPERSEDED_REVIEW = {
  status: 'in_clarification', note: 'Rueckfrage', updatedAt: 2000, updatedBy: BY,
};
const SUPERSEDED_ROW = {
  kind: 'superseded', status: 'none', sortTime: '2026-07-14T10:06:00.000Z', localTime: '12:06',
  detectionKind: 'landing', registration: 'HBTST5', sources: { adsb: true }, detectionIds: { [SUPERSEDED_ID]: true },
  review: SUPERSEDED_REVIEW,
};
const TOW_ROW = {
  kind: 'count_differs', status: 'open', sortTime: '2026-07-14T09:10:00.000Z', localTime: '11:10',
  detectionKind: 'mixed', registration: 'HBTOW1', sources: { ogn: true },
  detectionIds: { [TOW_IDS[0]]: true, [TOW_IDS[1]]: true }, counts: { recordedLandings: 1, detectedLandings: 4 },
  towPlane: true, movements: { 'arrivals_-Ntow1': TOW_REF },
  prefill: {
    movementType: 'arrival', date: DATE, time: '11:16', immatriculation: 'HBTOW1', runway: '30',
    arrivalRoute: 'circuits', location: 'LSZE', flightType: 'aerotow', landingCount: 4,
  },
};
const COVERAGE = { startAt: '2026-07-13T22:00:00.000Z', endAt: '2026-07-14T21:59:59.999Z' };

const PERSON = {
  phone: '+41790000000', memberNr: '4711', remarks: 'Pilot notes', createdBy: 'pilot-uid',
};

// What the database holds; `extra` adds or replaces top-level nodes.
function stored(extra = {}) {
  return {
    admins: { 'admin-uid': true, admin: true, 'noflag-uid': true, 'stale-uid': false },
    logins: {
      'admin-uid': { admin: true, movementDetectionVisible: true },
      admin: { admin: true, movementDetectionVisible: true },
      'noflag-uid': { admin: true },
      'stale-uid': { admin: true, movementDetectionVisible: true },
      // The admin flag of the UI only, not in /admins
      'uiadmin-uid': { admin: true, movementDetectionVisible: true },
      'pilot-uid': { movementDetectionVisible: true },
      'reader-uid': { movementDetectionVisible: true },
      guest: { movementDetectionVisible: true },
      kiosk: { movementDetectionVisible: true },
    },
    settings: { readAccess: { 'reader@example%2Ech': true } },
    movementDetections: {
      recomputeSeq: 5,
      aircraftAddresses: { icao_4b0001: { registration: 'HBXYZ', at: 1 } },
      days: {
        [DATE]: {
          sources: {
            adsb: {
              ingestedAt: 1, ingestedBy: { job: 'movement-detection' }, schemaVersion: 1, count: 47,
              coverage: { ...COVERAGE, complete: true, scannedTraces: 61234, aircraft: 9 },
            },
            ogn: { ingestedAt: 2, ingestedBy: { uid: 'admin-uid' }, count: 4, coverage: { ...COVERAGE, flights: 4, devicesDropped: 1 } },
          },
          detections: {
            [MISSING_ID]: { source: 'adsb', kind: 'takeoff', registration: 'HBXYZ', review: { status: 'open' } },
          },
          match: {
            seq: 5,
            computedAt: 1784000000000,
            summary: SUMMARY,
            rows: {
              [ROW_ID]: MISSING_ROW,
              [`s_${SUPERSEDED_ID}`]: {
                ...SUPERSEDED_ROW,
                review: { ...SUPERSEDED_REVIEW, history: { '2000_0': { action: 'contact', at: 2000, by: BY } } },
              },
              t_HBTOW1: TOW_ROW,
            },
            groups: { [MISSING_ID]: { detectionIds: { [MISSING_ID]: true }, kind: 'takeoff', time: '2026-07-14T08:04:00.000Z' } },
            movements: { 'arrivals_-Ntow1': { ...TOW_REF, state: 'matched', rowId: 't_HBTOW1' } },
          },
        },
      },
    },
    departures: {
      '-Nd1': { dateTime: '2026-07-01T08:00:00.000Z', immatriculation: 'HBXYZ', firstname: 'Erika', lastname: 'Muster', email: 'erika@example.ch', ...PERSON },
      '-Nd2': { dateTime: '2026-07-05T08:00:00.000Z', immatriculation: 'HBXYZ', firstname: 'Max', lastname: 'Beispiel', ...PERSON },
      '-Nd3': { dateTime: '2026-07-06T08:00:00.000Z', immatriculation: 'HBABC', firstname: 'Otto', lastname: 'Fremd', email: 'other-pilot@example.ch', ...PERSON },
      // A candidate of the day
      '-Nc1': {
        dateTime: '2026-07-14T09:30:00.000Z', immatriculation: 'HBTST2', runway: '30', departureRoute: 'W',
        firstname: 'Cora', lastname: 'Kandidat', email: 'cora@example.ch', ...PERSON,
      },
    },
    arrivals: {
      '-Na1': { dateTime: '2026-07-10T08:00:00.000Z', immatriculation: 'HBXYZ', firstname: 'Erika', lastname: 'Muster', email: 'ERIKA@example.ch', ...PERSON },
      '-Na2': { dateTime: '2026-07-08T08:00:00.000Z', immatriculation: 'HBXYZ', firstname: 'Hans', lastname: 'Test', email: 'hans@example.ch', ...PERSON },
      '-Na3': { dateTime: '2026-07-02T08:00:00.000Z', immatriculation: 'HBXYZ', firstname: 'Lea', lastname: 'Probe', email: 'lea@example.ch', ...PERSON },
      '-Nc2': {
        dateTime: '2026-07-14T08:00:00.000Z', immatriculation: 'HBTST1', arrivalRoute: 'circuits', landingCount: 3,
        firstname: 'Cora', lastname: 'Kandidat', email: 'cora@example.ch', ...PERSON,
      },
      '-Nc3': { dateTime: '2026-07-14T10:00:00.000Z', anonymized: true },
      // Just outside the day
      '-Nc4': { dateTime: '2026-07-14T22:00:00.000Z', immatriculation: 'HBTST1', firstname: 'Cora', ...PERSON },
    },
    ...extra,
  };
}

const EXPECTED_DAY = {
  sources: { adsb: { count: 47, coverage: COVERAGE }, ogn: { count: 4, coverage: COVERAGE } },
  match: {
    summary: SUMMARY,
    rows: { [ROW_ID]: MISSING_ROW, [`s_${SUPERSEDED_ID}`]: SUPERSEDED_ROW, t_HBTOW1: TOW_ROW },
  },
};
const EXPECTED_HINTS = [
  { firstname: 'Erika', lastname: 'Muster', email: 'ERIKA@example.ch', lastDate: '2026-07-10' },
  { firstname: 'Hans', lastname: 'Test', email: 'hans@example.ch', lastDate: '2026-07-08' },
  { firstname: 'Max', lastname: 'Beispiel', lastDate: '2026-07-05' },
];
const EXPECTED_CANDIDATES = [
  { type: 'arrival', key: '-Nc2', time: '10:00', immatriculation: 'HBTST1', route: 'circuits', landingCount: 3 },
  { type: 'departure', key: '-Nc1', time: '11:30', immatriculation: 'HBTST2', runway: '30', route: 'W' },
];

// The five routes, as (name in the refusal log, path, what the admin gets).
const ROUTES = [
  ['day', `/app/movement-detections/days/${DATE}`],
  ['version', `/app/movement-detections/days/${DATE}/version`],
  ['row', `/app/movement-detections/days/${DATE}/rows/${ROW_ID}`],
  ['pilot-hints', '/app/movement-detections/pilot-hints?registration=HB-XYZ'],
  ['link-candidates', `/app/movement-detections/days/${DATE}/link-candidates`],
];
const BOTH_FORMS = ROUTES.flatMap(([name, path]) => [[name, path], [name, `/api${path}`]]);

const ENVELOPE = (code, message, details) => ({ error: details ? { code, message, details } : { code, message } });
const DENIED = reason => ENVELOPE('permission-denied', 'Not available', { reason });
const ADMINS_ONLY = ENVELOPE('permission-denied', 'Admins only', { reason: 'admin-required' });
const NOT_FOUND = ENVELOPE('not-found', 'Not found', { reason: 'not-found' });
const INVALID = (...validationErrors) => ENVELOPE('invalid-argument', 'Validation failed', {
  reason: 'validation-failed', validationErrors,
});
const INTERNAL = ENVELOPE('internal', 'Internal error');

// Every path the movement data lives under: never read for a refused caller.
const isDataPath = path => /^\/(movementDetections|departures|arrivals)(\/|$)/.test(path);

describe('functions', () => {
  describe('movementDetections/http/operatorCheckRoutes', () => {
    let db;
    let server;

    // A fresh app per test: the stores are built on the first request from
    // the database of that test.
    async function start({ config = projectConfig(), data = stored(), deps = {} } = {}) {
      db = createFakeDb(data);
      const app = express();
      registerOperatorCheckRoutes(app, config, { auth: () => authClient, db: () => db, ...deps });
      server = await listen(app);
    }

    beforeEach(() => {
      jest.clearAllMocks();
    });

    afterEach(async () => {
      if (server) {
        await server.close();
        server = null;
      }
    });

    const get = async (path, { uid = 'admin-uid', authorization, headers = {} } = {}) => {
      const auth = authorization !== undefined ? authorization : (uid ? `Bearer token-${uid}` : undefined);
      const response = await server.request(path, { headers: { ...(auth ? { Authorization: auth } : {}), ...headers } });
      const text = await response.text();
      let body;
      try {
        body = JSON.parse(text);
      } catch (e) {
        body = text;
      }
      return { status: response.status, headers: response.headers, body, text };
    };
    // A request whose path goes out exactly as written: a URL string would
    // be resolved first, by node:http as by fetch.
    const rawGet = (path, { uid = 'admin-uid' } = {}) => new Promise((resolve, reject) => {
      const { hostname, port } = new URL(server.baseUrl);
      const request = http.get({ hostname, port, path, headers: { Authorization: `Bearer token-${uid}` } },
        response => {
          let text = '';
          response.setEncoding('utf8');
          response.on('data', chunk => { text += chunk; });
          response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text }));
        });
      request.on('error', reject);
    });
    const reads = () => db.log.reads;
    const queries = () => db.log.queries;

    it('exports the paths of both forms', () => {
      expect(PATHS).toEqual({
        day: ['/app/movement-detections/days/:date', '/api/app/movement-detections/days/:date'],
        version: ['/app/movement-detections/days/:date/version', '/api/app/movement-detections/days/:date/version'],
        row: ['/app/movement-detections/days/:date/rows/:rowId', '/api/app/movement-detections/days/:date/rows/:rowId'],
        candidates: ['/app/movement-detections/days/:date/link-candidates',
          '/api/app/movement-detections/days/:date/link-candidates'],
        hints: ['/app/movement-detections/pilot-hints', '/api/app/movement-detections/pilot-hints'],
      });
      expect(Object.isFrozen(PATHS)).toBe(true);
    });

    it('registers GET routes only and touches no database at registration', () => {
      const dbGetter = jest.fn();
      const app = express();
      registerOperatorCheckRoutes(app, projectConfig(), { auth: () => authClient, db: dbGetter });
      const layers = app.router.stack.filter(layer => layer.route);
      expect(layers).toHaveLength(5);
      layers.forEach(layer => expect(Object.keys(layer.route.methods)).toEqual(['get']));
      expect(dbGetter).not.toHaveBeenCalled();
      expect(getDatabase).not.toHaveBeenCalled();
    });

    it('uses the Admin SDK by default', async () => {
      db = createFakeDb(stored());
      getDatabase.mockReturnValue(db);
      getAuth.mockReturnValue(authClient);
      const app = express();
      registerOperatorCheckRoutes(app, projectConfig());
      server = await listen(app);
      const { status, body } = await get(`/api/app/movement-detections/days/${DATE}/version`);
      expect(status).toBe(200);
      expect(body).toEqual({ date: DATE, version: 5 });
    });

    describe.each(BOTH_FORMS)('the gate of %s at %s', (name, path) => {
      beforeEach(() => start());

      it('serves an admin with the flag, not cached', async () => {
        const response = await get(path);
        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(response.headers.get('content-type')).toMatch(/^application\/json/);
        // A Firebase ID token, checked for revocation (appAuth)
        expect(authClient.verifyIdToken).toHaveBeenCalledWith('token-admin-uid', true);
      });

      it('never logs a token or an e-mail address', async () => {
        await get(path);
        await get(path, { uid: 'noflag-uid' });
        await get(path, { uid: 'pilot-uid' });
        await get(path, { uid: 'guest' });
        await get(path, { uid: null, authorization: 'Bearer secret-token-value' });
        await get(path, { uid: null, authorization: `Bearer ${loginShapedToken()}` });
        const logged = JSON.stringify([logger.info.mock.calls, logger.warn.mock.calls, logger.error.mock.calls]);
        ['token-', 'secret-token-value', loginShapedToken().split('.')[1], 'Bearer', '@example'].forEach(value => {
          expect(logged).not.toContain(value);
        });
      });

      it('serves the static admin login without e-mail', async () => {
        expect((await get(path, { uid: 'admin' })).status).toBe(200);
      });

      it('refuses an admin without the flag after reading only its admin entry and flag', async () => {
        const response = await get(path, { uid: 'noflag-uid' });
        expect(response.status).toBe(403);
        expect(response.body).toEqual(DENIED('movement-detection-not-visible'));
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(reads()).toEqual(['/admins/noflag-uid', '/logins/noflag-uid/movementDetectionVisible']);
        expect(queries()).toEqual([]);
        expect(logger.info).toHaveBeenCalledWith('Operator check refused', {
          requestId: expect.any(String), uid: 'noflag-uid', route: name, reason: 'movement-detection-not-visible',
        });
      });

      it.each([
        ['a stale admin (false in /admins) with the flag', 'stale-uid'],
        ['an admin of the UI flag only', 'uiadmin-uid'],
        ['a pilot with the flag', 'pilot-uid'],
        ['a login with read access', 'reader-uid'],
        ['the guest session', 'guest'],
        ['the kiosk session', 'kiosk'],
      ])('refuses %s as admin-required after reading only its admin entry', async (label, uid) => {
        const response = await get(path, { uid });
        expect(response.status).toBe(403);
        expect(response.body).toEqual(ADMINS_ONLY);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(reads()).toEqual([`/admins/${uid}`]);
        expect(queries()).toEqual([]);
      });

      it.each([
        ['an access token of the central login', `Bearer ${loginShapedToken()}`],
        ['an API key', `Bearer ${API_KEY}`],
        ['an unknown token', 'Bearer not-a-token'],
        ['no token', ''],
        ['a Basic header', `Basic ${Buffer.from('admin:12345').toString('base64')}`],
      ])('answers 401 to %s and reads nothing', async (label, authorization) => {
        const response = await get(path, { uid: null, authorization });
        expect(response.status).toBe(401);
        expect(response.body.error.code).toBe('unauthenticated');
        expect(response.headers.get('www-authenticate')).toBe('Bearer');
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(reads()).toEqual([]);
        expect(queries()).toEqual([]);
      });
    });

    describe.each(ROUTES)('%s: shared sessions listed in /admins', (name, path) => {
      beforeEach(() => start({
        data: stored({ admins: { 'admin-uid': true, guest: true, kiosk: true } }),
      }));

      it.each([['guest'], ['kiosk']])('refuses %s as shared-session without reading its flag', async uid => {
        const response = await get(path, { uid });
        expect(response.status).toBe(403);
        expect(response.body).toEqual(DENIED('shared-session'));
        expect(reads()).toEqual([`/admins/${uid}`]);
        expect(queries()).toEqual([]);
        expect(logger.info).toHaveBeenCalledWith('Operator check refused', {
          requestId: expect.any(String), uid, route: name, reason: 'shared-session',
        });
      });
    });

    describe.each(ROUTES)('%s: detection enabled without its configuration', (name, path) => {
      beforeEach(() => start({ config: projectConfig({ movementDetection: undefined }) }));

      it('answers 404 to an admin with the flag, after authentication', async () => {
        const response = await get(path);
        expect(response.status).toBe(404);
        expect(response.body).toEqual(NOT_FOUND);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(reads().filter(isDataPath)).toEqual([]);
        expect(queries()).toEqual([]);
        expect(logger.info).toHaveBeenCalledWith('Operator check refused', {
          requestId: expect.any(String), uid: 'admin-uid', route: name, reason: 'not-found',
        });
      });

      it('still answers 401 and 403 first', async () => {
        expect((await get(path, { uid: null })).status).toBe(401);
        expect((await get(path, { uid: 'pilot-uid' })).body).toEqual(ADMINS_ONLY);
      });
    });

    describe('GET .../days/:date', () => {
      beforeEach(() => start());

      it('answers the whitelisted day with its version, reading match and sources only', async () => {
        const { status, body, text } = await get(`/api/app/movement-detections/days/${DATE}`);
        expect(status).toBe(200);
        expect(body).toEqual({ date: DATE, version: 5, day: EXPECTED_DAY });
        expect(reads()).toEqual([
          '/admins/admin-uid', '/logins/admin-uid/movementDetectionVisible', `${DAY}/match`, `${DAY}/sources`,
        ]);
        expect(queries()).toEqual([]);
        ['detections', 'groups', 'computedAt', 'ingestedBy', 'ingestedAt', 'schemaVersion', 'history',
          'scannedTraces', 'complete', '"state"', 'seq', 'recomputeSeq', 'aircraftAddresses'].forEach(word => {
          expect(text).not.toContain(word);
        });
      });

      it('answers day null and version null for a day without data', async () => {
        const { status, body } = await get(`/app/movement-detections/days/${EMPTY_DATE}`);
        expect(status).toBe(200);
        expect(body).toEqual({ date: EMPTY_DATE, version: null, day: null });
      });

      it('logs ids and counts only', async () => {
        await get(`/app/movement-detections/days/${DATE}`);
        expect(logger.info).toHaveBeenCalledWith('Movement detection day served', {
          requestId: expect.any(String), uid: 'admin-uid', date: DATE, version: 5, rows: 3,
        });
        const logged = JSON.stringify(logger.info.mock.calls);
        ['admin@example.ch', 'HBXYZ', 'HBTOW1', 'Rueckfrage'].forEach(value => expect(logged).not.toContain(value));
      });

      it('compresses the day for a caller that accepts gzip', async () => {
        const response = await get(`/app/movement-detections/days/${DATE}`, { headers: { 'Accept-Encoding': 'gzip' } });
        expect(response.status).toBe(200);
        expect(response.headers.get('content-encoding')).toBe('gzip');
        expect(response.body).toEqual({ date: DATE, version: 5, day: EXPECTED_DAY });
      });
    });

    describe('GET .../days/:date/version', () => {
      beforeEach(() => start());

      it('answers the stored sequence, reading nothing else, and logs nothing', async () => {
        const { status, body } = await get(`/app/movement-detections/days/${DATE}/version`);
        expect(status).toBe(200);
        expect(body).toEqual({ date: DATE, version: 5 });
        expect(reads()).toEqual(['/admins/admin-uid', '/logins/admin-uid/movementDetectionVisible', `${DAY}/match/seq`]);
        expect(logger.info).not.toHaveBeenCalled();
      });

      it('answers version null for a day without a match', async () => {
        expect((await get(`/app/movement-detections/days/${EMPTY_DATE}/version`)).body)
          .toEqual({ date: EMPTY_DATE, version: null });
      });

      it('follows a new recompute', async () => {
        await get(`/app/movement-detections/days/${DATE}/version`);
        await db.ref(`${DAY}/match/seq`).set(6);
        expect((await get(`/app/movement-detections/days/${DATE}/version`)).body).toEqual({ date: DATE, version: 6 });
        expect((await get(`/app/movement-detections/days/${DATE}`)).body.version).toBe(6);
      });
    });

    describe('GET .../days/:date/rows/:rowId', () => {
      beforeEach(() => start());

      it('answers the detection ids and the prefill of the row only, reading only the row', async () => {
        const { status, body, headers } = await get(`/app/movement-detections/days/${DATE}/rows/${ROW_ID}`);
        expect(status).toBe(200);
        expect(headers.get('cache-control')).toBe('no-store');
        expect(body).toEqual({ row: { detectionIds: { [MISSING_ID]: true }, prefill: PREFILL } });
        expect(reads()).toEqual([
          '/admins/admin-uid', '/logins/admin-uid/movementDetectionVisible', `${DAY}/match/rows/${ROW_ID}`,
        ]);
        expect(logger.info).toHaveBeenCalledWith('Movement detection row served', {
          requestId: expect.any(String), uid: 'admin-uid', date: DATE, rowKind: 'd',
        });
      });

      // Row ids carry a registration (tow rows) or an aircraft address
      // (detection rows), so only their kind is logged.
      it('logs the kind of the row, never its id', async () => {
        await get(`/app/movement-detections/days/${DATE}/rows/t_HBTOW1`);
        await get(`/app/movement-detections/days/${DATE}/rows/${ROW_ID}`);
        expect(logger.info).toHaveBeenCalledWith('Movement detection row served', {
          requestId: expect.any(String), uid: 'admin-uid', date: DATE, rowKind: 't',
        });
        const logged = JSON.stringify(logger.info.mock.calls);
        ['HBTOW1', MISSING_ID].forEach(value => expect(logged).not.toContain(value));
      });

      it('logs the kind of a row id without a kind prefix as other', async () => {
        await db.ref(`${DAY}/match/rows/HBXYZ`).set(MISSING_ROW);
        await get(`/app/movement-detections/days/${DATE}/rows/HBXYZ`);
        expect(logger.info).toHaveBeenCalledWith('Movement detection row served', {
          requestId: expect.any(String), uid: 'admin-uid', date: DATE, rowKind: 'other',
        });
        expect(JSON.stringify(logger.info.mock.calls)).not.toContain('HBXYZ');
      });

      it('answers a row without prefill with its detection ids', async () => {
        const { body } = await get(`/app/movement-detections/days/${DATE}/rows/s_${SUPERSEDED_ID}`);
        expect(body).toEqual({ row: { detectionIds: { [SUPERSEDED_ID]: true } } });
      });

      it('answers 404 for an unknown row and logs it as a refusal', async () => {
        const response = await get(`/app/movement-detections/days/${DATE}/rows/x_missing`);
        expect(response.status).toBe(404);
        expect(response.body).toEqual(NOT_FOUND);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(reads()).toEqual([
          '/admins/admin-uid', '/logins/admin-uid/movementDetectionVisible', `${DAY}/match/rows/x_missing`,
        ]);
        expect(logger.info).toHaveBeenCalledWith('Operator check refused', {
          requestId: expect.any(String), uid: 'admin-uid', route: 'row', reason: 'not-found',
        });
        expect(logger.info).not.toHaveBeenCalledWith('Movement detection row served', expect.anything());
      });

      it('answers 404 for a row of a day without data', async () => {
        const response = await get(`/app/movement-detections/days/${EMPTY_DATE}/rows/${ROW_ID}`);
        expect(response.status).toBe(404);
        expect(response.body).toEqual(NOT_FOUND);
      });
    });

    describe('GET .../pilot-hints', () => {
      beforeEach(() => start());

      it('answers at most three persons of the newest movements of the registration, nothing else', async () => {
        const { status, body, text } = await get('/api/app/movement-detections/pilot-hints?registration=HB-XYZ');
        expect(status).toBe(200);
        expect(body).toEqual({ hints: EXPECTED_HINTS });
        expect(queries()).toEqual([
          { path: '/departures', orderBy: 'immatriculation', equalTo: 'HBXYZ', limitToLast: 10 },
          { path: '/arrivals', orderBy: 'immatriculation', equalTo: 'HBXYZ', limitToLast: 10 },
        ]);
        expect(reads()).toEqual(['/admins/admin-uid', '/logins/admin-uid/movementDetectionVisible']);
        ['phone', '+41', '4711', 'Pilot notes', 'pilot-uid', 'other-pilot@example.ch', 'Otto', 'lea@example.ch',
          'Lea', 'cora@example.ch'].forEach(value => expect(text).not.toContain(value));
      });

      it('answers an empty list for an unknown registration', async () => {
        expect((await get('/app/movement-detections/pilot-hints?registration=hbnone')).body).toEqual({ hints: [] });
      });

      it('logs the count only, never names, e-mail or the registration', async () => {
        await get('/app/movement-detections/pilot-hints?registration=HB-XYZ');
        expect(logger.info).toHaveBeenCalledWith('Pilot hints served', {
          requestId: expect.any(String), uid: 'admin-uid', count: 3,
        });
        const logged = JSON.stringify(logger.info.mock.calls);
        ['HBXYZ', 'HB-XYZ', 'Erika', 'Muster', 'ERIKA@example.ch', 'hans@example.ch', 'admin@example.ch']
          .forEach(value => expect(logged).not.toContain(value));
      });
    });

    describe('GET .../days/:date/link-candidates', () => {
      beforeEach(() => start());

      it('answers the movements of the Zurich day, projected, nothing personal', async () => {
        const { status, body, text } = await get(`/app/movement-detections/days/${DATE}/link-candidates`);
        expect(status).toBe(200);
        expect(body).toEqual({ date: DATE, candidates: EXPECTED_CANDIDATES });
        expect(queries()).toEqual([
          { path: '/departures', orderBy: 'dateTime', ...COVERAGE },
          { path: '/arrivals', orderBy: 'dateTime', ...COVERAGE },
        ]);
        ['Cora', 'Kandidat', 'cora@example.ch', 'phone', '+41', '4711', '-Nc3', '-Nc4', '-Nd1'].forEach(value => {
          expect(text).not.toContain(value);
        });
        expect(logger.info).toHaveBeenCalledWith('Link candidates served', {
          requestId: expect.any(String), uid: 'admin-uid', date: DATE, count: 2,
        });
      });

      it('computes the window from the date on the server, ignoring any client time', async () => {
        const { status } = await get(`/app/movement-detections/days/2026-03-29/link-candidates?startAt=0`);
        expect(status).toBe(400);
        await get('/app/movement-detections/days/2026-03-29/link-candidates');
        expect(queries()).toEqual([
          { path: '/departures', orderBy: 'dateTime', startAt: '2026-03-28T23:00:00.000Z', endAt: '2026-03-29T21:59:59.999Z' },
          { path: '/arrivals', orderBy: 'dateTime', startAt: '2026-03-28T23:00:00.000Z', endAt: '2026-03-29T21:59:59.999Z' },
        ]);
      });
    });

    // Only the five documented reads exist: nothing else below the paths
    // (the raw detections, the sources alone, a list of days) and no other
    // method, so no data is read for such a request.
    describe('other paths and methods', () => {
      beforeEach(() => start());

      it.each([
        ['GET', `/app/movement-detections/days/${DATE}/detections`],
        ['GET', `/api/app/movement-detections/days/${DATE}/detections/${MISSING_ID}`],
        ['GET', `/app/movement-detections/days/${DATE}/sources`],
        ['GET', `/app/movement-detections/days/${DATE}/match`],
        ['GET', `/app/movement-detections/days/${DATE}/rows`],
        ['GET', '/app/movement-detections/days'],
        ['GET', '/app/movement-detections'],
        ['GET', '/app/movement-detections/aircraft-addresses'],
        ['POST', `/app/movement-detections/days/${DATE}`],
        ['PUT', `/app/movement-detections/days/${DATE}/rows/${ROW_ID}`],
        ['DELETE', `/api/app/movement-detections/days/${DATE}`],
        ['PATCH', '/app/movement-detections/pilot-hints?registration=HBXYZ'],
      ])('serves no %s %s', async (method, path) => {
        const response = await server.request(path, {
          method,
          headers: { Authorization: 'Bearer token-admin-uid', 'Content-Type': 'application/json' },
          ...(method === 'GET' ? {} : { body: '{}' }),
        });
        expect(response.status).toBe(404);
        expect(await response.text()).not.toContain('HBXYZ');
        expect(db.log.reads.filter(isDataPath)).toEqual([]);
        expect(db.log.queries).toEqual([]);
        expect(db.log.writes).toEqual([]);
      });
    });

    describe('validation', () => {
      beforeEach(() => start());

      const expectRefusedBeforeAnyRead = async (path, ...errors) => {
        const response = await get(path);
        expect(response.status).toBe(400);
        expect(response.body).toEqual(INVALID(...errors));
        expect(response.headers.get('cache-control')).toBe('no-store');
        // Only the admin lookup of the authentication
        expect(reads()).toEqual(['/admins/admin-uid']);
        expect(queries()).toEqual([]);
      };

      it.each([
        ['2026-02-30', 'invalid-format'],
        ['2026-7-14', 'invalid-format'],
        ['20260714', 'invalid-format'],
        ['2026-07-14T00', 'invalid-format'],
        ['1999-12-31', 'out-of-range'],
        ['2100-01-01', 'out-of-range'],
      ])('refuses the date %s (%s) on every day route', async (date, reason) => {
        for (const suffix of ['', '/version', `/rows/${ROW_ID}`, '/link-candidates']) {
          db.log.reads.length = 0;
          await expectRefusedBeforeAnyRead(`/app/movement-detections/days/${encodeURIComponent(date)}${suffix}`,
            { field: 'date', reason });
        }
      });

      // fetch resolves '..' and '%2E%2E' segments before sending, so these
      // go out as is through rawGet.
      it.each([['..'], ['%2E%2E'], ['%2e.']])('refuses the date %s sent as is on every day route', async date => {
        for (const suffix of ['', '/version', `/rows/${ROW_ID}`, '/link-candidates']) {
          db.log.reads.length = 0;
          const response = await rawGet(`/app/movement-detections/days/${date}${suffix}`);
          expect(response.status).toBe(400);
          expect(JSON.parse(response.text)).toEqual(INVALID({ field: 'date', reason: 'invalid-format' }));
          expect(response.headers['cache-control']).toBe('no-store');
          expect(reads()).toEqual(['/admins/admin-uid']);
          expect(queries()).toEqual([]);
        }
      });

      it.each([['a.b'], ['a%2Fb'], ['a%24b'], ['a%20b'], ['a'.repeat(201)]])('refuses the row id %s', async rowId => {
        await expectRefusedBeforeAnyRead(`/app/movement-detections/days/${DATE}/rows/${rowId}`,
          { field: 'rowId', reason: 'invalid-format' });
      });

      it('lists a bad date and a bad row id together', async () => {
        await expectRefusedBeforeAnyRead('/app/movement-detections/days/2026-02-30/rows/a.b',
          { field: 'date', reason: 'invalid-format' }, { field: 'rowId', reason: 'invalid-format' });
      });

      it.each([
        [`/app/movement-detections/days/${DATE}?x=1`],
        [`/app/movement-detections/days/${DATE}/version?since=4`],
        [`/app/movement-detections/days/${DATE}/rows/${ROW_ID}?path=match`],
        [`/app/movement-detections/days/${DATE}/link-candidates?startAt=0&endAt=1`],
        ['/app/movement-detections/pilot-hints?registration=HBXYZ&limit=100'],
      ])('refuses any other query parameter: %s', async path => {
        await expectRefusedBeforeAnyRead(path, { field: 'query', reason: 'unknown-parameter' });
      });

      it('never echoes the name of an unknown parameter', async () => {
        const { text } = await get(`/app/movement-detections/days/${DATE}?secretParameterName=1`);
        expect(text).not.toContain('secretParameterName');
      });

      it('lists the parameters of the path before the query', async () => {
        await expectRefusedBeforeAnyRead('/app/movement-detections/days/2026-02-30?x=1',
          { field: 'date', reason: 'invalid-format' }, { field: 'query', reason: 'unknown-parameter' });
      });

      it.each([
        ['', 'required'],
        ['?registration=', 'required'],
        ['?registration=HBA&registration=HBB', 'invalid-format'],
        [`?registration=${'A'.repeat(21)}`, 'too-long'],
        ['?registration=HB%20XYZ', 'invalid-format'],
        ['?registration=HB.X', 'invalid-format'],
        ['?registration=---', 'invalid-format'],
      ])('refuses the pilot hints query %s (%s)', async (query, reason) => {
        await expectRefusedBeforeAnyRead(`/app/movement-detections/pilot-hints${query}`, { field: 'registration', reason });
      });

      // Express' simple query parser keeps 'registration[a]' as a name of
      // its own: no registration, and one unknown parameter.
      it('refuses the pilot hints query ?registration[a]=HBXYZ', async () => {
        await expectRefusedBeforeAnyRead('/app/movement-detections/pilot-hints?registration[a]=HBXYZ',
          { field: 'registration', reason: 'required' }, { field: 'query', reason: 'unknown-parameter' });
      });
    });

    describe('failures', () => {
      const failing = () => {
        throw new Error('database unavailable at /movementDetections/days/secret');
      };

      it('answers 500 without the message when a day read fails', async () => {
        await start({
          deps: { dayStore: { loadMatch: async () => failing(), loadSources: async () => ({}), loadSeq: async () => failing(), loadRow: async () => failing() } },
        });
        for (const path of [
          `/app/movement-detections/days/${DATE}`,
          `/app/movement-detections/days/${DATE}/version`,
          `/app/movement-detections/days/${DATE}/rows/${ROW_ID}`,
        ]) {
          const response = await get(path);
          expect(response.status).toBe(500);
          expect(response.body).toEqual(INTERNAL);
          expect(response.headers.get('cache-control')).toBe('no-store');
          expect(response.text).not.toContain('database unavailable');
        }
        expect(logger.error).toHaveBeenCalled();
      });

      // Row ids carry a registration (tow rows) or an aircraft address
      // (detection rows): a failed row read logs the kind of the row and
      // the name of the error, never the path, the id or the message.
      it.each([
        ['/app', 't_HBTOW1', 't'],
        ['/api/app', 't_HBTOW1', 't'],
        ['/app', ROW_ID, 'd'],
      ])('logs a failed row read at %s without the row id %s', async (prefix, rowId, rowKind) => {
        await start({
          deps: {
            dayStore: {
              loadRow: async () => {
                throw new Error(`database unavailable at ${DAY}/match/rows/${rowId}`);
              },
            },
          },
        });
        const response = await get(`${prefix}/movement-detections/days/${DATE}/rows/${rowId}`);
        expect(response.status).toBe(500);
        expect(response.body).toEqual(INTERNAL);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(logger.error).toHaveBeenCalledTimes(1);
        expect(logger.error).toHaveBeenCalledWith('Operator check failed', {
          requestId: expect.any(String), uid: 'admin-uid', route: 'row', date: DATE, rowKind, error: 'Error',
        });
        const logged = JSON.stringify([logger.error.mock.calls, logger.info.mock.calls, logger.warn.mock.calls]);
        [rowId, 'HBTOW1', MISSING_ID, 'database unavailable'].forEach(value => expect(logged).not.toContain(value));
      });

      // A failure of the sign-in check is logged with the path of the
      // request, whose row id is left out.
      it.each(['/app', '/api/app'])('logs a failed sign-in check of a row at %s without the row id', async prefix => {
        const failingAuth = {
          verifyIdToken: async () => {
            throw Object.assign(new Error('auth backend unavailable'), { code: 'auth/internal-error' });
          },
        };
        await start({ deps: { auth: () => failingAuth } });
        const response = await get(`${prefix}/movement-detections/days/${DATE}/rows/t_HBTOW1`);
        expect(response.status).toBe(500);
        expect(response.body).toEqual(INTERNAL);
        expect(logger.error).toHaveBeenCalledWith('API request failed', expect.objectContaining({
          path: `${prefix}/movement-detections/days/${DATE}/rows/:rowId`,
        }));
        const logged = JSON.stringify([logger.error.mock.calls, logger.info.mock.calls, logger.warn.mock.calls]);
        expect(logged).not.toContain('HBTOW1');
      });

      it('answers 500 when a movement query fails', async () => {
        await start({
          deps: { movementStore: { loadRecentByRegistration: async () => failing(), loadMovementsOfDay: async () => failing() } },
        });
        for (const path of ['/app/movement-detections/pilot-hints?registration=HBXYZ',
          `/app/movement-detections/days/${DATE}/link-candidates`]) {
          const response = await get(path);
          expect(response.status).toBe(500);
          expect(response.body).toEqual(INTERNAL);
          expect(response.headers.get('cache-control')).toBe('no-store');
        }
      });

      it('answers 500 when the flag read fails', async () => {
        await start({
          deps: { operatorFlags: { loadVisibleFlag: async () => failing() } },
        });
        const response = await get(`/app/movement-detections/days/${DATE}`);
        expect(response.status).toBe(500);
        expect(response.body).toEqual(INTERNAL);
        expect(reads().filter(isDataPath)).toEqual([]);
      });

      it('uses injected ports instead of the database', async () => {
        const operatorFlags = { loadVisibleFlag: jest.fn(async () => true) };
        const dayStore = {
          loadMatch: jest.fn(async () => ({ seq: 9, rows: {} })),
          loadSources: jest.fn(async () => null),
          loadSeq: jest.fn(async () => 9),
          loadRow: jest.fn(async () => null),
        };
        await start({ deps: { operatorFlags, dayStore } });
        expect((await get(`/app/movement-detections/days/${DATE}`)).body)
          .toEqual({ date: DATE, version: 9, day: { match: { rows: {} } } });
        expect(operatorFlags.loadVisibleFlag).toHaveBeenCalledWith('admin-uid');
        expect(dayStore.loadMatch).toHaveBeenCalledWith(DATE);
        expect(reads()).toEqual(['/admins/admin-uid']);
      });
    });
  });
});
