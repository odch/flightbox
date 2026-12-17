/** @jest-environment node */
'use strict';

jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const crypto = require('crypto');
const { createRtdbCounterpartLimiter, PATH, WINDOW_MS, MAX_PER_WINDOW } = require('./rtdbCounterpartLimiter');

const NOW = Date.parse('2026-12-12T12:00:00.000Z');
const UID = 'login:7f3c1a52-0d7e-4c43-9a55-2a1f1a0e8b11';
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

// An in-memory database whose transactions behave like RTDB's: the update
// function may first get null, then the stored value; undefined aborts.
function memoryDb() {
  const nodes = new Map();
  const node = path => ({
    transaction: jest.fn(async update => {
      const stored = nodes.has(path) ? nodes.get(path) : null;
      let result = update(null);
      if (stored !== null) {
        result = update(stored);
      }
      if (result === undefined) {
        return { committed: false };
      }
      nodes.set(path, result);
      return { committed: true };
    }),
    once: jest.fn(async () => ({ val: () => (nodes.has(path) ? nodes.get(path) : null) })),
  });
  const ref = jest.fn(path => ({
    child: key => node(`${path}/${key}`),
    once: jest.fn(async () => ({
      forEach: callback => [...nodes.entries()]
        .filter(([key]) => key.startsWith(`${path}/`))
        .forEach(([key, value]) => callback({ key: key.slice(path.length + 1), val: () => value })),
    })),
    update: jest.fn(async updates => Object.keys(updates).forEach(key => nodes.delete(`${path}/${key}`))),
  }));
  return { nodes, ref };
}

describe('functions', () => {
  describe('movements/adapters/rtdbCounterpartLimiter', () => {
    it('allows 120 checks per caller and hour', () => {
      expect(MAX_PER_WINDOW).toBe(120);
      expect(WINDOW_MS).toBe(60 * 60 * 1000);
    });

    it('counts in the database under the hash of the caller, never the uid or an e-mail', async () => {
      const db = memoryDb();
      const limiter = createRtdbCounterpartLimiter({ db: () => db });

      expect(await limiter.acquire(UID, NOW)).toBe(true);

      expect(db.ref).toHaveBeenCalledWith(PATH);
      expect([...db.nodes.keys()]).toEqual([`/movementCounterpartRateLimits/${sha256(UID)}`]);
      expect([...db.nodes.values()]).toEqual([{ windowStart: NOW, count: 1 }]);
    });

    it('refuses the check after the limit until the hour has passed', async () => {
      const db = memoryDb();
      const limiter = createRtdbCounterpartLimiter({ db: () => db });

      for (let i = 0; i < MAX_PER_WINDOW; i += 1) {
        expect(await limiter.acquire(UID, NOW + i)).toBe(true);
      }
      expect(await limiter.acquire(UID, NOW + 1000)).toBe(false);
      expect(await limiter.retryAfterMs(UID, NOW + 1000)).toBe(WINDOW_MS - 1000);
      expect(await limiter.acquire('login:other', NOW + 1000)).toBe(true);
      expect(await limiter.acquire(UID, NOW + WINDOW_MS)).toBe(true);
    });

    it('prunes entries whose hour has passed', async () => {
      const db = memoryDb();
      const limiter = createRtdbCounterpartLimiter({ db: () => db });
      await limiter.acquire(UID, NOW - WINDOW_MS);
      await limiter.acquire('login:other', NOW - 1000);

      expect(await limiter.pruneExpired(NOW)).toBe(1);
      expect([...db.nodes.keys()]).toEqual([`/movementCounterpartRateLimits/${sha256('login:other')}`]);
    });
  });
});
