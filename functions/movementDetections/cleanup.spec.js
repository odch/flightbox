/** @jest-environment node */
'use strict';

let mockScheduled = null;

jest.mock('firebase-functions/v2/scheduler', () => ({
  onSchedule: jest.fn((opts, handler) => {
    mockScheduled = { opts, handler };
    return handler;
  }),
}));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));
jest.mock('firebase-functions/logger', () => ({ info: jest.fn(), error: jest.fn() }));
jest.mock('../projectConfig', () => ({ loadProjectConfig: jest.fn() }));

const { getDatabase } = require('firebase-admin/database');
const { loadProjectConfig } = require('../projectConfig');
const { cleanupPlan, ognPurgeIds, runCleanup, scheduledCleanupMovementDetections } = require('./cleanup');
const { createFakeDb } = require('./testing/fakeDb');
const { projectConfig, DISABLED_CONFIG } = require('./testing/fixtures');
const { addDays } = require('./model');

const TODAY = '2026-11-09';
const NOW = Date.parse('2026-11-09T02:45:00.000Z'); // 03:45 local

const plan = extra => cleanupPlan({ today: TODAY, retentionDays: 90, ognRetentionDays: 7, ...extra });

const ognDetection = (extra = {}) => ({
  source: 'ogn', kind: 'landing', time: '2026-11-01T12:00:00.000Z', address: 'dd0001', addressType: 'flarm',
  registration: 'HBXYZ', category: 'powered', ...extra,
});
const adsbDetection = (extra = {}) => ({
  source: 'adsb', kind: 'takeoff', time: '2026-11-01T10:00:00.000Z', address: '4b0001', addressType: 'icao',
  registration: 'HBXYZ', category: 'unknown', ...extra,
});
const sources = date => ({
  adsb: { ingestedAt: 1, coverage: { startAt: `${date}T00:00:00.000Z`, endAt: `${date}T22:59:59.999Z` } },
  ogn: { ingestedAt: 1, coverage: { startAt: `${addDays(date, -1)}T23:00:00.000Z`, endAt: `${date}T21:07:00.000Z` } },
});

describe('functions', () => {
  describe('movementDetections/cleanup', () => {
    describe('cleanupPlan', () => {
      it('keeps today - 89 and deletes today - 90 with retentionDays 90', () => {
        const result = plan({ dayKeys: [addDays(TODAY, -89), addDays(TODAY, -90), addDays(TODAY, -91)] });
        expect(result.cutoff).toBe('2026-08-11');
        expect(result.deleteDays).toEqual([addDays(TODAY, -91), addDays(TODAY, -90)]);
      });

      it('purges OGN from today - 7 and keeps today - 6 with ognRetentionDays 7', () => {
        const result = plan({ ognDayKeys: [addDays(TODAY, -6), addDays(TODAY, -7), addDays(TODAY, -30), addDays(TODAY, -95)] });
        expect(result.purgeOgn).toEqual([addDays(TODAY, -30), addDays(TODAY, -7)]);
        expect(result.deleteDays).toEqual([addDays(TODAY, -95)]);
      });

      it('shortens the retention to movementRetentionDays', () => {
        expect(plan({ movementRetentionDays: 30 }).cutoff).toBe(addDays(TODAY, -30));
        expect(plan({ movementRetentionDays: 365 }).cutoff).toBe(addDays(TODAY, -90));
      });

      it.each([[null], [0], [-5], [12.5], ['30'], [undefined]])('ignores movementRetentionDays %p', value => {
        expect(plan({ movementRetentionDays: value }).cutoff).toBe(addDays(TODAY, -90));
      });

      it('does plain date arithmetic across DST and month ends', () => {
        expect(cleanupPlan({ today: '2026-03-30', retentionDays: 1, ognRetentionDays: 1 }).cutoff).toBe('2026-03-29');
        expect(cleanupPlan({ today: '2026-10-26', retentionDays: 1, ognRetentionDays: 1 }).cutoff).toBe('2026-10-25');
        expect(cleanupPlan({ today: '2027-01-01', retentionDays: 90, ognRetentionDays: 7 }).cutoff).toBe('2026-10-03');
      });
    });

    describe('ognPurgeIds', () => {
      it('keeps OGN detections in clarification and ignores ADS-B', () => {
        expect(ognPurgeIds({
          a: ognDetection(),
          b: ognDetection({ review: { status: 'in_clarification' } }),
          c: ognDetection({ review: { status: 'done' } }),
          d: adsbDetection({ review: { status: 'in_clarification' } }),
        })).toEqual({ purge: ['a', 'c'], keep: ['b'] });
        expect(ognPurgeIds(null)).toEqual({ purge: [], keep: [] });
      });
    });

    describe('runCleanup', () => {
      const oldDay = addDays(TODAY, -91);
      const ognDay = addDays(TODAY, -8);
      const freshDay = addDays(TODAY, -2);

      function makeDb(extra = {}) {
        return createFakeDb({
          departures: { d1: { dateTime: `${ognDay}T10:05:00.000Z`, immatriculation: 'HB-XYZ' } },
          movementDetections: {
            days: {
              [oldDay]: { sources: sources(oldDay), detections: { a: adsbDetection() } },
              [ognDay]: {
                sources: sources(ognDay),
                detections: {
                  adsb_icao_4b0001_T_1: adsbDetection({ time: `${ognDay}T10:00:00.000Z` }),
                  ogn_flarm_dd0001_L_1: ognDetection({ time: `${ognDay}T12:00:00.000Z` }),
                  ogn_flarm_dd0001_T_2: ognDetection({ kind: 'takeoff', time: `${ognDay}T13:00:00.000Z` }),
                },
                match: { rows: { stale: { kind: 'missing', registration: 'HBXYZ' } }, computedAt: 1 },
              },
              [freshDay]: { sources: sources(freshDay), detections: { o: ognDetection({ time: `${freshDay}T12:00:00.000Z` }) } },
            },
            ognDays: { [oldDay]: true, [ognDay]: true, [freshDay]: true },
            aircraftAddresses: {
              flarm_dd0001: { registration: 'HBXYZ', by: { uid: 'u' }, at: NOW - 91 * 86400000, detectionId: 'x' },
              flarm_dd0002: { registration: 'HBTST1', by: { uid: 'u' }, at: NOW - 89 * 86400000, detectionId: 'y' },
            },
          },
          ...extra,
        });
      }

      it('deletes old days, purges OGN detections, recomputes and cleans the address memory', async () => {
        const db = makeDb();
        const result = await runCleanup(db, projectConfig(), NOW);

        expect(result.deletedDays).toEqual([oldDay]);
        expect(db.read(`/movementDetections/days/${oldDay}`)).toBe(null);
        expect(Object.keys(db.read('/movementDetections/ognDays'))).toEqual([freshDay]);

        const purgedDay = db.read(`/movementDetections/days/${ognDay}`);
        expect(Object.keys(purgedDay.detections)).toEqual(['adsb_icao_4b0001_T_1']);
        expect(purgedDay.sources.ogn.purgedAt).toBe(NOW);
        expect(purgedDay.match.rows.stale).toBeUndefined();
        expect(purgedDay.match.computedAt).toBe(NOW);
        expect(purgedDay.match.rows.m_departure_d1).toBeDefined();

        const purgeUpdate = db.log.writes.find(write => write.path === `/movementDetections/days/${ognDay}` && write.type === 'update');
        expect(purgeUpdate.value).toEqual({
          'sources/ogn/purgedAt': NOW,
          match: null,
          'detections/ogn_flarm_dd0001_L_1': null,
          'detections/ogn_flarm_dd0001_T_2': null,
        });

        expect(db.read(`/movementDetections/days/${freshDay}/detections/o`)).not.toBe(null);
        expect(Object.keys(db.read('/movementDetections/aircraftAddresses'))).toEqual(['flarm_dd0002']);
        expect(db.log.queries).toEqual(expect.arrayContaining([
          { path: '/movementDetections/days', orderBy: 'key', endAt: addDays(TODAY, -90) },
          { path: `/movementDetections/days/${ognDay}/detections`, orderBy: 'source', equalTo: 'ogn' },
          { path: '/movementDetections/aircraftAddresses', orderBy: 'at', endAt: NOW - 90 * 86400000 },
        ]));
      });

      it('keeps an OGN detection in clarification and visits the day again until it is closed', async () => {
        const db = makeDb();
        await db.ref(`/movementDetections/days/${ognDay}/detections/ogn_flarm_dd0001_L_1/review`).set({ status: 'in_clarification', updatedAt: 1, updatedBy: { uid: 'u' } });
        await runCleanup(db, projectConfig(), NOW);
        expect(Object.keys(db.read(`/movementDetections/days/${ognDay}/detections`)).sort())
          .toEqual(['adsb_icao_4b0001_T_1', 'ogn_flarm_dd0001_L_1']);
        expect(db.read(`/movementDetections/ognDays/${ognDay}`)).toBe(true);

        await db.ref(`/movementDetections/days/${ognDay}/detections/ogn_flarm_dd0001_L_1/review/status`).set('done');
        await runCleanup(db, projectConfig(), NOW + 86400000);
        expect(Object.keys(db.read(`/movementDetections/days/${ognDay}/detections`))).toEqual(['adsb_icao_4b0001_T_1']);
        expect(db.read(`/movementDetections/ognDays/${ognDay}`)).toBe(null);
      });

      it('keeps a tow plane day matched after the purge', async () => {
        const { recomputeDay } = require('./recompute');
        const detections = {};
        ['08', '10', '12', '14'].forEach((hh, i) => {
          [['takeoff', 'T', '00'], ['landing', 'L', '12']].forEach(([kind, letter, mm]) => {
            const time = `${ognDay}T${hh}:${mm}:00.000Z`;
            detections[`adsb_icao_4b0009_${letter}_${i}`] = adsbDetection({ kind, time, address: '4b0009', registration: 'HBTOW' });
            detections[`ogn_flarm_dd0009_${letter}_${i}`] = ognDetection({
              kind, time: `${ognDay}T${hh}:${mm}:20.000Z`, address: 'dd0009', registration: 'HBTOW', towing: true,
            });
          });
        });
        const db = createFakeDb({
          arrivals: { aT: { dateTime: `${ognDay}T14:12:00.000Z`, immatriculation: 'HB-TOW', arrivalRoute: 'circuits', landingCount: 4 } },
          movementDetections: { days: { [ognDay]: { sources: sources(ognDay), detections } }, ognDays: { [ognDay]: true } },
        });
        await recomputeDay(db, ognDay, projectConfig(), { now: NOW - 1000 });
        expect(Object.keys(db.read(`/movementDetections/days/${ognDay}/match/rows`))).toEqual(['t_HBTOW']);

        await runCleanup(db, projectConfig(), NOW);
        const day = db.read(`/movementDetections/days/${ognDay}`);
        expect(Object.keys(day.detections).every(id => id.startsWith('adsb_'))).toBe(true);
        expect(day.sources.ogn.retained).toEqual(Object.fromEntries(Object.keys(day.detections)
          .map(id => [id, { towing: true, category: 'powered' }])));
        expect(Object.keys(day.match.rows)).toEqual(['t_HBTOW']);
        expect(day.match.rows.t_HBTOW.kind).toBe('matched');
        expect(day.match.summary).toMatchObject({ missing: 0, open: 0 });
      });

      it('deletes days after the shorter movement retention', async () => {
        const db = makeDb({ settings: { movementRetentionDays: 7 } });
        const result = await runCleanup(db, projectConfig(), NOW);
        expect(result.deletedDays).toEqual([oldDay, ognDay]);
        expect(db.read(`/movementDetections/days/${ognDay}`)).toBe(null);
        expect(db.read(`/movementDetections/days/${freshDay}`)).not.toBe(null);
      });

      it('does nothing when the feature is disabled', async () => {
        const db = makeDb();
        expect(await runCleanup(db, DISABLED_CONFIG, NOW)).toBe(null);
        expect(db.log.reads).toEqual([]);
        expect(db.log.queries).toEqual([]);
        expect(db.log.writes).toEqual([]);
      });
    });

    describe('scheduledCleanupMovementDetections', () => {
      it('runs daily at 03:45 Zurich time, guarded by the project config', async () => {
        expect(mockScheduled.opts).toEqual({ region: 'europe-west1', schedule: '45 3 * * *', timeZone: 'Europe/Zurich' });
        expect(scheduledCleanupMovementDetections).toBe(mockScheduled.handler);
        const db = createFakeDb();
        getDatabase.mockReturnValue(db);
        loadProjectConfig.mockReturnValue(DISABLED_CONFIG);
        await scheduledCleanupMovementDetections();
        expect(db.log.reads).toEqual([]);
        loadProjectConfig.mockReturnValue(projectConfig());
        await scheduledCleanupMovementDetections();
        expect(db.log.reads).toEqual(['/settings/movementRetentionDays', '/movementDetections/ognDays']);
      });
    });
  });
});
