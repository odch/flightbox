/** @jest-environment node */
'use strict';

const mockCaptured = {};

jest.mock('firebase-functions/v2/database', () => ({
  onValueWritten: jest.fn((opts, handler) => {
    mockCaptured[opts.ref] = { opts, handler };
    return handler;
  }),
}));
jest.mock('firebase-functions/params', () => ({
  defineString: jest.fn((name, opts) => ({ name, ...(opts || {}) })),
}));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));
jest.mock('../projectConfig', () => ({ loadProjectConfig: jest.fn() }));

const { getDatabase } = require('firebase-admin/database');
const { loadProjectConfig } = require('../projectConfig');
const triggers = require('./triggers');
const { handleMovementWrite, isRelevantChange, affectedDates } = triggers;
const { createFakeDb } = require('./testing/fakeDb');
const { projectConfig, DISABLED_CONFIG } = require('./testing/fixtures');

const NOW = Date.parse('2026-07-15T06:00:00.000Z');

const snap = value => ({ exists: () => value !== null, val: () => value });
const change = (before, after) => ({ before: snap(before), after: snap(after) });

const movement = (extra = {}) => ({
  dateTime: '2026-07-14T08:05:00.000Z',
  immatriculation: 'HB-XYZ',
  runway: '30',
  departureRoute: 'W',
  email: 'pilot@example.ch',
  ...extra,
});

const sources = { adsb: { ingestedAt: 1, coverage: { startAt: '2026-07-14T00:00:00.000Z', endAt: '2026-07-14T21:59:59.999Z' } } };

function makeDb(extra = {}) {
  return createFakeDb({
    departures: { d1: movement() },
    movementDetections: {
      days: {
        '2026-07-14': {
          sources,
          detections: {
            adsb_icao_4b0001_T_29733600: {
              source: 'adsb', kind: 'takeoff', time: '2026-07-14T08:00:00.000Z', address: '4b0001', addressType: 'icao',
              registration: 'HBXYZ', category: 'unknown',
            },
          },
        },
        '2026-07-15': { sources },
      },
    },
    ...extra,
  });
}

const options = db => ({ db, loadConfig: () => projectConfig(), now: () => NOW });
const recomputed = db => db.log.writes.filter(write => write.path.endsWith('/match')).map(write => write.path);

describe('functions', () => {
  describe('movementDetections/triggers', () => {
    it('registers the departure and arrival write triggers with the RTDB params', () => {
      expect(Object.keys(mockCaptured).sort()).toEqual(['/arrivals/{movementId}', '/departures/{movementId}']);
      expect(mockCaptured['/departures/{movementId}'].opts).toEqual({
        region: '{{ params.RTDB_REGION }}', instance: '{{ params.RTDB_INSTANCE }}', ref: '/departures/{movementId}',
      });
    });

    it('calls the handler with the event data through the exports', async () => {
      const db = makeDb();
      getDatabase.mockReturnValue(db);
      loadProjectConfig.mockReturnValue(projectConfig());
      await triggers.movementDetectionsOnArrivalWrite({ data: change(null, { dateTime: '2026-07-14T12:00:00.000Z', immatriculation: 'HB-TST1' }) });
      expect(recomputed(db)).toEqual(['/movementDetections/days/2026-07-14/match']);
    });

    describe('isRelevantChange', () => {
      it.each([
        ['feeTotalGross', false],
        ['locationName', false],
        ['paymentMethod', false],
        ['dateTime', true],
        ['immatriculation', true],
        ['runway', true],
        ['landingCount', true],
        ['anonymized', true],
      ])('%s -> %s', (field, relevant) => {
        expect(isRelevantChange(movement(), { ...movement(), [field]: 'changed' })).toBe(relevant);
      });

      it('treats create and delete as relevant', () => {
        expect(isRelevantChange(null, movement())).toBe(true);
        expect(isRelevantChange(movement(), null)).toBe(true);
      });
    });

    describe('affectedDates', () => {
      it('returns the local dates before and after, once each', () => {
        expect(affectedDates(movement(), movement({ dateTime: '2026-07-14T22:30:00.000Z' }))).toEqual(['2026-07-14', '2026-07-15']);
        expect(affectedDates(movement(), movement())).toEqual(['2026-07-14']);
        expect(affectedDates(null, movement({ dateTime: 'invalid' }))).toEqual([]);
      });
    });

    describe('handleMovementWrite', () => {
      it('recomputes the day of a created movement', async () => {
        const db = makeDb();
        await handleMovementWrite(change(null, movement()), 'departure', options(db));
        expect(recomputed(db)).toEqual(['/movementDetections/days/2026-07-14/match']);
        expect(db.read('/movementDetections/days/2026-07-14/match/rows/m_departure_d1')).not.toBe(null);
      });

      it('recomputes the day of a deleted movement', async () => {
        const db = makeDb();
        await handleMovementWrite(change(movement(), null), 'departure', options(db));
        expect(recomputed(db)).toEqual(['/movementDetections/days/2026-07-14/match']);
      });

      it('recomputes on a relevant update and ignores write-backs of other triggers', async () => {
        const db = makeDb();
        await handleMovementWrite(change(movement(), movement({ feeTotalGross: 20, locationName: 'Bad Ragaz' })), 'departure', options(db));
        expect(db.log.reads).toEqual([]);
        expect(db.log.writes).toEqual([]);
        await handleMovementWrite(change(movement(), movement({ runway: '12' })), 'departure', options(db));
        expect(recomputed(db)).toEqual(['/movementDetections/days/2026-07-14/match']);
      });

      it('recomputes both dates when the date changes', async () => {
        const db = makeDb();
        await handleMovementWrite(change(movement(), movement({ dateTime: '2026-07-15T08:00:00.000Z' })), 'departure', options(db));
        expect(recomputed(db)).toEqual([
          '/movementDetections/days/2026-07-14/match',
          '/movementDetections/days/2026-07-15/match',
        ]);
      });

      it('never creates a day without sources', async () => {
        const db = makeDb();
        await handleMovementWrite(change(null, movement({ dateTime: '2026-07-10T08:00:00.000Z' })), 'departure', options(db));
        expect(db.log.writes).toEqual([]);
        expect(db.read('/movementDetections/days/2026-07-10')).toBe(null);
      });

      it('reads nothing when the feature is disabled', async () => {
        const db = makeDb();
        await handleMovementWrite(change(null, movement()), 'departure', { db, loadConfig: () => DISABLED_CONFIG, now: () => NOW });
        expect(db.log.reads).toEqual([]);
        expect(db.log.queries).toEqual([]);
        expect(db.log.writes).toEqual([]);
      });

      it('does not recompute on anonymization', async () => {
        const db = makeDb();
        const anonymized = { ...movement(), immatriculation: null, email: null, anonymized: true };
        delete anonymized.immatriculation;
        delete anonymized.email;
        await handleMovementWrite(change(movement(), anonymized), 'departure', options(db));
        expect(db.log.reads).toEqual([]);
        expect(db.log.writes).toEqual([]);
      });
    });
  });
});
