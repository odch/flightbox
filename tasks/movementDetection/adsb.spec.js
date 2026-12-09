/** @jest-environment node */
'use strict';

const {
  archiveTag,
  listArchiveParts,
  streamParts,
  quickFilter,
  extractTrace,
  anyFilter,
  runAdsb,
  runAdsbTargets,
} = require('./adsb');
const { lszeDetectionConfig } = require('./testing/lszeConfig');
const { response, failingBody, recordingFetch } = require('./testing/fakeFetch');
const { buildArchive, archiveFetch, EXPECTED_KINDS } = require('./testing/archive');
const tar = require('./testing/tarBuilder');
const T = require('./testing/traces');

const cfg = lszeDetectionConfig();
const DATE = '2026-07-14';
const TAG = 'v2026.07.14-planes-readsb-prod-0';
const API = `https://api.github.com/repos/adsblol/globe_history_2026/releases/tags/${TAG}`;

const noSleep = () => {
  const sleep = jest.fn(async () => {});
  return sleep;
};

describe('tasks', () => {
  describe('movementDetection/adsb', () => {
    describe('archiveTag', () => {
      it('names the release of a UTC day', () => {
        expect(archiveTag('2026-07-14')).toBe(TAG);
      });
    });

    describe('listArchiveParts', () => {
      const asset = name => ({ name, state: 'uploaded', browser_download_url: `https://dl.example/${name}` });

      it('returns the tar parts sorted by name and ignores other assets', async () => {
        const fetch = recordingFetch(() => response(200, {
          json: {
            assets: [
              asset(`${TAG}.tar.ac`), asset(`${TAG}.tar.aa`), asset('other.zip'),
              asset(`${TAG}.tar.ab`), asset(`${TAG}.tar.aa.sha256`), asset(`x${TAG}.tar.ad`),
            ],
          },
        }));
        const urls = await listArchiveParts({ utcDay: DATE, fetch, token: 'gh-token' });
        expect(urls).toEqual(['aa', 'ab', 'ac'].map(s => `https://dl.example/${TAG}.tar.${s}`));
        expect(fetch.calls).toHaveLength(1);
        expect(fetch.calls[0].url).toBe(API);
        expect(fetch.calls[0].init.headers).toEqual({
          Accept: 'application/vnd.github+json',
          'User-Agent': 'flightbox-movement-detection',
          Authorization: 'Bearer gh-token',
        });
      });

      it('sends no Authorization header without a token', async () => {
        const fetch = recordingFetch(() => response(200, { json: { assets: [asset(`${TAG}.tar.aa`)] } }));
        await listArchiveParts({ utcDay: DATE, fetch });
        expect(fetch.calls[0].init.headers).not.toHaveProperty('Authorization');
      });

      it('reports a missing release as NOT_PUBLISHED', async () => {
        const fetch = recordingFetch(() => response(404, { json: { message: 'Not Found' } }));
        await expect(listArchiveParts({ utcDay: DATE, fetch })).rejects.toMatchObject({ code: 'NOT_PUBLISHED' });
      });

      it('reports a release without parts or with parts still uploading as NOT_PUBLISHED', async () => {
        const empty = recordingFetch(() => response(200, { json: { assets: [] } }));
        await expect(listArchiveParts({ utcDay: DATE, fetch: empty })).rejects.toMatchObject({ code: 'NOT_PUBLISHED' });
        const uploading = recordingFetch(() => response(200, {
          json: { assets: [asset(`${TAG}.tar.aa`), { ...asset(`${TAG}.tar.ab`), state: 'new' }] },
        }));
        await expect(listArchiveParts({ utcDay: DATE, fetch: uploading })).rejects.toMatchObject({ code: 'NOT_PUBLISHED' });
      });

      it('throws other HTTP errors without a code', async () => {
        const fetch = recordingFetch(() => response(500, { text: 'oops' }));
        const error = await listArchiveParts({ utcDay: DATE, fetch }).catch(e => e);
        expect(error.message).toMatch(/HTTP 500/);
        expect(error.code).toBeUndefined();
      });
    });

    describe('quickFilter', () => {
      const filter = quickFilter(cfg.adsb.box);

      it('builds the prototype prefilter for the LSZE box', () => {
        expect(filter.source).toBe(',(?:46|47)\\.\\d+,(?:9\\.3|9\\.4|9\\.5)');
      });

      it('matches positions near the field only', () => {
        expect(filter.test('[123.4,47.0137,9.48,"ground"]')).toBe(true);
        expect(filter.test('[1,46.951,9.381,2000]')).toBe(true);
        expect(filter.test('[1,48.1,9.4,2000]')).toBe(false);
        expect(filter.test('[1,47.01,9.6,2000]')).toBe(false);
        expect(filter.test('[1,47.01,19.4,2000]')).toBe(false);
      });

      it('handles negative coordinates', () => {
        const south = quickFilter({ minLat: -33.95, maxLat: -33.85, minLon: -70.82, maxLon: -70.71 });
        expect(south.test('[1,-33.9,-70.75,100]')).toBe(true);
        expect(south.test('[1,-34.9,-70.75,100]')).toBe(false);
      });
    });

    describe('extractTrace', () => {
      const base = { icao: '4B0001', r: 'HB-TST1', t: 'C172', timestamp: 1784000000 };
      const row = (dt, lat, lon, alt, extra = []) => [dt, lat, lon, alt, 80, 300, 0, 0, null, 'adsb_icao', ...extra];

      it('keeps points in the box below the altitude limit', () => {
        const trace = extractTrace({
          ...base,
          trace: [
            row(0.04, 47.0, 9.48, 'ground'),
            row(1, 47.0, 9.48, null),
            row(2, 47.0, 9.48, 5000, [5210]),
            row(3, 47.0, 9.48, 5001),
            row(4, 47.07, 9.48, 2000),
            row(5, 47.0, 9.37, 2000),
            [6, 47.0, 9.48],
          ],
        }, cfg);
        expect(trace).toEqual({
          address: '4b0001',
          registration: 'HBTST1',
          aircraftType: 'C172',
          points: [
            { t: 1784000000, lat: 47.0, lon: 9.48, alt: 'ground', gs: 80, track: 300, geom: null },
            { t: 1784000001, lat: 47.0, lon: 9.48, alt: null, gs: 80, track: 300, geom: null },
            { t: 1784000002, lat: 47.0, lon: 9.48, alt: 5000, gs: 80, track: 300, geom: 5210 },
            { t: 1784000006, lat: 47.0, lon: 9.48, alt: null, gs: null, track: null, geom: null },
          ],
        });
      });

      it('rounds times to 0.1 s', () => {
        const trace = extractTrace({ ...base, trace: [row(12.345, 47.0, 9.48, 2000)] }, cfg);
        expect(trace.points[0].t).toBe(1784000012.3);
      });

      it('skips non-ICAO addresses and traces without points in the box', () => {
        expect(extractTrace({ ...base, icao: '~abc123', trace: [row(0, 47, 9.48, 100)] }, cfg)).toBeNull();
        expect(extractTrace({ ...base, trace: [row(0, 48, 9.48, 100)] }, cfg)).toBeNull();
        expect(extractTrace({ ...base, trace: 'x' }, cfg)).toBeNull();
        expect(extractTrace(null, cfg)).toBeNull();
      });

      it('leaves out a missing or empty registration and type', () => {
        const trace = extractTrace({ icao: 'abcdef', r: '-', timestamp: 1784000000, trace: [row(0, 47, 9.48, 100)] }, cfg);
        expect(trace).not.toHaveProperty('registration');
        expect(trace).not.toHaveProperty('aircraftType');
      });
    });

    describe('streamParts', () => {
      it('yields the parts in order and converts Uint8Arrays', async () => {
        const fetch = recordingFetch(url => response(200, {
          body: url === 'a' ? [new Uint8Array([1, 2]), Buffer.from([3])] : [Buffer.from([4])],
        }));
        const chunks = [];
        for await (const chunk of streamParts(['a', 'b'], fetch)) {
          expect(Buffer.isBuffer(chunk)).toBe(true);
          chunks.push(...chunk);
        }
        expect(chunks).toEqual([1, 2, 3, 4]);
        expect(fetch.calls.map(c => c.init.headers)).toEqual([
          { 'User-Agent': 'flightbox-movement-detection' },
          { 'User-Agent': 'flightbox-movement-detection' },
        ]);
      });

      it('throws on a non-2xx download', async () => {
        const fetch = recordingFetch(() => response(403, { text: 'denied' }));
        const run = async () => {
          for await (const chunk of streamParts(['a'], fetch)) {
            expect(chunk).toBeUndefined();
          }
        };
        await expect(run()).rejects.toThrow(/HTTP 403/);
      });

      it('retries the first request of a later part without restarting', async () => {
        const sleep = noSleep();
        const fetch = recordingFetch((url, init, n) => {
          if (url === 'b' && n === 2) {
            return response(502, { text: 'bad gateway' });
          }
          if (url === 'b' && n === 3) {
            throw new Error('ECONNRESET');
          }
          return response(200, { body: [Buffer.from(url)] });
        });
        const chunks = [];
        for await (const chunk of streamParts(['a', 'b'], fetch, { sleep })) {
          chunks.push(chunk);
        }
        expect(Buffer.concat(chunks).toString()).toBe('ab');
        expect(fetch.calls.map(c => c.url)).toEqual(['a', 'b', 'b', 'b']);
        expect(fetch.calls.every(c => c.init.headers.Range === undefined)).toBe(true);
        expect(sleep.mock.calls).toEqual([[5000], [15000]]);
      });

      it('gives up on a part after three failed first requests', async () => {
        const sleep = noSleep();
        const fetch = recordingFetch(() => response(503, { text: 'busy' }));
        const run = async () => {
          for await (const chunk of streamParts(['a'], fetch, { sleep })) {
            expect(chunk).toBeUndefined();
          }
        };
        await expect(run()).rejects.toThrow(/archive download: HTTP 503/);
        expect(fetch.calls).toHaveLength(4);
        expect(sleep.mock.calls).toEqual([[5000], [15000], [45000]]);
      });

      it('does not retry a 404 on the first request', async () => {
        const sleep = noSleep();
        const fetch = recordingFetch(() => response(404, { text: 'gone' }));
        const run = async () => {
          for await (const chunk of streamParts(['a'], fetch, { sleep })) {
            expect(chunk).toBeUndefined();
          }
        };
        await expect(run()).rejects.toThrow(/HTTP 404/);
        expect(fetch.calls).toHaveLength(1);
        expect(sleep).not.toHaveBeenCalled();
      });

      it('treats a part as complete when it fails after its last byte', async () => {
        const sleep = noSleep();
        const fetch = recordingFetch(url => (url === 'a'
          ? response(200, { body: failingBody([Buffer.from('012'), Buffer.from('x')], 3), headers: { 'Content-Length': 3 } })
          : response(200, { body: [Buffer.from('3')] })));
        const chunks = [];
        for await (const chunk of streamParts(['a', 'b'], fetch, { sleep })) {
          chunks.push(chunk);
        }
        expect(Buffer.concat(chunks).toString()).toBe('0123');
        expect(fetch.calls.map(c => c.url)).toEqual(['a', 'b']);
        expect(sleep).not.toHaveBeenCalled();
      });

      it('resumes a part that ends early without an error', async () => {
        const data = Buffer.from('0123456789');
        const sleep = noSleep();
        const fetch = recordingFetch((url, init) => (init.headers.Range
          ? response(206, { body: [data.subarray(6)], headers: { 'Content-Range': 'bytes 6-9/10' } })
          : response(200, { body: [data.subarray(0, 6)], headers: { 'Content-Length': 10 } })));
        const chunks = [];
        for await (const chunk of streamParts(['a'], fetch, { sleep })) {
          chunks.push(chunk);
        }
        expect(Buffer.concat(chunks).toString()).toBe('0123456789');
        expect(fetch.calls[1].init.headers.Range).toBe('bytes=6-');
        expect(sleep).toHaveBeenCalledWith(5000);
      });
    });

    describe('anyFilter', () => {
      it('matches when one of the filters matches', () => {
        const filter = anyFilter([/abc/, /xyz/]);
        expect(filter.test('--xyz--')).toBe(true);
        expect(filter.test('--abc--')).toBe(true);
        expect(filter.test('--ab--')).toBe(false);
        expect(anyFilter([]).test('abc')).toBe(false);
      });
    });

    describe('runAdsbTargets', () => {
      const archive = buildArchive(DATE);
      // A box far away from LSZE: no trace of the archive touches it.
      const elsewhere = {
        ...cfg,
        adsb: { ...cfg.adsb, box: { minLat: 46.0, maxLat: 46.1, minLon: 6.0, maxLon: 6.1 } },
      };

      it('downloads the archive once and detects per aerodrome', async () => {
        const fetch = archiveFetch(DATE, { parts: archive.parts, chunkSize: 777 });
        const log = jest.fn();
        const results = await runAdsbTargets({
          date: DATE,
          targets: [{ key: 'lsze_test', cfg }, { key: 'far_test', cfg: elsewhere }, { key: 'lsze_prod', cfg }],
          fetch,
          log,
          sleep: noSleep(),
        });
        expect([...results.keys()]).toEqual(['lsze_test', 'far_test', 'lsze_prod']);
        const kinds = key => results.get(key).detections.map(d => [d.kind, d.address]);
        expect(kinds('lsze_test')).toEqual(EXPECTED_KINDS);
        expect(kinds('lsze_prod')).toEqual(EXPECTED_KINDS);
        expect(results.get('far_test')).toEqual({
          detections: [],
          coverage: { kind: 'utc_day', utcDay: DATE, complete: true, scannedTraces: 4, aircraft: 0 },
        });
        const downloads = fetch.calls.filter(c => c.url.includes('/download/'));
        expect(downloads.map(c => c.url.slice(-2))).toEqual(['aa', 'ab']);
        expect(fetch.calls.filter(c => c.url === API)).toHaveLength(1);
        expect(log.mock.calls.map(call => call[0]).filter(line => /aircraft near the field/.test(line)))
          .toEqual([
            expect.stringMatching(/^adsb 2026-07-14 lsze_test: .* 2 aircraft/),
            expect.stringMatching(/^adsb 2026-07-14 far_test: .* 0 aircraft/),
            expect.stringMatching(/^adsb 2026-07-14 lsze_prod: .* 2 aircraft/),
          ]);
      });

      it('needs at least one target', async () => {
        const fetch = jest.fn();
        await expect(runAdsbTargets({ date: DATE, targets: [], fetch })).rejects.toThrow(/at least one target/);
        expect(fetch).not.toHaveBeenCalled();
      });
    });

    describe('runAdsb', () => {
      const archive = buildArchive(DATE);

      const kindsOf = detections => detections.map(d => [d.kind, d.address]);

      it('extracts and detects across two parts split inside a header', async () => {
        const fetch = archiveFetch(DATE, { parts: archive.parts, chunkSize: 777 });
        const sleep = noSleep();
        const log = jest.fn();
        const result = await runAdsb({ date: DATE, cfg, fetch, log, sleep });
        expect(kindsOf(result.detections)).toEqual(EXPECTED_KINDS);
        expect(result.detections[0]).toMatchObject({
          registration: 'HBTST1', aircraftType: 'C172', runway: '30', sector: 'W', addressType: 'icao',
        });
        expect(result.detections[1]).not.toHaveProperty('registration');
        expect(result.detections[1]).toMatchObject({ runway: '30', sector: 'N' });
        expect(result.coverage).toEqual({
          kind: 'utc_day', utcDay: DATE, complete: true, scannedTraces: 4, aircraft: 2,
        });
        expect(sleep).not.toHaveBeenCalled();
        const downloads = fetch.calls.filter(c => c.url.includes('/download/'));
        expect(downloads.map(c => c.url.slice(-2))).toEqual(['aa', 'ab']);
        downloads.forEach(c => expect(c.init.headers).not.toHaveProperty('Authorization'));
        expect(log.mock.calls.join('\n')).not.toMatch(/HBTST1/);
      });

      it('resumes an interrupted part with a Range request', async () => {
        const failAt = Math.floor(archive.parts[0].length / 2);
        const sleep = noSleep();
        const fetch = archiveFetch(DATE, {
          parts: archive.parts,
          bodyFor: (index, init, attempt) => {
            const part = archive.parts[index];
            if (index !== 0) {
              return null;
            }
            if (attempt === 1) {
              return response(200, { body: failingBody(tar.chunked(part, [1000]), failAt) });
            }
            const start = Number(/bytes=(\d+)-/.exec(init.headers.Range)[1]);
            return response(206, {
              body: tar.asyncChunks(tar.chunked(part.subarray(start), [500])),
              headers: { 'Content-Range': `bytes ${start}-${part.length - 1}/${part.length}` },
            });
          },
        });
        const result = await runAdsb({ date: DATE, cfg, fetch, sleep });
        expect(kindsOf(result.detections)).toEqual(EXPECTED_KINDS);
        const resumed = fetch.calls.filter(c => c.init.headers && c.init.headers.Range);
        expect(resumed.map(c => c.init.headers.Range)).toEqual([`bytes=${failAt}-`]);
        expect(sleep.mock.calls).toEqual([[5000]]);
      });

      it('retries the whole run when the server ignores the Range header', async () => {
        const sleep = noSleep();
        let runs = 0;
        const fetch = archiveFetch(DATE, {
          parts: archive.parts,
          bodyFor: (index, init) => {
            if (index !== 0) {
              return null;
            }
            if (!init.headers.Range) {
              runs += 1;
            }
            if (runs === 1 && !init.headers.Range) {
              return response(200, { body: failingBody(tar.chunked(archive.parts[0], [300]), 700) });
            }
            return init.headers.Range ? response(200, { body: [archive.parts[0]] }) : null;
          },
        });
        const result = await runAdsb({ date: DATE, cfg, fetch, sleep });
        expect(kindsOf(result.detections)).toEqual(EXPECTED_KINDS);
        expect(sleep.mock.calls).toEqual([[5000], [60000]]);
      });

      it('retries the whole run after three failed resumes', async () => {
        const sleep = noSleep();
        let firstRun = true;
        const fetch = archiveFetch(DATE, {
          parts: archive.parts,
          bodyFor: (index, init) => {
            if (index !== 0 || !firstRun) {
              return null;
            }
            if (init.headers.Range) {
              return response(503, { text: 'busy' });
            }
            return response(200, { body: failingBody(tar.chunked(archive.parts[0], [300]), 700) });
          },
        });
        sleep.mockImplementation(async ms => {
          if (ms === 60000) {
            firstRun = false;
          }
        });
        const result = await runAdsb({ date: DATE, cfg, fetch, sleep });
        expect(kindsOf(result.detections)).toEqual(EXPECTED_KINDS);
        expect(sleep.mock.calls).toEqual([[5000], [15000], [45000], [60000]]);
      });

      it('throws when every whole-run attempt fails', async () => {
        const sleep = noSleep();
        const fetch = archiveFetch(DATE, {
          parts: archive.parts,
          bodyFor: (index, init) => (index === 1 ? response(500, { text: 'down' }) : null),
        });
        await expect(runAdsb({ date: DATE, cfg, fetch, sleep })).rejects.toThrow(/HTTP 500/);
        const partRetries = [[5000], [15000], [45000]];
        expect(sleep.mock.calls).toEqual([...partRetries, [60000], ...partRetries, [60000], ...partRetries]);
      });

      it('fails on a truncated archive', async () => {
        const sleep = noSleep();
        const fetch = archiveFetch(DATE, { parts: [archive.parts[0], archive.parts[1].subarray(0, 600)] });
        await expect(runAdsb({ date: DATE, cfg, fetch, sleep })).rejects.toThrow('truncated tar');
        expect(sleep).toHaveBeenCalledTimes(2);
      });

      it('passes NOT_PUBLISHED through without retrying', async () => {
        const sleep = noSleep();
        const fetch = recordingFetch(() => response(404, { text: '' }));
        await expect(runAdsb({ date: DATE, cfg, fetch, sleep })).rejects.toMatchObject({ code: 'NOT_PUBLISHED' });
        expect(sleep).not.toHaveBeenCalled();
      });

      it('drops detections of the next local day found in the archive', async () => {
        // UTC day 07-14 holds 22:00Z-24:00Z, i.e. local 07-15 00:00-02:00 in summer
        const dayStartS = Date.parse(`${DATE}T00:00:00Z`) / 1000;
        const b = new T.TraceBuilder({ start: dayStartS + 22.5 * 3600, at: [-150, 200], seed: 5 });
        b.hold(40);
        T.takeoff(b, '30');
        T.departTo(b, 300);
        const late = tar.archive([tar.entry({
          name: './traces/05/trace_full_4b0005.json',
          data: JSON.stringify(T.readsbTrace({ icao: '4b0005', dayStartS, points: b.points() })),
        })]);
        const fetch = archiveFetch(DATE, { parts: [late.subarray(0, 700), late.subarray(700)] });
        const log = jest.fn();
        const result = await runAdsb({ date: DATE, cfg, fetch, sleep: noSleep(), log });
        expect(result.detections).toEqual([]);
        expect(result.coverage).toMatchObject({ scannedTraces: 1, aircraft: 1 });
        expect(log.mock.calls.join('\n')).toMatch(/"otherDate":1/);
      });
    });
  });
});
