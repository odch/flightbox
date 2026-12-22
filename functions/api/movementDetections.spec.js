/** @jest-environment node */
'use strict';

jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));
jest.mock('firebase-functions/logger', () => ({ info: jest.fn(), error: jest.fn() }));

const logger = require('firebase-functions/logger');
const { INGEST_PATHS, ACTION_PATHS, registerMovementDetectionRoutes } = require('./movementDetections');
const { parseIngestRequest } = require('../movementDetections/ingest');
const { createFakeDb } = require('../movementDetections/testing/fakeDb');
const { projectConfig, DISABLED_CONFIG, epochS } = require('../movementDetections/testing/fixtures');
const { noStore } = require('./http/noStore');

// Synthetic data only.
const DATE = '2026-07-14';
const NOW = Date.parse('2026-07-15T06:00:00.000Z'); // the morning after (ADS-B run)
const NOW_OGN = Date.parse('2026-07-14T21:10:00.000Z'); // the same evening (OGN run)
const FETCHED_AT = '2026-07-14T21:07:00.000Z';

const minuteId = iso => Math.floor(epochS(iso) / 60);
const adsbId = (kind, iso, address = '4b0001') => `adsb_icao_${address}_${kind}_${minuteId(iso)}`;

const det = (kind, iso, extra = {}) => ({
  kind, time: epochS(iso), address: '4b0001', addressType: 'icao', registration: 'HBXYZ', category: 'unknown', ...extra,
});

const adsbBody = (detections, extra = {}) => ({
  schemaVersion: 1,
  aerodrome: 'LSZE',
  date: DATE,
  source: 'adsb',
  coverage: { kind: 'utc_day', utcDay: DATE, complete: true, scannedTraces: 61234, aircraft: 9 },
  detections,
  ...extra,
});

const ognDet = (kind, iso, extra = {}) => ({
  kind, time: epochS(iso), address: 'dd0001', addressType: 'flarm', registration: 'HBXYZ', category: 'powered',
  towed: false, towing: false, ...extra,
});

const ognBody = (detections, extra = {}) => ({
  schemaVersion: 1,
  aerodrome: 'LSZE',
  date: DATE,
  source: 'ogn',
  coverage: { kind: 'fetched', fetchedAt: FETCHED_AT, complete: true, flights: 42, devicesDropped: 3 },
  detections,
  ...extra,
});

// noStore sets the header with res.set, the handler with res.setHeader;
// both end up in `headers`.
const response = () => {
  const headers = {};
  const res = {
    headers,
    status: jest.fn().mockReturnThis(),
    send: jest.fn().mockReturnThis(),
    set: jest.fn((name, value) => { headers[name] = value; return res; }),
    setHeader: jest.fn((name, value) => { headers[name] = value; }),
  };
  return res;
};
const sent = res => res.send.mock.calls[0][0];

const departure = (dateTime, extra = {}) => ({
  dateTime, immatriculation: 'HB-XYZ', firstname: 'Max', lastname: 'Muster', email: 'pilot@example.ch', ...extra,
});

describe('functions', () => {
  describe('api/movementDetections', () => {
    describe('parseIngestRequest', () => {
      const config = projectConfig();
      const parse = (params, body, now = NOW) => parseIngestRequest(params, body, config, now);
      const fieldOf = (params, body, now = NOW) => {
        try {
          parse(params, body, now);
        } catch (e) {
          return e.field;
        }
        return null;
      };
      const adsbParams = { date: DATE, source: 'adsb' };
      const ognParams = { date: DATE, source: 'ogn' };

      it('accepts and normalizes a valid adsb request', () => {
        const result = parse(adsbParams, adsbBody([
          det('takeoff', '2026-07-14T08:00:00.000Z', {
            address: '4B1A2C', registration: 'hb-xyz', aircraftType: ' C172 ', runway: '30', headingDeg: 297, sector: 'W', bearingDeg: 316,
          }),
          det('touch_and_go', '2026-07-14T09:00:00.000Z', { registration: '--', minAglFt: -12 }),
        ]));
        expect(result).toEqual({
          date: DATE,
          source: 'adsb',
          coverage: { scannedTraces: 61234, aircraft: 9 },
          window: { startAt: Date.parse('2026-07-14T00:00:00.000Z'), endAt: Date.parse('2026-07-14T21:59:59.999Z') },
          detections: [
            {
              kind: 'takeoff', time: epochS('2026-07-14T08:00:00.000Z'), address: '4b1a2c', addressType: 'icao',
              registration: 'HBXYZ', aircraftType: 'C172', category: 'unknown', runway: '30', headingDeg: 297, sector: 'W', bearingDeg: 316,
            },
            {
              kind: 'touch_and_go', time: epochS('2026-07-14T09:00:00.000Z'), address: '4b0001', addressType: 'icao',
              category: 'unknown', minAglFt: -12,
            },
          ],
        });
      });

      it('accepts a valid ogn request and computes its window', () => {
        const result = parse(ognParams, ognBody([ognDet('landing', '2026-07-14T15:00:00.000Z', { towed: true, runway: '12', headingDeg: 120 })]), NOW_OGN);
        expect(result.window).toEqual({ startAt: Date.parse('2026-07-13T22:00:00.000Z'), endAt: Date.parse(FETCHED_AT) });
        expect(result.coverage).toEqual({ flights: 42, devicesDropped: 3 });
        expect(result.detections[0]).toMatchObject({ towed: true, towing: false, addressType: 'flarm' });
      });

      it('accepts the bare detection block with the ICAO as option', () => {
        expect(() => parseIngestRequest(adsbParams, adsbBody([]), config.movementDetection, NOW, { icao: 'LSZE' })).not.toThrow();
      });

      it.each([
        ['an invalid date', { ...adsbParams, date: '2026-02-30' }, adsbBody([]), NOW, 'date'],
        ['a date in the future', { ...adsbParams, date: '2026-07-16' }, adsbBody([], { date: '2026-07-16' }), NOW, 'date'],
        ['a date older than the retention', { ...adsbParams, date: '2026-04-16' }, adsbBody([], { date: '2026-04-16' }), NOW, 'date'],
        ['an unknown source', { ...adsbParams, source: 'mlat' }, adsbBody([], { source: 'mlat' }), NOW, 'source'],
        ['an unknown body key', adsbParams, adsbBody([], { extra: 1 }), NOW, 'extra'],
        ['another schema version', adsbParams, adsbBody([], { schemaVersion: 2 }), NOW, 'schemaVersion'],
        ['another aerodrome', adsbParams, adsbBody([], { aerodrome: 'LSZT' }), NOW, 'aerodrome'],
        ['a body date that differs from the path', adsbParams, adsbBody([], { date: '2026-07-13' }), NOW, 'date'],
        ['a body source that differs from the path', adsbParams, adsbBody([], { source: 'ogn' }), NOW, 'source'],
        ['an unknown coverage key', adsbParams, adsbBody([], { coverage: { kind: 'utc_day', utcDay: DATE, complete: true, scanned: 1 } }), NOW, 'coverage.scanned'],
        ['another utcDay', adsbParams, adsbBody([], { coverage: { kind: 'utc_day', utcDay: '2026-07-13', complete: true } }), NOW, 'coverage.utcDay'],
        ['an incomplete coverage', adsbParams, adsbBody([], { coverage: { kind: 'utc_day', utcDay: DATE, complete: false } }), NOW, 'coverage.complete'],
        ['a negative counter', adsbParams, adsbBody([], { coverage: { kind: 'utc_day', utcDay: DATE, complete: true, aircraft: -1 } }), NOW, 'coverage.aircraft'],
        ['detections that are no array', adsbParams, adsbBody({}), NOW, 'detections'],
        ['more than 2000 detections', adsbParams, adsbBody(Array.from({ length: 2001 }, () => det('takeoff', '2026-07-14T08:00:00.000Z'))), NOW, 'detections'],
        ['an unknown detection key', adsbParams, adsbBody([det('takeoff', '2026-07-14T08:00:00.000Z', { speed: 1 })]), NOW, 'detections[0].speed'],
        ['an unknown kind', adsbParams, adsbBody([det('go_around', '2026-07-14T08:00:00.000Z')]), NOW, 'detections[0].kind'],
        ['an adsb time before 00:00Z of utcDay', adsbParams, adsbBody([det('takeoff', '2026-07-13T22:30:00.000Z')]), NOW, 'detections[0].time'],
        ['a time on the next local date', adsbParams, adsbBody([det('takeoff', '2026-07-14T22:30:00.000Z')]), NOW, 'detections[0].time'],
        ['a time in the future', adsbParams, adsbBody([det('takeoff', '2026-07-14T21:00:00.000Z')]), Date.parse('2026-07-14T20:00:00.000Z'), 'detections[0].time'],
        ['a fractional time', adsbParams, adsbBody([det('takeoff', '2026-07-14T08:00:00.000Z', { time: epochS('2026-07-14T08:00:00.000Z') + 0.5 })]), NOW, 'detections[0].time'],
        ['an invalid address', adsbParams, adsbBody([det('takeoff', '2026-07-14T08:00:00.000Z', { address: '~abc12' })]), NOW, 'detections[0].address'],
        ['a non-icao adsb address', adsbParams, adsbBody([det('takeoff', '2026-07-14T08:00:00.000Z', { addressType: 'flarm' })]), NOW, 'detections[0].addressType'],
        ['a registration of 21 characters', adsbParams, adsbBody([det('takeoff', '2026-07-14T08:00:00.000Z', { registration: 'A'.repeat(21) })]), NOW, 'detections[0].registration'],
        ['an aircraft type of 41 characters', adsbParams, adsbBody([det('takeoff', '2026-07-14T08:00:00.000Z', { aircraftType: 'A'.repeat(41) })]), NOW, 'detections[0].aircraftType'],
        ['an unknown category', adsbParams, adsbBody([det('takeoff', '2026-07-14T08:00:00.000Z', { category: 'glider_towed' })]), NOW, 'detections[0].category'],
        ['towed on adsb', adsbParams, adsbBody([det('takeoff', '2026-07-14T08:00:00.000Z', { towed: true })]), NOW, 'detections[0].towed'],
        ['an unknown runway', adsbParams, adsbBody([det('takeoff', '2026-07-14T08:00:00.000Z', { runway: '31' })]), NOW, 'detections[0].runway'],
        ['a heading of 360', adsbParams, adsbBody([det('takeoff', '2026-07-14T08:00:00.000Z', { headingDeg: 360 })]), NOW, 'detections[0].headingDeg'],
        ['an unknown sector', adsbParams, adsbBody([det('takeoff', '2026-07-14T08:00:00.000Z', { sector: 'S' })]), NOW, 'detections[0].sector'],
        ['minAglFt on a takeoff', adsbParams, adsbBody([det('takeoff', '2026-07-14T08:00:00.000Z', { minAglFt: 10 })]), NOW, 'detections[0].minAglFt'],
        ['minAglFt out of range', adsbParams, adsbBody([det('touch_and_go', '2026-07-14T08:00:00.000Z', { minAglFt: 2001 })]), NOW, 'detections[0].minAglFt'],
        ['an ogn fetchedAt older than 1 h', ognParams, ognBody([], { coverage: { kind: 'fetched', fetchedAt: '2026-07-14T20:09:59.000Z', complete: true } }), NOW_OGN, 'coverage.fetchedAt'],
        ['an ogn fetchedAt in the future', ognParams, ognBody([], { coverage: { kind: 'fetched', fetchedAt: '2026-07-14T21:16:00.000Z', complete: true } }), NOW_OGN, 'coverage.fetchedAt'],
        ['an ogn fetchedAt not in the stored format', ognParams, ognBody([], { coverage: { kind: 'fetched', fetchedAt: '2026-07-14T21:07:00Z', complete: true } }), NOW_OGN, 'coverage.fetchedAt'],
        ['an ogn fetchedAt before the day', { date: '2026-07-15', source: 'ogn' }, ognBody([], { date: '2026-07-15' }), Date.parse('2026-07-14T21:30:00.000Z'), 'date'],
        ['an ogn time older than fetchedAt - 24 h', { date: '2026-07-13', source: 'ogn' }, ognBody([ognDet('landing', '2026-07-13T20:00:00.000Z')], { date: '2026-07-13' }), NOW_OGN, 'detections[0].time'],
        ['an ogn time after fetchedAt', ognParams, ognBody([ognDet('landing', '2026-07-14T21:08:00.000Z')]), NOW_OGN, 'detections[0].time'],
        ['an ogn date whose day ended more than 24 h ago', { date: '2026-07-12', source: 'ogn' }, ognBody([], { date: '2026-07-12' }), NOW_OGN, 'date'],
        ['an ogn sector', ognParams, ognBody([ognDet('landing', '2026-07-14T15:00:00.000Z', { sector: 'W' })]), NOW_OGN, 'detections[0].sector'],
        ['an adsb coverage on ogn', ognParams, ognBody([], { coverage: { kind: 'utc_day', utcDay: DATE, complete: true } }), NOW_OGN, 'coverage.utcDay'],
        ['a body that is no object', adsbParams, [], NOW, 'body'],
      ])('rejects %s', (name, params, body, now, field) => {
        expect(fieldOf(params, body, now)).toBe(field);
      });

      it('rejects a disabled source', () => {
        const config2 = projectConfig();
        config2.movementDetection.ogn.enabled = false;
        expect(() => parseIngestRequest(ognParams, ognBody([]), config2, NOW_OGN)).toThrow(expect.objectContaining({ field: 'source' }));
      });

      it('rejects an ogn date beyond ognRetentionDays', () => {
        const config2 = projectConfig();
        config2.movementDetection.ogn.maxAgeH = 24;
        config2.movementDetection.ognRetentionDays = 1;
        expect(() => parseIngestRequest({ date: '2026-07-13', source: 'ogn' }, ognBody([], { date: '2026-07-13' }), config2,
          Date.parse('2026-07-13T23:30:00.000Z'))).toThrow(expect.objectContaining({ field: 'date' }));
      });

      it('accepts the oldest ogn day that is still within 24 h', () => {
        // Day 2026-07-13 ended at 21:59:59.999Z; 24 h later is the limit.
        const now = Date.parse('2026-07-14T21:59:00.000Z');
        const body = ognBody([], { date: '2026-07-13', coverage: { kind: 'fetched', fetchedAt: '2026-07-14T21:58:00.000Z', complete: true } });
        expect(() => parseIngestRequest({ date: '2026-07-13', source: 'ogn' }, body, config, now)).not.toThrow();
        expect(() => parseIngestRequest({ date: '2026-07-13', source: 'ogn' }, body, config, now + 120000))
          .toThrow('OGN data older than maxAgeH hours cannot be ingested');
      });
    });

    describe('routes', () => {
      let db;
      let routes;
      let config;
      const ingestAuth = jest.fn();
      const adminAuth = jest.fn();
      const actionGate = jest.fn();
      let clock;

      const register = (cfg = projectConfig()) => {
        config = cfg;
        routes = {};
        const app = { put: jest.fn(), post: jest.fn() };
        registerMovementDetectionRoutes(app, config, {
          ingestAuth, adminAuth, actionGate, db: () => db, now: () => clock,
        });
        const [putPaths, middleware, putHandler] = app.put.mock.calls[0];
        routes.put = { paths: putPaths, middleware, handler: putHandler };
        const [postPaths, ...stack] = app.post.mock.calls[0];
        routes.post = { paths: postPaths, stack, handler: stack[stack.length - 1] };
      };

      beforeEach(() => {
        jest.clearAllMocks();
        db = createFakeDb({
          departures: {
            d1: departure('2026-07-14T08:05:00.000Z', { runway: '30', departureRoute: 'W' }),
            dOther: departure('2026-07-13T08:05:00.000Z'),
            dAnon: { dateTime: '2026-07-14T09:00:00.000Z', anonymized: true },
          },
          arrivals: {
            a1: { dateTime: '2026-07-14T12:00:00.000Z', immatriculation: 'HB-TST1', landingCount: 1, email: 'pilot@example.ch' },
          },
        });
        clock = NOW;
        register();
      });

      const jobReq = extra => ({ serviceCaller: 'movement-detection', ...extra });
      const adminReq = extra => ({ fbUserId: 'admin-uid', fbUserEmail: 'admin@example.ch', ...extra });

      const put = async (req, params, body) => {
        const res = response();
        await routes.put.handler({ ...req, params, body }, res);
        return res;
      };
      const ingestAdsb = (detections, req = jobReq()) => put(req, { date: DATE, source: 'adsb' }, adsbBody(detections));
      const post = async (body, req = adminReq()) => {
        const res = response();
        await routes.post.handler({ ...req, params: { date: DATE }, body }, res);
        return res;
      };
      const day = () => db.read(`/movementDetections/days/${DATE}`);

      it('registers both path forms with the given auth', () => {
        expect(routes.put).toMatchObject({ paths: INGEST_PATHS, middleware: ingestAuth });
        expect(routes.post.paths).toEqual(ACTION_PATHS);
        expect(routes.post.stack).toHaveLength(4);
        expect(routes.post.stack.slice(0, 3)).toEqual([noStore, adminAuth, actionGate]);
        expect(typeof routes.post.handler).toBe('function');
        expect([noStore, adminAuth, actionGate]).not.toContain(routes.post.handler);
      });

      it('refuses to register the action route without the operator check gate', () => {
        const app = { put: jest.fn(), post: jest.fn() };
        const register = () => registerMovementDetectionRoutes(app, projectConfig(), {
          ingestAuth, adminAuth, db: () => db, now: () => clock,
        });
        expect(register).toThrow(TypeError);
        expect(register).toThrow('actionGate is required');
        expect(app.post).not.toHaveBeenCalled();
      });

      describe('POST action stack', () => {
        const T = '2026-07-14T10:00:00.000Z';
        const tId = adsbId('T', T);
        const body = { action: 'contact', detectionIds: [tId] };

        // Runs the registered layers in order, as Express does: each layer
        // either answers or calls next().
        const runStack = async (req, res) => {
          for (const layer of routes.post.stack) {
            let passed = false;
            await layer(req, res, () => { passed = true; });
            if (!passed) {
              return;
            }
          }
        };
        const postThroughStack = async (requestBody = body, params = { date: DATE }) => {
          const res = response();
          await runStack({ ...adminReq(), params, body: requestBody }, res);
          return res;
        };
        const pass = (req, res, next) => next();

        beforeEach(async () => {
          await ingestAdsb([det('takeoff', T)]);
          db.log.reads.length = 0;
          db.log.queries.length = 0;
          db.log.writes.length = 0;
        });

        it.each([
          [401, 'Unauthorized'],
          [403, 'Forbidden'],
        ])('marks the plain-text %i of the admin auth as not cacheable', async (status, text) => {
          adminAuth.mockImplementation((req, res) => res.status(status).send(text));
          actionGate.mockImplementation(pass);
          const before = day();
          const res = await postThroughStack();
          expect(res.status).toHaveBeenCalledWith(status);
          expect(sent(res)).toBe(text);
          expect(res.headers['Cache-Control']).toBe('no-store');
          expect(actionGate).not.toHaveBeenCalled();
          expect(day()).toEqual(before);
        });

        it('marks the gate refusal as not cacheable and stops before the action', async () => {
          adminAuth.mockImplementation(pass);
          actionGate.mockImplementation((req, res) => res.status(403).send({
            error: 'forbidden', message: 'The operator check is not enabled for this login',
          }));
          const before = day();
          db.log.reads.length = 0;
          const res = await postThroughStack();
          expect(res.status).toHaveBeenCalledWith(403);
          expect(sent(res)).toEqual({ error: 'forbidden', message: 'The operator check is not enabled for this login' });
          expect(res.headers['Cache-Control']).toBe('no-store');
          expect(day()).toEqual(before);
          expect(db.log.writes).toEqual([]);
          expect(db.log.queries).toEqual([]);
          // day() reads the fake directly and is not logged, so the stack
          // must not have read the database at all.
          expect(db.log.reads).toEqual([]);
          expect(logger.info).not.toHaveBeenCalledWith('Movement detection action', expect.anything());
        });

        it('marks the gate failure as not cacheable and stops before the action', async () => {
          adminAuth.mockImplementation(pass);
          actionGate.mockImplementation((req, res) => res.status(500).send({ error: 'internal_error' }));
          const before = day();
          const res = await postThroughStack();
          expect(res.status).toHaveBeenCalledWith(500);
          expect(sent(res)).toEqual({ error: 'internal_error' });
          expect(res.headers['Cache-Control']).toBe('no-store');
          expect(day()).toEqual(before);
          expect(db.log.writes).toEqual([]);
        });

        it('runs the action after admin auth and gate, not cacheable', async () => {
          adminAuth.mockImplementation(pass);
          actionGate.mockImplementation(pass);
          const res = await postThroughStack();
          expect(adminAuth).toHaveBeenCalledTimes(1);
          expect(actionGate).toHaveBeenCalledTimes(1);
          expect(res.status).toHaveBeenCalledWith(200);
          expect(res.headers['Cache-Control']).toBe('no-store');
          expect(day().detections[tId].review.status).toBe('in_clarification');
        });

        it('marks the validation answer as not cacheable', async () => {
          adminAuth.mockImplementation(pass);
          actionGate.mockImplementation(pass);
          const res = await postThroughStack({ action: 'call', detectionIds: [tId] });
          expect(res.status).toHaveBeenCalledWith(400);
          expect(sent(res)).toMatchObject({ error: 'invalid_request', field: 'action' });
          expect(res.headers['Cache-Control']).toBe('no-store');
        });

        it('marks the answer without detection config as not cacheable', async () => {
          register(DISABLED_CONFIG);
          adminAuth.mockImplementation(pass);
          actionGate.mockImplementation(pass);
          const res = await postThroughStack();
          expect(res.status).toHaveBeenCalledWith(404);
          expect(sent(res)).toEqual({ error: 'not_found' });
          expect(res.headers['Cache-Control']).toBe('no-store');
        });
      });

      describe('PUT ingest', () => {
        it('stores the detections, the sources meta and the match; no summary for the job', async () => {
          const res = await ingestAdsb([
            det('takeoff', '2026-07-14T08:00:00.000Z', { runway: '30', sector: 'W' }),
            det('landing', '2026-07-14T15:00:00.000Z', { address: '4b0002', registration: 'HBTST2' }),
          ]);
          expect(res.status).toHaveBeenCalledWith(200);
          expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
          expect(sent(res)).toEqual({ date: DATE, source: 'adsb', stored: 2, carried: 0, superseded: 0, removed: 0 });

          const stored = day();
          expect(Object.keys(stored.detections).sort()).toEqual([
            adsbId('T', '2026-07-14T08:00:00.000Z'), adsbId('L', '2026-07-14T15:00:00.000Z', '4b0002'),
          ].sort());
          expect(stored.sources.adsb).toEqual({
            ingestedAt: NOW,
            ingestedBy: { job: 'movement-detection' },
            schemaVersion: 1,
            count: 2,
            coverage: { scannedTraces: 61234, aircraft: 9, complete: true, startAt: '2026-07-14T00:00:00.000Z', endAt: '2026-07-14T21:59:59.999Z' },
          });
          expect(stored.match.rows.m_departure_d1).toBeDefined();
          expect(stored.match.computedAt).toBe(NOW);
          expect(db.read('/movementDetections/ognDays')).toBe(null);
        });

        it('returns the summary to an admin caller', async () => {
          const res = await ingestAdsb([det('takeoff', '2026-07-14T08:00:00.000Z')], adminReq());
          expect(sent(res).summary).toMatchObject({ detected: 1, matched: 1 });
          expect(day().sources.adsb.ingestedBy).toEqual({ uid: 'admin-uid' });
        });

        it('never logs the payload or the summary', async () => {
          await ingestAdsb([det('takeoff', '2026-07-14T08:00:00.000Z')]);
          const logged = JSON.stringify(logger.info.mock.calls);
          expect(logged).not.toContain('HBXYZ');
          expect(logged).not.toContain('summary');
          expect(logged).not.toContain('matched');
        });

        it('is idempotent and keeps operator state', async () => {
          const detections = [det('takeoff', '2026-07-14T10:00:00.000Z')];
          await ingestAdsb(detections);
          const id = adsbId('T', '2026-07-14T10:00:00.000Z');
          await post({ action: 'contact', detectionIds: [id], note: 'Pilot angerufen' });
          const before = day().detections[id];
          clock = NOW + 60000;
          const res = await ingestAdsb(detections);
          expect(sent(res)).toEqual({ date: DATE, source: 'adsb', stored: 1, carried: 1, superseded: 0, removed: 0 });
          expect(day().detections[id]).toEqual({ ...before, ingestedAt: NOW + 60000 });
          expect(day().match.rows[`d_${id}`].status).toBe('in_clarification');
        });

        it('carries the review to a time shifted by 45 s across a minute boundary', async () => {
          await ingestAdsb([det('takeoff', '2026-07-14T10:00:30.000Z')]);
          const oldId = adsbId('T', '2026-07-14T10:00:30.000Z');
          await post({ action: 'contact', detectionIds: [oldId] });
          const res = await ingestAdsb([det('takeoff', '2026-07-14T10:01:15.000Z')]);
          const newId = adsbId('T', '2026-07-14T10:01:15.000Z');
          expect(newId).not.toBe(oldId);
          expect(sent(res).carried).toBe(1);
          expect(Object.keys(day().detections)).toEqual([newId]);
          expect(day().detections[newId].review.status).toBe('in_clarification');
        });

        it('keeps reviewed detections of an empty re-post as superseded rows', async () => {
          await ingestAdsb([det('takeoff', '2026-07-14T10:00:00.000Z')]);
          const id = adsbId('T', '2026-07-14T10:00:00.000Z');
          await post({ action: 'close', detectionIds: [id], resolution: 'false_alarm', reason: 'no_movement' });
          const res = await ingestAdsb([]);
          expect(sent(res)).toMatchObject({ stored: 0, superseded: 1, removed: 0 });
          expect(day().detections[id]).toMatchObject({ superseded: true, supersededAt: NOW });
          expect(day().match.rows[`s_${id}`]).toMatchObject({ kind: 'superseded', review: { status: 'done' } });
          expect(day().sources.adsb.count).toBe(0);
        });

        it('leaves the other source untouched', async () => {
          clock = NOW_OGN;
          await put(jobReq(), { date: DATE, source: 'ogn' }, ognBody([ognDet('landing', '2026-07-14T15:00:00.000Z')]));
          const ognDetections = Object.entries(day().detections);
          clock = NOW;
          await ingestAdsb([]);
          expect(Object.entries(day().detections)).toEqual(ognDetections);
          expect(day().sources.ogn).toBeDefined();
        });

        it('stores the ogn window, unions it with the previous one and indexes the day', async () => {
          clock = Date.parse('2026-07-14T12:05:00.000Z');
          await put(jobReq(), { date: DATE, source: 'ogn' }, ognBody([ognDet('takeoff', '2026-07-14T09:00:00.000Z')], {
            coverage: { kind: 'fetched', fetchedAt: '2026-07-14T12:00:00.000Z', complete: true, flights: 3 },
          }));
          expect(day().sources.ogn.coverage).toEqual({
            flights: 3, complete: true, startAt: '2026-07-13T22:00:00.000Z', endAt: '2026-07-14T12:00:00.000Z',
          });
          expect(db.read('/movementDetections/ognDays')).toEqual({ [DATE]: true });

          clock = NOW_OGN;
          await put(jobReq(), { date: DATE, source: 'ogn' }, ognBody([ognDet('landing', '2026-07-14T15:00:00.000Z')]));
          expect(day().sources.ogn).toMatchObject({
            ingestedAt: NOW_OGN,
            count: 1,
            coverage: { flights: 42, devicesDropped: 3, complete: true, startAt: '2026-07-13T22:00:00.000Z', endAt: FETCHED_AT },
          });
          // The morning takeoff lies in both windows, so it is replaced (no state).
          expect(Object.keys(day().detections)).toEqual([`ogn_flarm_dd0001_L_${minuteId('2026-07-14T15:00:00.000Z')}`]);
        });

        it('starts a new ogn window after a purge', async () => {
          db = createFakeDb({
            movementDetections: {
              days: { [DATE]: { sources: { ogn: { ingestedAt: 1, purgedAt: 2, coverage: { startAt: '2026-07-13T22:00:00.000Z', endAt: '2026-07-14T05:00:00.000Z' } } } } },
            },
          });
          clock = NOW_OGN;
          await put(jobReq(), { date: DATE, source: 'ogn' }, ognBody([]));
          expect(day().sources.ogn.purgedAt).toBeUndefined();
          expect(day().sources.ogn.coverage.startAt).toBe('2026-07-13T22:00:00.000Z');
          expect(day().sources.ogn.coverage.endAt).toBe(FETCHED_AT);
        });

        it('answers 400 with the field', async () => {
          const res = await put(jobReq(), { date: DATE, source: 'adsb' }, adsbBody([], { extra: true }));
          expect(res.status).toHaveBeenCalledWith(400);
          expect(sent(res)).toEqual({ error: 'invalid_request', field: 'extra', message: 'Unknown field extra' });
          expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
          expect(day()).toBe(null);
        });

        it('rejects a day the movement retention of the tenant would delete', async () => {
          await db.ref('/settings/movementRetentionDays').set(30);
          const old = '2026-06-15'; // 30 days before 2026-07-15: deleted by the next cleanup
          let res = await put(jobReq(), { date: old, source: 'adsb' }, adsbBody([], { date: old, coverage: { kind: 'utc_day', utcDay: old, complete: true } }));
          expect(res.status).toHaveBeenCalledWith(400);
          expect(sent(res)).toEqual({ error: 'invalid_request', field: 'date', message: 'date must be within the last 30 days' });
          expect(db.read(`/movementDetections/days/${old}`)).toBe(null);

          const oldest = '2026-06-16';
          res = await put(jobReq(), { date: oldest, source: 'adsb' }, adsbBody([], { date: oldest, coverage: { kind: 'utc_day', utcDay: oldest, complete: true } }));
          expect(res.status).toHaveBeenCalledWith(200);
        });

        it('keeps the configured retention for an invalid or longer movement retention', async () => {
          const date = '2026-05-01';
          const body = adsbBody([], { date, coverage: { kind: 'utc_day', utcDay: date, complete: true } });
          for (const value of [365, 0, 'x']) {
            await db.ref('/settings/movementRetentionDays').set(value);
            const res = await put(jobReq(), { date, source: 'adsb' }, body);
            expect(res.status).toHaveBeenCalledWith(200);
          }
        });

        it('answers 500 on a database error without logging the payload', async () => {
          db.hooks.beforeWrite = () => {
            throw new Error('database unavailable');
          };
          const res = await ingestAdsb([det('takeoff', '2026-07-14T08:00:00.000Z')]);
          expect(res.status).toHaveBeenCalledWith(500);
          expect(sent(res)).toEqual({ error: 'internal_error' });
          expect(logger.error).toHaveBeenCalledWith('Movement detection ingest failed: database unavailable');
          expect(JSON.stringify(logger.error.mock.calls)).not.toContain('HBXYZ');
        });

        it('answers 404 when the feature is disabled', async () => {
          register(DISABLED_CONFIG);
          const res = await ingestAdsb([]);
          expect(res.status).toHaveBeenCalledWith(404);
          const actionRes = await post({ action: 'contact', detectionIds: ['adsb_icao_4b0001_T_1'] });
          expect(actionRes.status).toHaveBeenCalledWith(404);
        });
      });

      describe('POST actions', () => {
        const T = '2026-07-14T10:00:00.000Z';
        const tId = adsbId('T', T);

        it('validates the request', async () => {
          await ingestAdsb([det('takeoff', T)]);
          const cases = [
            [{ action: 'call', detectionIds: [tId] }, 'action'],
            [{ action: 'contact', detectionIds: [] }, 'detectionIds'],
            [{ action: 'contact', detectionIds: ['x'] }, 'detectionIds'],
            [{ action: 'contact', detectionIds: [tId], extra: 1 }, 'extra'],
            [{ action: 'contact', detectionIds: [tId], note: 'x'.repeat(1001) }, 'note'],
            [{ action: 'contact', detectionIds: [tId], movement: { type: 'departure', key: 'd1' } }, 'movement'],
            [{ action: 'contact', detectionIds: [tId], resolution: 'false_alarm' }, 'resolution'],
            [{ action: 'close', detectionIds: [tId], resolution: 'linked', reason: 'other', note: 'x' }, 'resolution'],
            [{ action: 'close', detectionIds: [tId], resolution: 'false_alarm', reason: 'exempt' }, 'reason'],
            [{ action: 'close', detectionIds: [tId], resolution: 'not_required', reason: 'other' }, 'note'],
            [{ action: 'link', detectionIds: [tId] }, 'movement'],
            [{ action: 'link', detectionIds: [tId], movement: { type: 'departure', key: 'a/b' } }, 'movement'],
            [{ action: 'link', detectionIds: [tId], movement: { type: 'flight', key: 'd1' } }, 'movement'],
          ];
          for (const [body, field] of cases) {
            const res = await post(body);
            expect(res.status).toHaveBeenCalledWith(400);
            expect(sent(res)).toMatchObject({ error: 'invalid_request', field });
          }
          const res = response();
          await routes.post.handler({ ...adminReq(), params: { date: '2026-02-30' }, body: { action: 'contact', detectionIds: [tId] } }, res);
          expect(sent(res).field).toBe('date');
        });

        it('contacts, appends notes, closes and reopens with history', async () => {
          await ingestAdsb([det('takeoff', '2026-07-14T14:00:00.000Z')]);
          const id = adsbId('T', '2026-07-14T14:00:00.000Z');
          const rowId = `d_${id}`;

          clock = NOW + 1000;
          let res = await post({ action: 'contact', detectionIds: [id], note: 'Pilot angerufen' });
          expect(res.status).toHaveBeenCalledWith(200);
          expect(sent(res)).toMatchObject({ detectionIds: [id], summary: { inClarification: 1 } });
          expect(day().match.rows[rowId]).toMatchObject({
            status: 'in_clarification', note: 'Pilot angerufen', reviewedAt: NOW + 1000,
            reviewedBy: { uid: 'admin-uid', email: 'admin@example.ch' },
          });

          clock = NOW + 2000;
          await post({ action: 'contact', detectionIds: [id], note: 'Rueckruf erwartet' });
          expect(day().detections[id].review.note).toBe('Pilot angerufen\nRueckruf erwartet');

          clock = NOW + 3000;
          res = await post({ action: 'close', detectionIds: [id], resolution: 'not_required', reason: 'other', note: 'Werkflug' });
          expect(day().match.rows[rowId]).toMatchObject({ status: 'done', resolution: 'not_required', reason: 'other', note: 'Werkflug' });

          res = await post({ action: 'close', detectionIds: [id], resolution: 'false_alarm', reason: 'duplicate' });
          expect(res.status).toHaveBeenCalledWith(409);
          expect(sent(res)).toEqual({ error: 'invalid_transition', message: expect.any(String) });

          clock = NOW + 4000;
          await post({ action: 'reopen', detectionIds: [id] });
          const reviewStored = day().detections[id].review;
          expect(reviewStored).toMatchObject({ status: 'open', updatedAt: NOW + 4000 });
          expect(reviewStored.resolution).toBeUndefined();
          expect(reviewStored.reason).toBeUndefined();
          expect(reviewStored.note).toBeUndefined();
          expect(reviewStored.history).toEqual({
            [`${NOW + 1000}_0`]: { action: 'contact', status: 'in_clarification', note: 'Pilot angerufen', at: NOW + 1000, by: { uid: 'admin-uid', email: 'admin@example.ch' } },
            [`${NOW + 2000}_0`]: { action: 'contact', status: 'in_clarification', note: 'Rueckruf erwartet', at: NOW + 2000, by: { uid: 'admin-uid', email: 'admin@example.ch' } },
            [`${NOW + 3000}_0`]: { action: 'close', status: 'done', resolution: 'not_required', reason: 'other', note: 'Werkflug', at: NOW + 3000, by: { uid: 'admin-uid', email: 'admin@example.ch' } },
            [`${NOW + 4000}_0`]: { action: 'reopen', status: 'open', at: NOW + 4000, by: { uid: 'admin-uid', email: 'admin@example.ch' } },
          });
          expect(day().match.rows[rowId].status).toBe('open');

          res = await post({ action: 'reopen', detectionIds: [id] });
          expect(res.status).toHaveBeenCalledWith(409);
        });

        it('answers 409 for actions that do not fit a matched row', async () => {
          await ingestAdsb([det('takeoff', '2026-07-14T08:00:00.000Z')]);
          const id = adsbId('T', '2026-07-14T08:00:00.000Z');
          for (const body of [
            { action: 'contact', detectionIds: [id] },
            { action: 'close', detectionIds: [id], resolution: 'false_alarm', reason: 'duplicate' },
            { action: 'reopen', detectionIds: [id] },
          ]) {
            const res = await post(body);
            expect(res.status).toHaveBeenCalledWith(409);
            expect(sent(res).error).toBe('invalid_transition');
          }
        });

        it('expands the ids over the cross-source group', async () => {
          await ingestAdsb([det('takeoff', '2026-07-14T14:00:00.000Z')]);
          clock = NOW_OGN;
          await put(jobReq(), { date: DATE, source: 'ogn' }, ognBody([ognDet('takeoff', '2026-07-14T14:00:20.000Z')]));
          const adsb = adsbId('T', '2026-07-14T14:00:00.000Z');
          const ogn = `ogn_flarm_dd0001_T_${minuteId('2026-07-14T14:00:20.000Z')}`;
          expect(day().match.groups[adsb].detectionIds).toEqual({ [adsb]: true, [ogn]: true });

          const res = await post({ action: 'contact', detectionIds: [ogn] });
          expect(sent(res).detectionIds).toEqual([ogn, adsb]);
          expect(day().detections[adsb].review.status).toBe('in_clarification');
          expect(day().detections[ogn].review.status).toBe('in_clarification');
        });

        it('answers detections_changed for unknown and superseded ids', async () => {
          await ingestAdsb([det('takeoff', T)]);
          let res = await post({ action: 'contact', detectionIds: ['adsb_icao_4b0009_T_1'] });
          expect(res.status).toHaveBeenCalledWith(409);
          expect(sent(res).error).toBe('detections_changed');

          await post({ action: 'link', detectionIds: [tId], movement: { type: 'departure', key: 'd1' } });
          await ingestAdsb([]);
          expect(day().detections[tId].superseded).toBe(true);
          res = await post({ action: 'reopen', detectionIds: [tId] });
          expect(res.status).toHaveBeenCalledWith(409);
          expect(sent(res).error).toBe('detections_changed');
        });

        it('links, stores the registration of an unknown address and corrects a different memory', async () => {
          await ingestAdsb([
            det('landing', '2026-07-14T11:50:00.000Z', { address: 'abcdef', registration: undefined }),
            det('landing', '2026-07-14T11:55:00.000Z', { address: 'abcde0', registration: undefined }),
          ]);
          await db.ref('/movementDetections/aircraftAddresses/icao_abcde0').set({ registration: 'HBOLD1', by: { uid: 'x' }, at: 1, detectionId: 'y' });
          const id = adsbId('L', '2026-07-14T11:50:00.000Z', 'abcdef');
          const res = await post({ action: 'link', detectionIds: [id], movement: { type: 'arrival', key: 'a1' } });
          expect(res.status).toHaveBeenCalledWith(200);
          expect(day().detections[id].link).toEqual({ type: 'arrival', key: 'a1', by: { uid: 'admin-uid', email: 'admin@example.ch' }, at: NOW });
          expect(db.read('/movementDetections/aircraftAddresses')).toEqual({
            icao_abcdef: { registration: 'HBTST1', by: { uid: 'admin-uid' }, at: NOW, detectionId: id },
            icao_abcde0: { registration: 'HBOLD1', by: { uid: 'x' }, at: 1, detectionId: 'y' },
          });
          expect(day().match.rows.m_arrival_a1).toMatchObject({ resolution: 'linked', registration: 'HBTST1' });

          const id2 = adsbId('L', '2026-07-14T11:55:00.000Z', 'abcde0');
          await post({ action: 'close', detectionIds: [id2], resolution: 'false_alarm', reason: 'no_movement' });
          await post({ action: 'link', detectionIds: [id2], movement: { type: 'arrival', key: 'a1' } });
          expect(db.read('/movementDetections/aircraftAddresses/icao_abcde0')).toEqual({
            registration: 'HBTST1', by: { uid: 'admin-uid' }, at: NOW, detectionId: id2,
            previous: { registration: 'HBOLD1', by: { uid: 'x' }, at: 1, detectionId: 'y' },
          });

          // Unlinking that link restores the entry it replaced.
          await post({ action: 'unlink', detectionIds: [id2], movement: { type: 'arrival', key: 'a1' } });
          expect(db.read('/movementDetections/aircraftAddresses/icao_abcde0')).toEqual({
            registration: 'HBOLD1', by: { uid: 'x' }, at: 1, detectionId: 'y',
          });

          // The same registration again: the entry is kept as it is.
          await db.ref('/movementDetections/aircraftAddresses/icao_abcde0').set({ registration: 'HBTST1', by: { uid: 'x' }, at: 1, detectionId: 'y' });
          await post({ action: 'link', detectionIds: [id2], movement: { type: 'arrival', key: 'a1' } });
          expect(db.read('/movementDetections/aircraftAddresses/icao_abcde0')).toEqual({ registration: 'HBTST1', by: { uid: 'x' }, at: 1, detectionId: 'y' });
        });

        it('unlink forgets the registration memory that came from the wrong link', async () => {
          await ingestAdsb([
            det('landing', '2026-07-14T11:50:00.000Z', { address: 'abcdef', registration: undefined }),
            det('landing', '2026-07-14T11:55:00.000Z', { address: 'abcde0', registration: undefined }),
          ]);
          const id = adsbId('L', '2026-07-14T11:50:00.000Z', 'abcdef');
          await post({ action: 'link', detectionIds: [id], movement: { type: 'arrival', key: 'a1' } });
          expect(db.read('/movementDetections/aircraftAddresses/icao_abcdef/registration')).toBe('HBTST1');
          // a memory of another address and registration stays
          await db.ref('/movementDetections/aircraftAddresses/icao_abcde0').set({ registration: 'HBOLD1', by: { uid: 'x' }, at: 1, detectionId: 'y' });

          const res = await post({ action: 'unlink', detectionIds: [id], movement: { type: 'arrival', key: 'a1' } });
          expect(res.status).toHaveBeenCalledWith(200);
          expect(db.read('/movementDetections/aircraftAddresses')).toEqual({
            icao_abcde0: { registration: 'HBOLD1', by: { uid: 'x' }, at: 1, detectionId: 'y' },
          });
          expect(day().match.rows[`d_${id}`]).toMatchObject({ kind: 'missing', address: 'abcdef' });
          expect(day().match.rows[`d_${id}`].registration).toBeUndefined();
        });

        describe('with a memory learned by an earlier link', () => {
          const older = { registration: 'HBTST1', by: { uid: 'x' }, at: 1, detectionId: 'older' };
          const memory = () => db.read('/movementDetections/aircraftAddresses/icao_abcdef');
          const unknown = iso => det('landing', iso, { address: 'abcdef', registration: undefined });
          const l1 = adsbId('L', '2026-07-14T12:02:00.000Z', 'abcdef');
          const l2 = adsbId('L', '2026-07-14T16:01:00.000Z', 'abcdef');

          beforeEach(async () => {
            await db.ref('/movementDetections/aircraftAddresses/icao_abcdef').set(older);
            await db.ref('/arrivals/a2').set({ dateTime: '2026-07-14T16:00:00.000Z', immatriculation: 'HB-TST1', landingCount: 1 });
            await db.ref('/arrivals/aX').set({ dateTime: '2026-07-14T12:05:00.000Z', immatriculation: 'HB-OTH1', landingCount: 1 });
            await ingestAdsb([unknown('2026-07-14T12:02:00.000Z'), unknown('2026-07-14T16:01:00.000Z')]);
            expect(day().match.rows.m_arrival_a1).toMatchObject({ kind: 'matched', resolution: 'auto' });
            expect(day().match.rows.m_arrival_a2).toMatchObject({ kind: 'matched', resolution: 'auto' });
          });

          it('unlink keeps it, so the other flight of the address stays matched', async () => {
            const res = await post({ action: 'unlink', detectionIds: [l1] });
            expect(res.status).toHaveBeenCalledWith(200);
            expect(memory()).toEqual(older);
            const { rows } = day().match;
            expect(rows.m_arrival_a2).toMatchObject({ kind: 'matched', resolution: 'auto', registration: 'HBTST1' });
            expect(rows[`d_${l1}`]).toMatchObject({ kind: 'missing', registration: 'HBTST1' });
            expect(rows.n_arrival_a1).toMatchObject({ kind: 'not_detected' });
            expect(Object.keys(rows).filter(id => id.includes(l2))).toEqual([]);
          });

          it('a wrong link replaces it and its unlink restores it', async () => {
            await post({ action: 'unlink', detectionIds: [l1] });
            await post({ action: 'link', detectionIds: [l1], movement: { type: 'arrival', key: 'aX' } });
            expect(memory()).toEqual({ registration: 'HBOTH1', by: { uid: 'admin-uid' }, at: NOW, detectionId: l1, previous: older });

            const res = await post({ action: 'unlink', detectionIds: [l1], movement: { type: 'arrival', key: 'aX' } });
            expect(res.status).toHaveBeenCalledWith(200);
            expect(memory()).toEqual(older);
            expect(day().match.rows.m_arrival_a2).toMatchObject({ kind: 'matched', registration: 'HBTST1' });
            expect(day().match.rows[`d_${l1}`]).toMatchObject({ kind: 'missing', registration: 'HBTST1' });
          });

          it('close with wrong_aircraft forgets it, other reasons keep it', async () => {
            await post({ action: 'unlink', detectionIds: [l1] });
            await post({ action: 'close', detectionIds: [l1], resolution: 'false_alarm', reason: 'duplicate' });
            expect(memory()).toEqual(older);
            await post({ action: 'reopen', detectionIds: [l1] });

            const res = await post({ action: 'close', detectionIds: [l1], resolution: 'false_alarm', reason: 'wrong_aircraft' });
            expect(res.status).toHaveBeenCalledWith(200);
            expect(memory()).toBe(null);
            expect(day().match.rows[`d_${l2}`]).toMatchObject({ kind: 'missing', address: 'abcdef' });
            expect(day().match.rows[`d_${l2}`].registration).toBeUndefined();
          });

          it('close with wrong_aircraft keeps it when a member has its own registration', async () => {
            await ingestAdsb([
              unknown('2026-07-14T12:02:00.000Z'), unknown('2026-07-14T16:01:00.000Z'),
              det('landing', '2026-07-14T16:00:00.000Z', { registration: 'HBXYZ' }),
            ]);
            await post({ action: 'close', detectionIds: [adsbId('L', '2026-07-14T16:00:00.000Z')], resolution: 'false_alarm', reason: 'wrong_aircraft' });
            expect(memory()).toEqual(older);
          });
        });

        it('does not store a registration memory for a detection with registration', async () => {
          await ingestAdsb([det('landing', '2026-07-14T13:00:00.000Z', { registration: 'HBXYZ' })]);
          await post({ action: 'link', detectionIds: [adsbId('L', '2026-07-14T13:00:00.000Z')], movement: { type: 'arrival', key: 'a1' } });
          expect(db.read('/movementDetections/aircraftAddresses')).toBe(null);
        });

        it.each([
          ['an incompatible movement type', { type: 'arrival', key: 'a1' }, 'a takeoff cannot be linked to a arrival'],
          ['a movement of another date', { type: 'departure', key: 'dOther' }, 'movement is not on 2026-07-14'],
          ['a missing movement', { type: 'departure', key: 'gone' }, 'movement not found'],
          ['an anonymized movement', { type: 'departure', key: 'dAnon' }, 'movement not found'],
        ])('rejects a link to %s', async (name, movement, message) => {
          await ingestAdsb([det('takeoff', '2026-07-14T16:00:00.000Z')]);
          const res = await post({ action: 'link', detectionIds: [adsbId('T', '2026-07-14T16:00:00.000Z')], movement });
          expect(res.status).toHaveBeenCalledWith(400);
          expect(sent(res)).toEqual({ error: 'invalid_request', field: 'movement', message });
        });

        it('records: the row is matched with resolution recorded', async () => {
          await ingestAdsb([det('takeoff', '2026-07-14T16:00:00.000Z')]);
          const id = adsbId('T', '2026-07-14T16:00:00.000Z');
          await db.ref('/departures/dNew').set(departure('2026-07-14T16:02:00.000Z'));
          const res = await post({ action: 'recorded', detectionIds: [id], movement: { type: 'departure', key: 'dNew' } });
          expect(res.status).toHaveBeenCalledWith(200);
          expect(day().detections[id].review).toMatchObject({ status: 'done', resolution: 'recorded' });
          expect(day().match.rows.m_departure_dNew).toMatchObject({ kind: 'matched', resolution: 'recorded' });
        });

        it('accepts recorded for a row the trigger already auto-matched to the same movement', async () => {
          await ingestAdsb([det('takeoff', '2026-07-14T08:00:00.000Z')]);
          const id = adsbId('T', '2026-07-14T08:00:00.000Z');
          expect(day().match.rows.m_departure_d1.resolution).toBe('auto');
          const res = await post({ action: 'recorded', detectionIds: [id], movement: { type: 'departure', key: 'd1' } });
          expect(res.status).toHaveBeenCalledWith(200);
          expect(day().detections[id].link).toMatchObject({ type: 'departure', key: 'd1' });
          expect(day().detections[id].review).toMatchObject({ status: 'done', resolution: 'recorded' });
          expect(day().match.rows.m_departure_d1.resolution).toBe('recorded');
        });

        it('rejects recorded for a row matched to another movement', async () => {
          await ingestAdsb([det('takeoff', '2026-07-14T08:00:00.000Z')]);
          await db.ref('/departures/d2').set(departure('2026-07-14T09:00:00.000Z'));
          const res = await post({
            action: 'recorded', detectionIds: [adsbId('T', '2026-07-14T08:00:00.000Z')], movement: { type: 'departure', key: 'd2' },
          });
          expect(res.status).toHaveBeenCalledWith(409);
          expect(sent(res).error).toBe('invalid_transition');
        });

        it('unlinks an auto match: unlinked is written and the row becomes missing', async () => {
          await ingestAdsb([det('takeoff', '2026-07-14T08:00:00.000Z')]);
          const id = adsbId('T', '2026-07-14T08:00:00.000Z');
          const res = await post({ action: 'unlink', detectionIds: [id], note: 'falsches Flugzeug' });
          expect(res.status).toHaveBeenCalledWith(200);
          expect(day().detections[id].unlinked).toEqual({ departures_d1: { by: { uid: 'admin-uid', email: 'admin@example.ch' }, at: NOW } });
          expect(day().match.rows.m_departure_d1).toBeUndefined();
          expect(day().match.rows[`d_${id}`]).toMatchObject({ kind: 'missing', status: 'open', note: 'falsches Flugzeug' });
          expect(day().match.rows.n_departure_d1).toBeDefined();
        });

        it('manual link, then unlink: the link is removed and the row stays missing', async () => {
          await ingestAdsb([det('takeoff', '2026-07-14T16:00:00.000Z')]);
          const id = adsbId('T', '2026-07-14T16:00:00.000Z');
          await post({ action: 'link', detectionIds: [id], movement: { type: 'departure', key: 'd1' } });
          expect(day().match.rows.m_departure_d1.resolution).toBe('linked');
          await post({ action: 'unlink', detectionIds: [id], movement: { type: 'departure', key: 'd1' } });
          expect(day().detections[id].link).toBeUndefined();
          expect(day().detections[id].unlinked.departures_d1).toBeDefined();
          expect(day().match.rows.m_departure_d1).toBeUndefined();
          expect(day().match.rows[`d_${id}`]).toMatchObject({ kind: 'missing', status: 'open' });
          expect(day().match.rows[`d_${id}`].linkLost).toBeUndefined();

          // Link again: the unlink entry of that movement is removed.
          await post({ action: 'link', detectionIds: [id], movement: { type: 'departure', key: 'd1' } });
          expect(day().detections[id].unlinked).toBeUndefined();
          expect(day().match.rows.m_departure_d1).toBeDefined();
        });

        it('rejects unlink for rows that are not matched and for tow plane rows', async () => {
          await ingestAdsb([det('takeoff', '2026-07-14T16:00:00.000Z')]);
          let res = await post({ action: 'unlink', detectionIds: [adsbId('T', '2026-07-14T16:00:00.000Z')] });
          expect(res.status).toHaveBeenCalledWith(409);

          await db.ref('/arrivals/aTow').set({ dateTime: '2026-07-14T16:00:00.000Z', immatriculation: 'HB-TOW1', arrivalRoute: 'circuits', landingCount: 1 });
          clock = NOW_OGN;
          await put(jobReq(), { date: DATE, source: 'ogn' }, ognBody([
            ognDet('landing', '2026-07-14T15:00:00.000Z', { address: 'dd2001', registration: 'HBTOW1', towing: true }),
          ]));
          expect(day().match.rows.t_HBTOW1.kind).toBe('matched');
          res = await post({ action: 'unlink', detectionIds: [`ogn_flarm_dd2001_L_${minuteId('2026-07-14T15:00:00.000Z')}`] });
          expect(res.status).toHaveBeenCalledWith(400);
          expect(sent(res)).toEqual({ error: 'invalid_request', field: 'movement', message: 'unlink is not available for tow plane rows' });
        });

        describe('tow plane rows', () => {
          const tow = (kind, hhmm) => ognDet(kind, `2026-07-14T${hhmm}:00.000Z`, { address: 'dd2001', registration: 'HBTOW1', towing: true });
          const ingestTow = async () => {
            clock = NOW_OGN;
            await put(jobReq(), { date: DATE, source: 'ogn' }, ognBody([
              tow('takeoff', '09:00'), tow('landing', '09:10'),
              tow('takeoff', '09:20'), tow('landing', '09:30'),
              tow('takeoff', '09:40'), tow('landing', '09:50'),
            ]));
          };
          const towIds = () => Object.keys(day().match.rows.t_HBTOW1.detectionIds);
          const towArrival = (landingCount, extra = {}) => ({
            dateTime: '2026-07-14T09:50:00.000Z', immatriculation: 'HB-TOW1', arrivalRoute: 'circuits', flightType: 'aerotow', landingCount, ...extra,
          });
          const noLinks = () => towIds().forEach(id => {
            expect(day().detections[id].link).toBeUndefined();
            expect(day().detections[id].review).toBeUndefined();
          });

          it('accepts recorded after Erfassen on a missing tow row, before and after the trigger', async () => {
            await ingestTow();
            expect(day().match.rows.t_HBTOW1).toMatchObject({ kind: 'missing', status: 'open', prefill: { movementType: 'arrival' } });
            const ids = towIds();
            // saved from the prefill; the trigger has not recomputed yet
            await db.ref('/arrivals/aTow').set(towArrival(3));
            let res = await post({ action: 'recorded', detectionIds: ids, movement: { type: 'arrival', key: 'aTow' } });
            expect(res.status).toHaveBeenCalledWith(200);
            expect(day().match.rows.t_HBTOW1).toMatchObject({ kind: 'matched', status: 'matched' });
            noLinks();

            // the trigger ran first: the row is matched already
            res = await post({ action: 'recorded', detectionIds: ids, movement: { type: 'arrival', key: 'aTow' } });
            expect(res.status).toHaveBeenCalledWith(200);
            noLinks();
          });

          it('accepts a link of a count_differs tow row without linking its groups', async () => {
            await db.ref('/arrivals/aTow').set(towArrival(1));
            await ingestTow();
            expect(day().match.rows.t_HBTOW1).toMatchObject({ kind: 'count_differs', status: 'open' });
            const res = await post({ action: 'link', detectionIds: towIds(), movement: { type: 'arrival', key: 'aTow' } });
            expect(res.status).toHaveBeenCalledWith(200);
            expect(day().match.rows.t_HBTOW1).toMatchObject({ kind: 'count_differs', status: 'open' });
            expect(day().match.rows.t_HBTOW1.linkLost).toBeUndefined();
            noLinks();
          });

          it('rejects a movement of another registration', async () => {
            await ingestTow();
            const res = await post({ action: 'recorded', detectionIds: towIds(), movement: { type: 'arrival', key: 'a1' } });
            expect(res.status).toHaveBeenCalledWith(400);
            expect(sent(res)).toEqual({
              error: 'invalid_request', field: 'movement', message: 'a tow plane row can only be resolved with a movement of HBTOW1',
            });
            noLinks();
          });
        });

        it.each([
          ['an arrival', 'arrival', 'aG'],
          ['a departure', 'departure', 'dG'],
        ])('records a touch-and-go seen by both sources as %s', async (name, type, key) => {
          await ingestAdsb([det('touch_and_go', '2026-07-14T10:00:00.000Z')]);
          clock = NOW_OGN;
          await put(jobReq(), { date: DATE, source: 'ogn' }, ognBody([
            ognDet('landing', '2026-07-14T09:59:40.000Z'),
            ognDet('takeoff', '2026-07-14T10:00:30.000Z'),
          ]));
          const adsb = adsbId('G', '2026-07-14T10:00:00.000Z');
          expect(Object.keys(day().match.groups[adsb].detectionIds)).toHaveLength(3);
          expect(day().match.rows[`d_${adsb}`]).toMatchObject({ kind: 'missing', prefill: { movementType: 'arrival' } });
          await db.ref(`/${type}s/${key}`).set(departure('2026-07-14T10:00:00.000Z'));
          const res = await post({ action: 'recorded', detectionIds: [adsb], movement: { type, key } });
          expect(res.status).toHaveBeenCalledWith(200);
          expect(sent(res).detectionIds).toHaveLength(3);
          expect(day().match.rows[`m_${type}_${key}`]).toMatchObject({ kind: 'matched', resolution: 'recorded' });
          expect(day().match.rows[`d_${adsb}`]).toBeUndefined();
        });

        it('answers detections_changed when a re-ingest renames the detection meanwhile, leaving no partial node', async () => {
          const before = '2026-07-14T08:00:59.000Z';
          const after = '2026-07-14T08:01:01.000Z';
          await ingestAdsb([det('landing', before)]);
          const oldId = adsbId('L', before);
          const newId = adsbId('L', after);
          expect(oldId).not.toBe(newId);
          const realRef = db.ref;
          let raced = false;
          db.ref = path => {
            const ref = realRef(path);
            if (raced || !String(path).endsWith('/match')) {
              return ref;
            }
            return {
              ...ref,
              once: async event => {
                const snapshot = await ref.once(event);
                raced = true;
                await ingestAdsb([det('landing', after)]); // runs between the action's read and write
                return snapshot;
              },
            };
          };
          const res = await post({ action: 'close', detectionIds: [oldId], resolution: 'false_alarm', reason: 'no_movement' });
          db.ref = realRef;
          expect(raced).toBe(true);
          expect(res.status).toHaveBeenCalledWith(409);
          expect(sent(res).error).toBe('detections_changed');
          expect(Object.keys(day().detections)).toEqual([newId]);
          expect(day().detections[newId].review).toBeUndefined();
          expect(day().match.rows[`d_${newId}`].status).toBe('open');
        });

        it('stores {uid} only for an admin token without email and actions without note', async () => {
          await ingestAdsb([det('takeoff', '2026-07-14T16:00:00.000Z')]);
          const id = adsbId('T', '2026-07-14T16:00:00.000Z');
          const noEmail = { fbUserId: 'admin-uid' };
          let res = await post({ action: 'contact', detectionIds: [id] }, noEmail);
          expect(res.status).toHaveBeenCalledWith(200);
          res = await post({ action: 'link', detectionIds: [id], movement: { type: 'departure', key: 'd1' } }, noEmail);
          expect(res.status).toHaveBeenCalledWith(200);
          const stored = day().detections[id];
          expect(stored.review.updatedBy).toEqual({ uid: 'admin-uid' });
          expect(stored.link.by).toEqual({ uid: 'admin-uid' });
          Object.values(stored.review.history).forEach(entry => {
            expect(entry.by).toEqual({ uid: 'admin-uid' });
            expect(entry.note).toBeUndefined();
          });
          expect(day().match.rows.m_departure_d1.reviewedBy).toEqual({ uid: 'admin-uid' });
        });

        it('answers 500 on a database error', async () => {
          await ingestAdsb([det('takeoff', '2026-07-14T16:00:00.000Z')]);
          db.hooks.beforeWrite = () => {
            throw new Error('database unavailable');
          };
          const res = await post({ action: 'contact', detectionIds: [adsbId('T', '2026-07-14T16:00:00.000Z')] });
          expect(res.status).toHaveBeenCalledWith(500);
          expect(sent(res)).toEqual({ error: 'internal_error' });
        });
      });
    });
  });
});
