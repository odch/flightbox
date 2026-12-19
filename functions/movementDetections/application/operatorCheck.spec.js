/** @jest-environment node */
'use strict';

const {
  readDay, readDayVersion, readRow, listPilotHints, listLinkCandidates, authorizeOperatorAction,
} = require('./operatorCheck');
const { dayWindowOf } = require('../domain/linkCandidates');

// Synthetic data only.
const DATE = '2026-07-14';
const ID = 'adsb_icao_4b0001_T_29000000';

const actor = overrides => ({
  uid: 'admin-uid', email: 'admin@example.com', emailVerified: true,
  isAdmin: true, isGuest: false, isKiosk: false, ...overrides,
});

const ROW = {
  kind: 'missing', status: 'open', sortTime: '2026-07-14T08:05:00.000Z', localTime: '10:05',
  detectionIds: { [ID]: true },
  review: { status: 'open', history: { '1_0': { action: 'contact' } } },
  prefill: { movementType: 'departure', date: DATE, time: '10:05', immatriculation: 'HBXYZ' },
};
const SUMMARY = {
  detected: 1, matched: 0, missing: 1, notExpected: 0, notDetected: 0, superseded: 0,
  open: 1, inClarification: 0, done: 0, coverage: { recorded: 0, withDetection: 0 },
};
const STORED_MATCH = {
  rows: { d_x: ROW }, summary: SUMMARY, groups: { g1: { kind: 'takeoff' } },
  movements: { departures_d1: { state: 'matched' } }, computedAt: 1, seq: 42,
};
const STORED_SOURCES = { adsb: { count: 1, ingestedAt: 5, ingestedBy: { job: 'movement-detection' } } };

// Fake ports; `calls` records every port call in order.
function ports({ flag = true, match = STORED_MATCH, sources = STORED_SOURCES, seq = 42, row = ROW,
  recent = {}, ofDay = {} } = {}) {
  const calls = [];
  const record = (name, value) => jest.fn(async (...args) => {
    calls.push([name, ...args]);
    return typeof value === 'function' ? value(...args) : value;
  });
  return {
    calls,
    enabled: true,
    operatorFlags: { loadVisibleFlag: record('loadVisibleFlag', flag) },
    dayStore: {
      loadMatch: record('loadMatch', match),
      loadSources: record('loadSources', sources),
      loadSeq: record('loadSeq', seq),
      loadRow: record('loadRow', row),
    },
    movementStore: {
      loadRecentByRegistration: record('loadRecentByRegistration', type => recent[type] || []),
      loadMovementsOfDay: record('loadMovementsOfDay', type => ofDay[type] || []),
    },
  };
}

// Every use case of the reads with its input.
const READS = [
  ['readDay', readDay, { date: DATE }],
  ['readDayVersion', readDayVersion, { date: DATE }],
  ['readRow', readRow, { date: DATE, rowId: 'd_x' }],
  ['listPilotHints', listPilotHints, { registration: 'HBXYZ' }],
  ['listLinkCandidates', listLinkCandidates, { date: DATE }],
];

describe('functions', () => {
  describe('movementDetections/application/operatorCheck', () => {
    describe.each(READS)('%s: the gate', (name, useCase, input) => {
      it('answers not-found without any port call where detection is not configured', async () => {
        const p = ports();
        expect(await useCase({ actor: actor(), ...input }, { ...p, enabled: false }))
          .toEqual({ ok: false, code: 'not-found', reason: 'not-found' });
        expect(p.calls).toEqual([]);
      });

      // The configuration is checked before the caller: without it nothing
      // of the operator check exists, whoever asks.
      it.each([
        ['a pilot', actor({ uid: 'pilot-uid', isAdmin: false })],
        ['the guest listed in /admins', actor({ uid: 'guest', email: null, isGuest: true })],
      ])('answers not-found to %s too where detection is not configured', async (label, caller) => {
        const p = ports();
        expect(await useCase({ actor: caller, ...input }, { ...p, enabled: false }))
          .toEqual({ ok: false, code: 'not-found', reason: 'not-found' });
        expect(p.calls).toEqual([]);
      });

      it.each([
        ['a pilot', actor({ uid: 'pilot-uid', isAdmin: false }), 'admin-required'],
        ['a caller of the central login', actor({ uid: 'login:acc-1', isAdmin: false, scopes: [] }), 'admin-required'],
        ['an admin with scopes', actor({ uid: 'login:acc-1', scopes: ['movements:read'] }), 'admin-required'],
        ['the guest listed in /admins', actor({ uid: 'guest', email: null, isGuest: true }), 'shared-session'],
        ['the kiosk listed in /admins', actor({ uid: 'kiosk', email: null, isKiosk: true }), 'shared-session'],
      ])('refuses %s without reading the flag', async (label, caller, reason) => {
        const p = ports();
        expect(await useCase({ actor: caller, ...input }, p)).toEqual({ ok: false, code: 'permission-denied', reason });
        expect(p.calls).toEqual([]);
      });

      it.each([[false], [null], ['true'], [1]])('refuses an admin whose flag is %p after reading only it', async flag => {
        const p = ports({ flag });
        expect(await useCase({ actor: actor(), ...input }, p))
          .toEqual({ ok: false, code: 'permission-denied', reason: 'movement-detection-not-visible' });
        expect(p.calls).toEqual([['loadVisibleFlag', 'admin-uid']]);
      });

      it('reads the flag of the actor first, then the data', async () => {
        const p = ports();
        const result = await useCase({ actor: actor(), ...input }, p);
        expect(result.ok).toBe(true);
        expect(p.calls[0]).toEqual(['loadVisibleFlag', 'admin-uid']);
        expect(p.calls.length).toBeGreaterThan(1);
      });

      it('passes a failing flag read on', async () => {
        const p = ports();
        p.operatorFlags.loadVisibleFlag.mockRejectedValue(new Error('database unavailable'));
        await expect(useCase({ actor: actor(), ...input }, p)).rejects.toThrow('database unavailable');
        expect(p.dayStore.loadMatch).not.toHaveBeenCalled();
        expect(p.movementStore.loadRecentByRegistration).not.toHaveBeenCalled();
      });
    });

    describe('readDay', () => {
      it('reads the match, then the sources, and answers the whitelisted day with its version', async () => {
        const p = ports();
        const result = await readDay({ actor: actor(), date: DATE }, p);
        expect(result.ok).toBe(true);
        expect({ date: result.value.date, version: result.value.version, day: result.value.day }).toEqual({
          date: DATE,
          version: 42,
          day: {
            sources: { adsb: { count: 1 } },
            match: { rows: { d_x: { ...ROW, review: { status: 'open' } } }, summary: SUMMARY },
          },
        });
        expect(p.calls).toEqual([['loadVisibleFlag', 'admin-uid'], ['loadMatch', DATE], ['loadSources', DATE]]);
        const json = JSON.stringify(result.value);
        ['groups', 'computedAt', 'ingestedBy', 'history', 'ingestedAt', 'departures_d1'].forEach(word => {
          expect(json).not.toContain(word);
        });
      });

      it('answers day null and version null for a day without data', async () => {
        const p = ports({ match: null, sources: null });
        const result = await readDay({ actor: actor(), date: DATE }, p);
        expect(result.ok).toBe(true);
        expect(result.value).toMatchObject({ date: DATE, version: null, day: null });
      });

      it('passes a failing read on', async () => {
        const p = ports();
        p.dayStore.loadSources.mockRejectedValue(new Error('database unavailable'));
        await expect(readDay({ actor: actor(), date: DATE }, p)).rejects.toThrow('database unavailable');
      });
    });

    describe('readDayVersion', () => {
      it('reads only the sequence of the match', async () => {
        const p = ports({ seq: 7 });
        expect(await readDayVersion({ actor: actor(), date: DATE }, p))
          .toEqual({ ok: true, value: { date: DATE, version: 7 } });
        expect(p.calls).toEqual([['loadVisibleFlag', 'admin-uid'], ['loadSeq', DATE]]);
      });

      it.each([[null], [0], ['7'], [1.5]])('answers version null for a stored %p', async seq => {
        expect(await readDayVersion({ actor: actor(), date: DATE }, ports({ seq })))
          .toEqual({ ok: true, value: { date: DATE, version: null } });
      });
    });

    describe('readRow', () => {
      it('reads only the row and answers its detection ids and prefill', async () => {
        const p = ports();
        expect(await readRow({ actor: actor(), date: DATE, rowId: 'd_x' }, p)).toEqual({
          ok: true, value: { row: { detectionIds: { [ID]: true }, prefill: ROW.prefill } },
        });
        expect(p.calls).toEqual([['loadVisibleFlag', 'admin-uid'], ['loadRow', DATE, 'd_x']]);
      });

      it('answers not-found for an absent row', async () => {
        expect(await readRow({ actor: actor(), date: DATE, rowId: 'x_missing' }, ports({ row: null })))
          .toEqual({ ok: false, code: 'not-found', reason: 'not-found' });
      });

      it('answers a row without prefill (the wizard refuses it)', async () => {
        const { prefill, ...withoutPrefill } = ROW;
        expect(await readRow({ actor: actor(), date: DATE, rowId: 'd_x' }, ports({ row: withoutPrefill })))
          .toEqual({ ok: true, value: { row: { detectionIds: { [ID]: true } } } });
      });
    });

    describe('listPilotHints', () => {
      it('reads departures, then arrivals of the registration and answers the hints', async () => {
        const p = ports({
          recent: {
            departure: [{ dateTime: '2026-07-01T08:00:00.000Z', firstname: 'Erika', lastname: 'Muster', phone: '+41790000000' }],
            arrival: [{ dateTime: '2026-07-02T08:00:00.000Z', email: 'max@example.ch' }],
          },
        });
        expect(await listPilotHints({ actor: actor(), registration: 'HBXYZ' }, p)).toEqual({
          ok: true,
          value: {
            hints: [
              { email: 'max@example.ch', lastDate: '2026-07-02' },
              { firstname: 'Erika', lastname: 'Muster', lastDate: '2026-07-01' },
            ],
          },
        });
        expect(p.calls).toEqual([
          ['loadVisibleFlag', 'admin-uid'],
          ['loadRecentByRegistration', 'departure', 'HBXYZ'],
          ['loadRecentByRegistration', 'arrival', 'HBXYZ'],
        ]);
      });

      it('lists departures before arrivals of the same time', async () => {
        const at = '2026-07-01T08:00:00.000Z';
        const p = ports({
          recent: { departure: [{ dateTime: at, email: 'dep@example.ch' }], arrival: [{ dateTime: at, email: 'arr@example.ch' }] },
        });
        const { value } = await listPilotHints({ actor: actor(), registration: 'HBXYZ' }, p);
        expect(value.hints.map(hint => hint.email)).toEqual(['dep@example.ch', 'arr@example.ch']);
      });

      it('answers an empty list without movements', async () => {
        expect(await listPilotHints({ actor: actor(), registration: 'HBXYZ' }, ports()))
          .toEqual({ ok: true, value: { hints: [] } });
      });
    });

    describe('listLinkCandidates', () => {
      it('reads both types in the Zurich window of the date and answers the candidates', async () => {
        const p = ports({
          ofDay: {
            departure: [['dep1', { dateTime: '2026-07-14T09:30:00.000Z', immatriculation: 'HBXYZ', email: 'p@example.ch' }]],
            arrival: [['arr1', { dateTime: '2026-07-14T08:00:00.000Z', immatriculation: 'HBTST1', landingCount: 2 }]],
          },
        });
        expect(await listLinkCandidates({ actor: actor(), date: DATE }, p)).toEqual({
          ok: true,
          value: {
            date: DATE,
            candidates: [
              { type: 'arrival', key: 'arr1', time: '10:00', immatriculation: 'HBTST1', landingCount: 2 },
              { type: 'departure', key: 'dep1', time: '11:30', immatriculation: 'HBXYZ' },
            ],
          },
        });
        const window = { startAt: '2026-07-13T22:00:00.000Z', endAt: '2026-07-14T21:59:59.999Z' };
        expect(dayWindowOf(DATE)).toEqual(window);
        expect(p.calls).toEqual([
          ['loadVisibleFlag', 'admin-uid'],
          ['loadMovementsOfDay', 'departure', window],
          ['loadMovementsOfDay', 'arrival', window],
        ]);
      });

      it('uses the 23-hour window of the day summer time starts', async () => {
        const p = ports();
        await listLinkCandidates({ actor: actor(), date: '2026-03-29' }, p);
        expect(p.calls.slice(1)).toEqual([
          ['loadMovementsOfDay', 'departure', { startAt: '2026-03-28T23:00:00.000Z', endAt: '2026-03-29T21:59:59.999Z' }],
          ['loadMovementsOfDay', 'arrival', { startAt: '2026-03-28T23:00:00.000Z', endAt: '2026-03-29T21:59:59.999Z' }],
        ]);
      });
    });

    describe('authorizeOperatorAction', () => {
      it('lets an admin with the flag act after one flag read of its uid', async () => {
        const p = ports();
        expect(await authorizeOperatorAction({ actor: actor() }, { operatorFlags: p.operatorFlags })).toEqual({ ok: true });
        expect(p.calls).toEqual([['loadVisibleFlag', 'admin-uid']]);
      });

      it.each([
        ['a non-admin', actor({ uid: 'pilot-uid', isAdmin: false }), 'admin-required'],
        ['a caller of the central login', actor({ uid: 'login:acc-1', scopes: [] }), 'admin-required'],
        ['the guest', actor({ uid: 'guest', isGuest: true }), 'shared-session'],
        ['the kiosk', actor({ uid: 'kiosk', isKiosk: true }), 'shared-session'],
      ])('refuses %s without a flag read', async (label, caller, reason) => {
        const p = ports();
        expect(await authorizeOperatorAction({ actor: caller }, { operatorFlags: p.operatorFlags }))
          .toEqual({ ok: false, code: 'permission-denied', reason });
        expect(p.calls).toEqual([]);
      });

      it.each([[false], [null], ['true']])('refuses an admin whose flag is %p', async flag => {
        const p = ports({ flag });
        expect(await authorizeOperatorAction({ actor: actor() }, { operatorFlags: p.operatorFlags }))
          .toEqual({ ok: false, code: 'permission-denied', reason: 'movement-detection-not-visible' });
      });

      it('passes a failing flag read on', async () => {
        const p = ports();
        p.operatorFlags.loadVisibleFlag.mockRejectedValue(new Error('database unavailable'));
        await expect(authorizeOperatorAction({ actor: actor() }, { operatorFlags: p.operatorFlags }))
          .rejects.toThrow('database unavailable');
      });
    });
  });
});
