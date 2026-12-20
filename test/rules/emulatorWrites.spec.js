/**
 * @jest-environment node
 */
'use strict';

const { settingsOf, inPool, loadRules, rulesPause, request, laneNamespaces } = require('./emulatorWrites');

describe('emulatorWrites', () => {
  it('seeds the settings a case needs, or none', () => {
    expect(settingsOf({ settings: {} })).toBeNull();
    expect(settingsOf({ settings: { lockDate: 1, lockDateIso: 'x' }, customsBaseUrl: 'https://c/' }))
      .toEqual({ lockDate: 1, lockDateIso: 'x', customsDeclarationApp: { baseUrl: 'https://c/' } });
  });

  describe('loadRules', () => {
    const realFetch = global.fetch;
    const realHost = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
    const answers = statuses => {
      const calls = [];
      global.fetch = jest.fn(async (url, options) => {
        calls.push([url, options.method]);
        const status = statuses[Math.min(calls.length, statuses.length) - 1];
        return { status, text: async () => `status ${status}` };
      });
      return calls;
    };
    let retries;
    let quiet;
    beforeEach(() => {
      process.env.FIREBASE_DATABASE_EMULATOR_HOST = '127.0.0.1:1';
      retries = [];
      quiet = { pause: () => 0, onRetry: (...retry) => retries.push(retry) };
    });
    afterEach(() => {
      global.fetch = realFetch;
      if (realHost === undefined) {
        delete process.env.FIREBASE_DATABASE_EMULATOR_HOST;
      } else {
        process.env.FIREBASE_DATABASE_EMULATOR_HOST = realHost;
      }
    });

    it('puts the rules into the namespace', async () => {
      const calls = answers([200]);
      await loadRules('ns-1', { rules: {} }, quiet);
      expect(calls).toEqual([['http://127.0.0.1:1/.settings/rules.json?ns=ns-1', 'PUT']]);
    });

    it('tries a new namespace again while the emulator answers 404', async () => {
      const calls = answers([404, 404, 200]);
      await loadRules('ns-1', { rules: {} }, quiet);
      expect(calls).toHaveLength(3);
      expect(retries).toEqual([['ns-1', 404, 1], ['ns-1', 404, 2]]);
    });

    it('tries again while the emulator answers 503 (instance inactive)', async () => {
      const calls = answers([503, 404, 503, 200]);
      await loadRules('ns-1', { rules: {} }, quiet);
      expect(calls).toHaveLength(4);
    });

    it('gives up after eight 503 answers', async () => {
      const calls = answers([503]);
      await expect(loadRules('ns-1', { rules: {} }, quiet))
        .rejects.toThrow('Loading rules into ns-1 failed: 503 status 503');
      expect(calls).toHaveLength(8);
      expect(retries).toHaveLength(7);
    });

    it('gives up after eight 404 answers', async () => {
      const calls = answers([404]);
      await expect(loadRules('ns-1', { rules: {} }, quiet))
        .rejects.toThrow('Loading rules into ns-1 failed: 404 status 404');
      expect(calls).toHaveLength(8);
    });

    it('waits longer after each answer, at most 5 s, about 16 s in all', async () => {
      answers([503]);
      const pauses = [];
      await expect(loadRules('ns-1', { rules: {} }, {
        onRetry: () => {},
        pause: attempt => {
          const ms = rulesPause(attempt);
          pauses.push(ms);
          return 0;
        },
      })).rejects.toThrow('503');
      expect(pauses).toEqual([200, 400, 800, 1600, 3200, 5000, 5000]);
    });

    it('fails at once on any other answer, e.g. rules the emulator refuses', async () => {
      const calls = answers([400, 200]);
      await expect(loadRules('ns-1', { rules: {} }, quiet))
        .rejects.toThrow('Loading rules into ns-1 failed: 400 status 400');
      expect(calls).toHaveLength(1);
      expect(retries).toEqual([]);
    });

    it('fails at once on another server error', async () => {
      const calls = answers([500, 200]);
      await expect(loadRules('ns-1', { rules: {} }, quiet))
        .rejects.toThrow('Loading rules into ns-1 failed: 500 status 500');
      expect(calls).toHaveLength(1);
    });
  });

  describe('an emulator that does not answer', () => {
    const realFetch = global.fetch;
    const realHost = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
    let calls;
    beforeEach(() => {
      process.env.FIREBASE_DATABASE_EMULATOR_HOST = '127.0.0.1:1';
      calls = 0;
      // Answers only when the request is aborted, with the abort reason.
      global.fetch = jest.fn((url, options) => new Promise((resolve, reject) => {
        calls++;
        options.signal.addEventListener('abort', () => reject(options.signal.reason));
      }));
    });
    afterEach(() => {
      global.fetch = realFetch;
      if (realHost === undefined) {
        delete process.env.FIREBASE_DATABASE_EMULATOR_HOST;
      } else {
        process.env.FIREBASE_DATABASE_EMULATOR_HOST = realHost;
      }
    });

    it('fails a rules load after the timeout, without trying again', async () => {
      await expect(loadRules('ns-1', { rules: {} }, { pause: () => 0, onRetry: () => {}, timeoutMs: 20 }))
        .rejects.toThrow('Loading rules into ns-1: no answer from the emulator within 0.02 s');
      expect(calls).toBe(1);
    });

    it('fails a write after the timeout', async () => {
      await expect(request('ns-1', 'PUT', 'departures/a', { a: 1 }, { timeoutMs: 20 }))
        .rejects.toThrow('PUT departures/a in ns-1: no answer from the emulator within 0.02 s');
    });
  });

  it('gives the runs a fixed set of lane namespaces, the same for every variant', () => {
    expect(laneNamespaces('mut', 3)).toEqual(['mut-0', 'mut-1', 'mut-2']);
  });

  it('runs a pool with at most the limit at once, results in order', async () => {
    let running = 0;
    let most = 0;
    const results = await inPool([1, 2, 3, 4, 5, 6, 7], 3, async (item, lane) => {
      running++;
      most = Math.max(most, running);
      await new Promise(resolve => setTimeout(resolve, 5 * (8 - item)));
      running--;
      expect(lane).toBeLessThan(3);
      return item * 2;
    });
    expect(results).toEqual([2, 4, 6, 8, 10, 12, 14]);
    expect(most).toBe(3);
  });
});
