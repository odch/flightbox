/** @jest-environment node */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { main, parseArgs } = require('./run');
const { lszeServerConfig } = require('./testing/lszeConfig');
const { loadJobConfig } = require('./config');
const { response } = require('./testing/fakeFetch');
const { buildArchive, archiveFetch } = require('./testing/archive');

const KEY = 'fbx_secret_key_123';
const BASE = ['--project', 'lsze', '--env', 'test'];
const configLoader = (options = {}) => jest.fn(opts => loadJobConfig({ ...opts, build: () => lszeServerConfig(options) }));

const archives = {};
const archiveOf = date => {
  archives[date] = archives[date] || buildArchive(date);
  return archives[date];
};

// Serves the synthetic archive of any date, the OGN logbook (that of
// 2026-07-14; other days are empty) and the API.
function fakeServer({ ingest = () => response(200, { json: { stored: 2, carried: 0, superseded: 0, removed: 0 } }), logbook } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.includes('/v1/movement-detections/')) {
      return ingest(url, init);
    }
    if (url.startsWith('https://flightbook.glidernet.org/')) {
      const book = url.endsWith('/2026-07-14') ? logbook : { devices: [], flights: [] };
      return response(200, { text: JSON.stringify(book) });
    }
    const match = /(\d{4})\.(\d{2})\.(\d{2})-planes/.exec(url);
    if (!match) {
      return response(404, { text: '' });
    }
    const date = `${match[1]}-${match[2]}-${match[3]}`;
    return archiveFetch(date, { parts: archiveOf(date).parts })(url, init);
  };
  fetch.calls = calls;
  fetch.puts = () => calls.filter(c => c.init.method === 'PUT');
  return fetch;
}

function setup({
  argv,
  env = { MOVEMENT_DETECTION_TOKEN: KEY },
  now = '2026-07-15T05:37:00Z',
  loadConfig = configLoader(),
  listTargets = jest.fn(() => []),
  fetch = fakeServer(),
}) {
  const log = jest.fn();
  const sleep = jest.fn(async () => {});
  const run = () => main(argv, { fetch, now: () => Date.parse(now), log, sleep, env, loadConfig, listTargets });
  return { run, fetch, log, sleep, loadConfig, listTargets, logged: () => log.mock.calls.map(c => c.join(' ')).join('\n') };
}

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'md-run-'));
const target = (key, cfg = lszeServerConfig()) => {
  const [project, env] = key.split('_');
  return { key, project, env, cfg: loadJobConfig({ project, env, build: () => cfg }) };
};

const at = iso => Date.parse(iso) / 1000;
const LOGBOOK = {
  devices: [{ address: 'DD1234', aircraft: 'ASK 21', aircraft_type: 1, device_type: 'F', identified: true, tracked: true, registration: 'HB-TST2' }],
  flights: [{ device: 0, start_tsp: at('2026-07-14T10:00:00Z'), start_q: 30, stop_tsp: at('2026-07-14T10:30:00Z'), stop_q: 30, tow: 1, towing: false }],
};

describe('tasks', () => {
  describe('movementDetection/run', () => {
    describe('parseArgs', () => {
      it('parses all options in both forms', () => {
        expect(parseArgs([...BASE, '--source=adsb', '--date', '2026-07-14', '--expect-firebase-project', 'lsze-test', '--dry-run', '--out', 'x.json']))
          .toEqual({
            project: 'lsze', env: 'test', source: 'adsb', date: '2026-07-14',
            expectFirebaseProject: 'lsze-test', dryRun: true, all: false, out: 'x.json',
          });
      });

      it('parses --all and --in', () => {
        expect(parseArgs(['--all', '--source', 'adsb', '--out-dir', 'payloads', '--date=2026-07-14']))
          .toEqual({ all: true, dryRun: false, source: 'adsb', outDir: 'payloads', date: '2026-07-14' });
        expect(parseArgs(['--all', '--source', 'adsb', '--dry-run'])).toMatchObject({ all: true, dryRun: true });
        expect(parseArgs([...BASE, '--source', 'adsb', '--in', 'payloads/lsze_test.json']))
          .toMatchObject({ project: 'lsze', in: 'payloads/lsze_test.json', all: false });
      });

      it.each([
        [['--all', '--source', 'adsb'], '--all needs --out-dir or --dry-run'],
        [['--all', '--source', 'ogn', '--dry-run'], '--all needs --source adsb'],
        [['--all', '--source', 'adsb', '--dry-run', '--project', 'lsze'], '--project cannot be used with --all'],
        [['--all', '--source', 'adsb', '--dry-run', '--env', 'test'], '--env cannot be used with --all'],
        [['--all', '--source', 'adsb', '--dry-run', '--out', 'x'], '--out cannot be used with --all'],
        [['--all', '--source', 'adsb', '--dry-run', '--in', 'x'], '--in cannot be used with --all'],
        [['--all', '--source', 'adsb', '--dry-run', '--expect-firebase-project', 'x'], '--expect-firebase-project cannot be used with --all'],
        [[...BASE, '--source', 'adsb', '--out-dir', 'x'], '--out-dir needs --all'],
        [[...BASE, '--source', 'adsb', '--in', 'x', '--date', '2026-07-14'], '--in cannot be used with --date'],
        [[...BASE, '--source', 'adsb', '--in', 'x', '--out', 'y'], '--in cannot be used with --out'],
      ])('rejects %p', (argv, message) => {
        expect(() => parseArgs(argv)).toThrow(message);
      });

      it.each([
        [['--env', 'test', '--source', 'adsb']],
        [['--project', 'lsze', '--env', 'staging', '--source', 'adsb']],
        [[...BASE, '--source', 'radar']],
        [[...BASE, '--source', 'adsb', '--bogus']],
        [[...BASE, '--source']],
        [[...BASE, '--source', 'adsb', '--source', 'ogn']],
        [[...BASE, '--source', '--dry-run']],
      ])('rejects %p', argv => {
        expect(() => parseArgs(argv)).toThrow();
      });
    });

    it('returns 2 on a usage error without loading the config', async () => {
      const t = setup({ argv: ['--project', 'lsze'] });
      await expect(t.run()).resolves.toBe(2);
      expect(t.loadConfig).not.toHaveBeenCalled();
      expect(t.logged()).toMatch(/Usage:/);
    });

    it('exits 0 without fetching when the project is disabled', async () => {
      const t = setup({ argv: [...BASE, '--source', 'adsb'], loadConfig: configLoader({ enabled: false }) });
      await expect(t.run()).resolves.toBe(0);
      expect(t.fetch.calls).toHaveLength(0);
      expect(t.logged()).toMatch('movement detection disabled for lsze/test');
    });

    it('exits 0 when the source is disabled', async () => {
      const loadConfig = jest.fn(() => {
        const cfg = loadJobConfig({ project: 'lsze', env: 'test', build: () => lszeServerConfig() });
        cfg.detection.ogn.enabled = false;
        return cfg;
      });
      const t = setup({ argv: [...BASE, '--source', 'ogn'], loadConfig });
      await expect(t.run()).resolves.toBe(0);
      expect(t.fetch.calls).toHaveLength(0);
      expect(t.logged()).toMatch('source disabled');
    });

    it('exits 1 on a config error or project mismatch', async () => {
      const t = setup({
        argv: [...BASE, '--source', 'adsb', '--expect-firebase-project', 'lsze-prod'],
      });
      await expect(t.run()).resolves.toBe(1);
      expect(t.loadConfig).toHaveBeenCalledWith({ project: 'lsze', env: 'test', expectFirebaseProject: 'lsze-prod' });
      expect(t.fetch.calls).toHaveLength(0);
    });

    it('returns 2 without the service token', async () => {
      const t = setup({ argv: [...BASE, '--source', 'adsb'], env: {} });
      await expect(t.run()).resolves.toBe(2);
      expect(t.fetch.calls).toHaveLength(0);
    });

    it('detects the previous UTC day and PUTs it (ADS-B happy path)', async () => {
      const t = setup({ argv: [...BASE, '--source', 'adsb'], env: { MOVEMENT_DETECTION_TOKEN: KEY, GITHUB_TOKEN: 'gh' } });
      await expect(t.run()).resolves.toBe(0);
      const puts = t.fetch.puts();
      expect(puts).toHaveLength(1);
      expect(puts[0].url).toBe('https://europe-west1-lsze-test.cloudfunctions.net/api/v1/movement-detections/2026-07-14/adsb');
      expect(puts[0].init.headers.Authorization).toBe(`Bearer ${KEY}`);
      const body = JSON.parse(puts[0].init.body);
      expect(body).toMatchObject({ schemaVersion: 1, aerodrome: 'LSZE', date: '2026-07-14', source: 'adsb' });
      expect(body.coverage).toEqual({ kind: 'utc_day', utcDay: '2026-07-14', complete: true, scannedTraces: 4, aircraft: 2 });
      expect(body.detections.map(d => d.kind)).toEqual(['takeoff', 'landing']);
      const api = t.fetch.calls.find(c => c.url.startsWith('https://api.github.com/'));
      expect(api.init.headers.Authorization).toBe('Bearer gh');
      expect(t.logged()).not.toContain(KEY);
      expect(t.logged()).not.toContain('HBTST1');
    });

    it('uses FLIGHTBOX_API_URL when set', async () => {
      const t = setup({
        argv: [...BASE, '--source', 'adsb', '--date', '2026-07-10'],
        env: { MOVEMENT_DETECTION_TOKEN: KEY, FLIGHTBOX_API_URL: 'http://localhost:5001/api' },
      });
      await expect(t.run()).resolves.toBe(0);
      expect(t.fetch.puts()[0].url).toBe('http://localhost:5001/api/v1/movement-detections/2026-07-10/adsb');
    });

    it('PUTs each day of an ADS-B range', async () => {
      const t = setup({ argv: [...BASE, '--source', 'adsb', '--date', '2026-07-10..2026-07-12'] });
      await expect(t.run()).resolves.toBe(0);
      expect(t.fetch.puts().map(c => c.url.slice(-15))).toEqual(['2026-07-10/adsb', '2026-07-11/adsb', '2026-07-12/adsb']);
    });

    it('returns 3 when the archive is not published', async () => {
      const fetch = fakeServer();
      const notYet = async (url, init) => (url.startsWith('https://api.github.com/')
        ? response(404, { json: { message: 'Not Found' } })
        : fetch(url, init));
      const t = setup({ argv: [...BASE, '--source', 'adsb'], fetch: notYet });
      await expect(t.run()).resolves.toBe(3);
      expect(fetch.puts()).toHaveLength(0);
    });

    it('returns 1 when the upload is rejected', async () => {
      const fetch = fakeServer({ ingest: () => response(400, { json: { error: 'invalid_request', field: 'date', message: 'x' } }) });
      const t = setup({ argv: [...BASE, '--source', 'adsb'], fetch });
      await expect(t.run()).resolves.toBe(1);
      expect(t.logged()).toMatch(/field="date"/);
    });

    it('does not PUT on a dry run and writes --out', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-run-'));
      const out = path.join(dir, 'payload.json');
      try {
        const t = setup({ argv: [...BASE, '--source', 'adsb', '--dry-run', '--out', out], env: {} });
        await expect(t.run()).resolves.toBe(0);
        expect(t.fetch.puts()).toHaveLength(0);
        const payload = JSON.parse(fs.readFileSync(out, 'utf8'));
        expect(payload.detections).toHaveLength(2);
        expect(t.logged()).toMatch(/dry run adsb 2026-07-14: 2 detections/);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('fetches yesterday and today from OGN and PUTs both', async () => {
      const fetch = fakeServer({ logbook: LOGBOOK });
      const t = setup({ argv: [...BASE, '--source', 'ogn'], now: '2026-07-14T21:07:00Z', fetch });
      await expect(t.run()).resolves.toBe(0);
      expect(fetch.calls.filter(c => c.url.startsWith('https://flightbook.glidernet.org/')).map(c => c.url)).toEqual([
        'https://flightbook.glidernet.org/api/logbook/LSZE/2026-07-13',
        'https://flightbook.glidernet.org/api/logbook/LSZE/2026-07-14',
      ]);
      expect(fetch.puts().map(c => c.url)).toEqual([
        expect.stringMatching(/\/2026-07-13\/ogn$/),
        expect.stringMatching(/\/2026-07-14\/ogn$/),
      ]);
      expect(JSON.parse(fetch.puts()[0].init.body).detections).toEqual([]);
      const body = JSON.parse(fetch.puts()[1].init.body);
      expect(body.coverage).toEqual({
        kind: 'fetched', fetchedAt: '2026-07-14T21:07:00.000Z', complete: true, flights: 1, devicesDropped: 0,
      });
      expect(body.detections.map(d => [d.kind, d.towed, d.registration])).toEqual([
        ['takeoff', true, 'HBTST2'],
        ['landing', true, 'HBTST2'],
      ]);
    });

    it('returns 2 without fetching for an OGN day older than 24 h', async () => {
      const t = setup({ argv: [...BASE, '--source', 'ogn', '--date', '2026-07-12'], now: '2026-07-14T21:07:00Z' });
      await expect(t.run()).resolves.toBe(2);
      expect(t.fetch.calls).toHaveLength(0);
      expect(t.logged()).toMatch('OGN data older than 24 h cannot be fetched');
    });

    it('returns 2 for an OGN range', async () => {
      const t = setup({ argv: [...BASE, '--source', 'ogn', '--date', '2026-07-13..2026-07-14'], now: '2026-07-14T21:07:00Z' });
      await expect(t.run()).resolves.toBe(2);
      expect(t.fetch.calls).toHaveLength(0);
    });

    it('returns 1 when the logbook cannot be fetched', async () => {
      const t = setup({
        argv: [...BASE, '--source', 'ogn'],
        now: '2026-07-14T21:07:00Z',
        fetch: async () => response(500, { text: '' }),
      });
      await expect(t.run()).resolves.toBe(1);
    });

    it('never logs summary fields from the API response', async () => {
      const fetch = fakeServer({
        ingest: () => response(200, {
          json: { stored: 2, carried: 1, superseded: 0, removed: 0, summary: { matched: 7, missing: 3, notDetected: 1 } },
        }),
      });
      const t = setup({ argv: [...BASE, '--source', 'adsb'], fetch });
      await expect(t.run()).resolves.toBe(0);
      expect(t.logged()).toMatch(/stored=2 carried=1/);
      expect(t.logged()).not.toMatch(/summary|matched|missing|notDetected/);
    });
    describe('--all', () => {
      it('downloads the archive once and writes one file per target', async () => {
        const dir = tmpDir();
        try {
          const listTargets = jest.fn(() => [target('lsze_test'), target('lsze_production')]);
          const t = setup({ argv: ['--all', '--source', 'adsb', '--out-dir', path.join(dir, 'payloads')], env: {}, listTargets });
          await expect(t.run()).resolves.toBe(0);
          expect(listTargets).toHaveBeenCalledWith('adsb');
          expect(t.loadConfig).not.toHaveBeenCalled();
          expect(t.fetch.puts()).toHaveLength(0);
          const downloads = t.fetch.calls.filter(c => c.url.includes('/download/'));
          expect(downloads.map(c => c.url.slice(-2))).toEqual(['aa', 'ab']);
          expect(fs.readdirSync(path.join(dir, 'payloads')).sort()).toEqual(['lsze_production.json', 'lsze_test.json']);
          const payload = JSON.parse(fs.readFileSync(path.join(dir, 'payloads', 'lsze_test.json'), 'utf8'));
          expect(payload).toMatchObject({ aerodrome: 'LSZE', source: 'adsb', date: '2026-07-14' });
          expect(payload.detections).toHaveLength(2);
          expect(t.logged()).toMatch('adsb targets: lsze_test, lsze_production');
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });

      it('writes the days of a range as a list', async () => {
        const dir = tmpDir();
        try {
          const t = setup({
            argv: ['--all', '--source', 'adsb', '--out-dir', dir, '--date', '2026-07-12..2026-07-13'],
            listTargets: () => [target('lsze_test')],
          });
          await expect(t.run()).resolves.toBe(0);
          const payloads = JSON.parse(fs.readFileSync(path.join(dir, 'lsze_test.json'), 'utf8'));
          expect(payloads.map(p => p.date)).toEqual(['2026-07-12', '2026-07-13']);
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });

      it('logs the detections of each target on a dry run', async () => {
        const t = setup({ argv: ['--all', '--source', 'adsb', '--dry-run'], listTargets: () => [target('lsze_test')] });
        await expect(t.run()).resolves.toBe(0);
        expect(t.logged()).toMatch(/dry run adsb 2026-07-14 lsze_test: 2 detections/);
      });

      it('exits 0 without fetching when no target is enabled', async () => {
        const t = setup({ argv: ['--all', '--source', 'adsb', '--dry-run'] });
        await expect(t.run()).resolves.toBe(0);
        expect(t.fetch.calls).toHaveLength(0);
        expect(t.logged()).toMatch('no project/env has ADS-B movement detection enabled');
      });

      it('exits 1 when an enabled config is invalid', async () => {
        const listTargets = () => {
          throw new Error('Invalid server config for project "lsze"');
        };
        const t = setup({ argv: ['--all', '--source', 'adsb', '--dry-run'], listTargets });
        await expect(t.run()).resolves.toBe(1);
        expect(t.fetch.calls).toHaveLength(0);
      });

      it('returns 3 when the archive is not published', async () => {
        const t = setup({
          argv: ['--all', '--source', 'adsb', '--dry-run'],
          listTargets: () => [target('lsze_test')],
          fetch: async () => response(404, { text: '' }),
        });
        await expect(t.run()).resolves.toBe(3);
      });
    });

    describe('--in', () => {
      const writeAll = async dir => {
        const t = setup({ argv: ['--all', '--source', 'adsb', '--out-dir', dir], listTargets: () => [target('lsze_test')] });
        await expect(t.run()).resolves.toBe(0);
        return path.join(dir, 'lsze_test.json');
      };

      it('uploads the payload of an --out-dir file without fetching', async () => {
        const dir = tmpDir();
        try {
          const file = await writeAll(dir);
          const t = setup({ argv: [...BASE, '--source', 'adsb', '--in', file] });
          await expect(t.run()).resolves.toBe(0);
          expect(t.fetch.calls.filter(c => !c.url.includes('/v1/movement-detections/'))).toHaveLength(0);
          expect(t.fetch.puts().map(c => c.url)).toEqual([
            'https://europe-west1-lsze-test.cloudfunctions.net/api/v1/movement-detections/2026-07-14/adsb',
          ]);
          expect(JSON.parse(t.fetch.puts()[0].init.body)).toEqual(JSON.parse(fs.readFileSync(file, 'utf8')));
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });

      it('refuses a file of another aerodrome or source', async () => {
        const dir = tmpDir();
        try {
          const file = await writeAll(dir);
          const other = path.join(dir, 'other.json');
          fs.writeFileSync(other, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), aerodrome: 'LSZT' }));
          const t = setup({ argv: [...BASE, '--source', 'adsb', '--in', other] });
          await expect(t.run()).resolves.toBe(1);
          expect(t.logged()).toMatch('holds adsb detections of LSZT, not adsb detections of LSZE');
          const ogn = setup({ argv: [...BASE, '--source', 'ogn', '--in', file] });
          await expect(ogn.run()).resolves.toBe(1);
          expect(ogn.logged()).toMatch('not ogn detections of LSZE');
          expect(t.fetch.puts()).toHaveLength(0);
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });

      it('exits 1 when the file is missing or holds no payload', async () => {
        const dir = tmpDir();
        try {
          const missing = setup({ argv: [...BASE, '--source', 'adsb', '--in', path.join(dir, 'none.json')] });
          await expect(missing.run()).resolves.toBe(1);
          expect(missing.logged()).toMatch('cannot read');
          fs.writeFileSync(path.join(dir, 'empty.json'), '[]');
          const empty = setup({ argv: [...BASE, '--source', 'adsb', '--in', path.join(dir, 'empty.json')] });
          await expect(empty.run()).resolves.toBe(1);
          fs.writeFileSync(path.join(dir, 'bad.json'), '{"a":1}');
          const bad = setup({ argv: [...BASE, '--source', 'adsb', '--in', path.join(dir, 'bad.json')] });
          await expect(bad.run()).resolves.toBe(1);
          expect(bad.logged()).toMatch('does not hold detection payloads');
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });

      it('does not read the file when the project is disabled', async () => {
        const t = setup({ argv: [...BASE, '--source', 'adsb', '--in', '/nonexistent.json'], loadConfig: configLoader({ enabled: false }) });
        await expect(t.run()).resolves.toBe(0);
      });
    });
  });
});
