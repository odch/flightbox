/** @jest-environment node */
'use strict';

const { createCachedReferenceStore, DEFAULT_TTL_MS } = require('./cachedReferenceStore');

function countingStore() {
  let reads = 0;
  return {
    load: jest.fn(async register => ({ register, read: ++reads })),
  };
}

describe('functions', () => {
  describe('referenceData/adapters/cachedReferenceStore', () => {
    let time;
    const now = () => time;

    beforeEach(() => {
      time = 1765000000000;
    });

    it('reads a register once within the time to live', async () => {
      const store = countingStore();
      const cached = createCachedReferenceStore(store, { ttlMs: 1000, now });

      expect(await cached.load('aerodromes')).toEqual({ register: 'aerodromes', read: 1 });
      time += 999;
      expect(await cached.load('aerodromes')).toEqual({ register: 'aerodromes', read: 1 });
      time += 1;
      expect(await cached.load('aerodromes')).toEqual({ register: 'aerodromes', read: 2 });
    });

    it('keeps each register on its own', async () => {
      const store = countingStore();
      const cached = createCachedReferenceStore(store, { now });

      await cached.load('aerodromes');
      await cached.load('aircrafts');
      await cached.load('aircrafts');

      expect(store.load.mock.calls).toEqual([['aerodromes'], ['aircrafts']]);
    });

    it('shares a read under way', async () => {
      const store = countingStore();
      const cached = createCachedReferenceStore(store, { now });

      const [first, second] = await Promise.all([cached.load('aircrafts'), cached.load('aircrafts')]);

      expect(first).toBe(second);
      expect(store.load).toHaveBeenCalledTimes(1);
    });

    it('reads again after a failed read', async () => {
      const store = { load: jest.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ LSZT: {} }) };
      const cached = createCachedReferenceStore(store, { now });

      await expect(cached.load('aerodromes')).rejects.toThrow('offline');
      expect(await cached.load('aerodromes')).toEqual({ LSZT: {} });
      expect(store.load).toHaveBeenCalledTimes(2);
    });

    it('keeps a register five minutes by default, on the system clock', async () => {
      expect(DEFAULT_TTL_MS).toBe(5 * 60 * 1000);
      const store = countingStore();
      const cached = createCachedReferenceStore(store);

      await cached.load('aircrafts');
      await cached.load('aircrafts');

      expect(store.load).toHaveBeenCalledTimes(1);
    });
  });
});
