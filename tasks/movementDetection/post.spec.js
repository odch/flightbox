/** @jest-environment node */
'use strict';

const { putDetections } = require('./post');
const { response, recordingFetch } = require('./testing/fakeFetch');

const KEY = 'fbx_secret_key_123';
const payload = {
  schemaVersion: 1,
  aerodrome: 'LSZE',
  date: '2026-07-14',
  source: 'adsb',
  coverage: { kind: 'utc_day', utcDay: '2026-07-14', complete: true },
  detections: [{ kind: 'takeoff', time: 1784027640, address: '4b0001', addressType: 'icao', registration: 'HBTST1', category: 'unknown' }],
};
const OK = { date: '2026-07-14', source: 'adsb', stored: 1, carried: 0, superseded: 0, removed: 2 };

function setup(handler) {
  const fetch = recordingFetch(handler);
  const sleep = jest.fn(async () => {});
  const log = jest.fn();
  const run = () => putDetections({ baseUrl: 'https://api.example/api/', token: KEY, payload, fetch, sleep, log });
  return { fetch, sleep, log, run, logged: () => log.mock.calls.map(c => c.join(' ')).join('\n') };
}

describe('tasks', () => {
  describe('movementDetection/post', () => {
    it('PUTs the payload with the service token', async () => {
      const t = setup(() => response(200, { json: OK }));
      await expect(t.run()).resolves.toEqual({ stored: 1, carried: 0, superseded: 0, removed: 2 });
      expect(t.fetch.calls).toHaveLength(1);
      const [{ url, init }] = t.fetch.calls;
      expect(url).toBe('https://api.example/api/v1/movement-detections/2026-07-14/adsb');
      expect(init.method).toBe('PUT');
      expect(init.headers).toEqual({ Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' });
      expect(JSON.parse(init.body)).toEqual(payload);
      expect(t.logged()).toMatch(/1 detections/);
      expect(t.logged()).toMatch(/stored=1 carried=0 superseded=0 removed=2/);
      expect(t.sleep).not.toHaveBeenCalled();
    });

    it('retries 5xx and network errors, then succeeds', async () => {
      let n = 0;
      const t = setup(() => {
        n += 1;
        if (n === 1) {
          return response(500, { json: { error: 'internal_error' } });
        }
        if (n === 2) {
          throw new Error('ECONNRESET');
        }
        return response(200, { json: OK });
      });
      await expect(t.run()).resolves.toMatchObject({ stored: 1 });
      expect(t.fetch.calls).toHaveLength(3);
      expect(t.sleep.mock.calls).toEqual([[10000], [30000]]);
    });

    it('gives up after three attempts', async () => {
      const t = setup(() => response(503, { text: 'unavailable' }));
      await expect(t.run()).rejects.toThrow(/after 3 attempts: HTTP 503/);
      expect(t.fetch.calls).toHaveLength(3);
    });

    it('fails on 429 with the Retry-After value', async () => {
      const t = setup(() => response(429, { json: { error: 'rate_limited' }, headers: { 'Retry-After': '3600' } }));
      await expect(t.run()).rejects.toThrow('rate limited; retry after 3600');
      expect(t.fetch.calls).toHaveLength(1);
    });

    it('fails on 400 with the error field', async () => {
      const t = setup(() => response(400, {
        json: { error: 'invalid_request', field: 'detections[0].time', message: 'must be on the date' },
      }));
      const error = await t.run().catch(e => e);
      expect(error.message).toMatch(/HTTP 400/);
      expect(error.message).toMatch(/field="detections\[0\]\.time"/);
      expect(error.message).toMatch(/invalid_request/);
      expect(t.fetch.calls).toHaveLength(1);
    });

    it('fails on a 4xx without a JSON body', async () => {
      const t = setup(() => response(403, { text: '<html>' }));
      await expect(t.run()).rejects.toThrow(/HTTP 403/);
    });

    it('never logs the key, the detections or a summary', async () => {
      const t = setup(() => response(200, {
        json: {
          ...OK,
          summary: { detected: 7, matched: 5, missing: 2, coverage: { recorded: 9, withDetection: 8 } },
          coverage: { recorded: 9 },
          matched: 5,
          missing: 2,
        },
      }));
      const result = await t.run();
      expect(result).toEqual({ stored: 1, carried: 0, superseded: 0, removed: 2 });
      const logged = t.logged();
      expect(logged).not.toContain(KEY);
      expect(logged).not.toContain('HBTST1');
      expect(logged).not.toContain('4b0001');
      expect(logged).not.toMatch(/summary|coverage|matched|missing|detected|withDetection|recorded/);
    });
  });
});
