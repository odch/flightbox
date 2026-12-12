'use strict';

const { checkCounterpart } = require('./checkCounterpart');

const NOW = Date.parse('2026-12-12T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const FROM = Date.parse('2026-12-12T06:00:00.000Z');
const TO = Date.parse('2026-12-12T10:00:00.000Z');

const ACTOR = Object.freeze({ uid: 'login:7f3c1a52', email: 'pilot@example.com', scopes: ['movements:read'] });
const CRITERIA = Object.freeze({ type: 'arrival', immatriculation: 'HBKLA', location: 'LSZH', fromMs: FROM, toMs: TO });

const at = iso => ({ dateTime: iso, negativeTimestamp: -Date.parse(iso) });

// An arrival from LSZH recorded by staff, and others of the period.
const STAFF_ARRIVAL = { ...at('2026-12-12T08:40:00.000Z'), immatriculation: 'HBKLA', location: 'LSZH', createdBy: 'staff@example.com' };
const OTHER_AIRCRAFT = { ...at('2026-12-12T08:45:00.000Z'), immatriculation: 'HBKLB', location: 'LSZH' };

function repositoryWith(entries = []) {
  return { loadMovementsOfPeriod: jest.fn(async () => entries) };
}

// Allows `max` checks per subject, like the database limiter in one window.
function memoryLimiter(max) {
  const counts = new Map();
  return {
    acquire: jest.fn(async (subject) => {
      const count = counts.get(subject) || 0;
      if (count >= max) {
        return false;
      }
      counts.set(subject, count + 1);
      return true;
    }),
    retryAfterMs: jest.fn(async () => 17 * 60 * 1000),
  };
}

const check = ({ repository = repositoryWith(), limiter = memoryLimiter(120), actor = ACTOR, criteria = {} } = {}) =>
  checkCounterpart({ repository, limiter, actor, criteria: { ...CRITERIA, ...criteria }, now: () => NOW });

describe('functions', () => {
  describe('movements/application/checkCounterpart', () => {
    it('finds a counterpart recorded by someone else, reading the type and period', async () => {
      const repository = repositoryWith([['a1', OTHER_AIRCRAFT], ['a2', STAFF_ARRIVAL]]);

      expect(await check({ repository })).toEqual({ ok: true, found: true });
      expect(repository.loadMovementsOfPeriod).toHaveBeenCalledWith('arrival', { fromMs: FROM, toMs: TO });
    });

    it('answers found: false when nothing of the period matches', async () => {
      const repository = repositoryWith([['a1', OTHER_AIRCRAFT], ['a2', { ...STAFF_ARRIVAL, location: 'LSZB' }]]);

      expect(await check({ repository })).toEqual({ ok: true, found: false });
      expect(await check({ repository: repositoryWith([]) })).toEqual({ ok: true, found: false });
    });

    it('looks only at movements in the period, whatever the repository answers', async () => {
      const repository = repositoryWith([['a1', { ...STAFF_ARRIVAL, ...at('2026-12-12T10:00:00.001Z') }]]);

      expect(await check({ repository })).toEqual({ ok: true, found: false });
    });

    it('checks departures as departures', async () => {
      const departure = { ...at('2026-12-12T07:00:00.000Z'), immatriculation: 'HB-KLA', location: 'lszh' };
      const repository = repositoryWith([['d1', departure]]);

      expect(await check({ repository, criteria: { type: 'departure' } })).toEqual({ ok: true, found: true });
      expect(repository.loadMovementsOfPeriod).toHaveBeenCalledWith('departure', { fromMs: FROM, toMs: TO });
    });

    describe('window rules', () => {
      it.each([
        ['a period of 24 hours', { fromMs: TO - DAY, toMs: TO }],
        ['a single instant', { fromMs: TO, toMs: TO }],
        ['a period starting exactly 32 days ago', { fromMs: NOW - 32 * DAY, toMs: NOW - 32 * DAY + HOUR }],
        ['a period in the future', { fromMs: NOW + HOUR, toMs: NOW + 2 * HOUR }],
      ])('accept %s', async (_, window) => {
        expect(await check({ criteria: window })).toEqual({ ok: true, found: false });
      });

      it.each([
        ['to before from', { fromMs: TO, toMs: FROM }, [{ field: 'to', reason: 'before-from' }]],
        ['more than 24 hours', { fromMs: TO - DAY - 1, toMs: TO }, [{ field: 'to', reason: 'range-too-long' }]],
        ['a start more than 32 days ago', { fromMs: NOW - 32 * DAY - 1, toMs: NOW - 32 * DAY + HOUR },
          [{ field: 'from', reason: 'too-old' }]],
        ['a long period long ago', { fromMs: NOW - 40 * DAY, toMs: NOW },
          [{ field: 'to', reason: 'range-too-long' }, { field: 'from', reason: 'too-old' }]],
      ])('reject %s without counting or reading', async (_, window, validationErrors) => {
        const repository = repositoryWith([['a2', STAFF_ARRIVAL]]);
        const limiter = memoryLimiter(120);

        expect(await check({ repository, limiter, criteria: window }))
          .toEqual({ ok: false, code: 'invalid-argument', validationErrors });
        expect(limiter.acquire).not.toHaveBeenCalled();
        expect(repository.loadMovementsOfPeriod).not.toHaveBeenCalled();
      });
    });

    describe('rate limit', () => {
      it('counts each check against the caller', async () => {
        const limiter = memoryLimiter(120);

        await check({ limiter });

        expect(limiter.acquire).toHaveBeenCalledWith('login:7f3c1a52');
      });

      it('refuses checks beyond the limit without reading, with the time until the window ends', async () => {
        const repository = repositoryWith([['a2', STAFF_ARRIVAL]]);
        const limiter = memoryLimiter(2);

        expect(await check({ repository, limiter })).toEqual({ ok: true, found: true });
        expect(await check({ repository, limiter })).toEqual({ ok: true, found: true });
        expect(await check({ repository, limiter })).toEqual({
          ok: false, code: 'resource-exhausted', reason: 'rate-limited', retryAfterMs: 17 * 60 * 1000,
        });
        expect(repository.loadMovementsOfPeriod).toHaveBeenCalledTimes(2);
        expect(limiter.retryAfterMs).toHaveBeenCalledWith('login:7f3c1a52');
      });

      it('counts per caller', async () => {
        const limiter = memoryLimiter(1);

        expect((await check({ limiter })).ok).toBe(true);
        expect((await check({ limiter })).ok).toBe(false);
        expect((await check({ limiter, actor: { ...ACTOR, uid: 'login:other' } })).ok).toBe(true);
      });
    });

    it('passes repository failures on', async () => {
      const repository = { loadMovementsOfPeriod: jest.fn(async () => { throw new Error('unavailable'); }) };

      await expect(check({ repository })).rejects.toThrow('unavailable');
    });
  });
});
