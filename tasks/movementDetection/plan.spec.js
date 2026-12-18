/** @jest-environment node */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { main, parseArgs, doneMarkerName, tokenSecretName } = require('./plan');
const { archiveTag } = require('./adsb');
const { response } = require('./testing/fakeFetch');

const REPOSITORY = 'odch/flightbox';
const NOW = '2026-07-15T13:41:00Z'; // candidates 2026-07-12, -13 and -14

const TARGETS = {
  adsb: [
    { key: 'lsze_test', project: 'lsze', env: 'test' },
    { key: 'lsze_production', project: 'lsze', env: 'production' },
    { key: 'lszt_test', project: 'lszt', env: 'test' },
  ],
  ogn: [{ key: 'lsze_test', project: 'lsze', env: 'test' }],
};

// GitHub: the done markers (`markers`: date -> [expired flags]) and the
// published archives (`published`: dates).
function fakeGitHub({ markers = {}, published = [], artifactsStatus = 200, releaseStatus } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url, init });
    const artifacts = /\/repos\/odch\/flightbox\/actions\/artifacts\?name=([^&]+)&/.exec(url);
    if (artifacts) {
      if (artifactsStatus !== 200) {
        return response(artifactsStatus, { text: '' });
      }
      const date = decodeURIComponent(artifacts[1]).slice('movement-detection-adsb-done-'.length);
      const list = (markers[date] || []).map(expired => ({ name: doneMarkerName(date), expired }));
      return response(200, { json: { total_count: list.length, artifacts: list } });
    }
    const release = /\/releases\/tags\/v(\d{4})\.(\d{2})\.(\d{2})-planes/.exec(url);
    if (release) {
      const date = `${release[1]}-${release[2]}-${release[3]}`;
      if (releaseStatus) {
        return response(releaseStatus, { text: '' });
      }
      if (!published.includes(date)) {
        return response(404, { text: '' });
      }
      const tag = archiveTag(date);
      return response(200, { json: { assets: [{ name: `${tag}.tar.aa`, browser_download_url: `https://example.org/${tag}.tar.aa` }] } });
    }
    throw new Error(`unexpected request ${url}`);
  };
  fetch.calls = calls;
  return fetch;
}

const tmpOutput = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'md-plan-')), 'output');

function setup({
  argv = ['--sources', 'adsb,ogn'],
  fetch = fakeGitHub(),
  env = { GITHUB_TOKEN: 'gh', GITHUB_REPOSITORY: REPOSITORY },
  listTargets = jest.fn(source => TARGETS[source]),
  now = NOW,
} = {}) {
  const log = jest.fn();
  const run = () => main(argv, { fetch, now: () => Date.parse(now), log, env, listTargets });
  const logged = () => log.mock.calls.map(c => c.join(' ')).join('\n');
  const outputs = () => Object.fromEntries(log.mock.calls.map(c => c[0])
    .filter(line => /^(adsb_dates|adsb_targets|ogn_targets)=/.test(line))
    .map(line => [line.slice(0, line.indexOf('=')), JSON.parse(line.slice(line.indexOf('=') + 1))]));
  return { run, fetch, log, logged, outputs, listTargets };
}

describe('tasks', () => {
  describe('movementDetection/plan', () => {
    describe('parseArgs', () => {
      it('takes the sources and an optional date', () => {
        expect(parseArgs(['--sources', 'adsb,ogn'])).toEqual({ sources: ['adsb', 'ogn'], date: undefined });
        expect(parseArgs(['--sources=ogn', '--date', '2026-07-14'])).toEqual({ sources: ['ogn'], date: '2026-07-14' });
      });

      it.each([
        [[], '--sources is required'],
        [['--sources', 'radar'], '--sources must be adsb, ogn or adsb,ogn'],
        [['--sources', 'adsb,adsb'], '--sources must be adsb, ogn or adsb,ogn'],
        [['--sources', 'adsb', '--sources', 'ogn'], 'duplicate argument: --sources'],
        [['--sources'], 'missing value for --sources'],
        [['--sources', 'adsb', '--all'], 'unknown argument: --all'],
      ])('rejects %j', (argv, message) => {
        expect(() => parseArgs(argv)).toThrow(message);
      });
    });

    it('names the token secret of a project/env', () => {
      expect(tokenSecretName('lsze', 'test')).toBe('MOVEMENT_DETECTION_TOKEN_LSZE_TEST');
      expect(tokenSecretName('lszt', 'production')).toBe('MOVEMENT_DETECTION_TOKEN_LSZT_PROD');
    });

    it('lists the targets of each source with their token secret', async () => {
      const t = setup();
      await expect(t.run()).resolves.toBe(0);
      expect(t.outputs().adsb_targets).toEqual([
        { key: 'lsze_test', project: 'lsze', env: 'test', secret: 'MOVEMENT_DETECTION_TOKEN_LSZE_TEST' },
        { key: 'lsze_production', project: 'lsze', env: 'production', secret: 'MOVEMENT_DETECTION_TOKEN_LSZE_PROD' },
        { key: 'lszt_test', project: 'lszt', env: 'test', secret: 'MOVEMENT_DETECTION_TOKEN_LSZT_TEST' },
      ]);
      expect(t.outputs().ogn_targets).toEqual([
        { key: 'lsze_test', project: 'lsze', env: 'test', secret: 'MOVEMENT_DETECTION_TOKEN_LSZE_TEST' },
      ]);
    });

    it('finds the published days of the last 3 without a done marker', async () => {
      const fetch = fakeGitHub({ markers: { '2026-07-12': [false] }, published: ['2026-07-12', '2026-07-13'] });
      const t = setup({ fetch });
      await expect(t.run()).resolves.toBe(0);
      expect(t.outputs().adsb_dates).toEqual(['2026-07-13']);
      expect(t.logged()).toMatch('adsb 2026-07-12: done');
      expect(t.logged()).toMatch('adsb 2026-07-13: due');
      expect(t.logged()).toMatch('adsb 2026-07-14: ADS-B archive v2026.07.14-planes-readsb-prod-0 is not published yet');
      // A done day needs no archive lookup.
      expect(fetch.calls.filter(c => c.url.includes('/releases/'))).toHaveLength(2);
      expect(fetch.calls[0].init.headers.Authorization).toBe('Bearer gh');
    });

    it('catches up every published day without a marker, oldest first', async () => {
      const t = setup({ fetch: fakeGitHub({ published: ['2026-07-12', '2026-07-13', '2026-07-14'] }) });
      await expect(t.run()).resolves.toBe(0);
      expect(t.outputs().adsb_dates).toEqual(['2026-07-12', '2026-07-13', '2026-07-14']);
    });

    it('ignores expired markers', async () => {
      const t = setup({ fetch: fakeGitHub({ markers: { '2026-07-14': [true] }, published: ['2026-07-14'] }) });
      await expect(t.run()).resolves.toBe(0);
      expect(t.outputs().adsb_dates).toEqual(['2026-07-14']);
    });

    it('takes the days of --date as they are, done or not', async () => {
      const t = setup({ argv: ['--sources', 'adsb', '--date', '2026-07-01..2026-07-02'] });
      await expect(t.run()).resolves.toBe(0);
      expect(t.outputs().adsb_dates).toEqual(['2026-07-01', '2026-07-02']);
      expect(t.outputs().ogn_targets).toEqual([]);
      expect(t.fetch.calls).toHaveLength(0);
    });

    it('plans no ADS-B for --sources ogn', async () => {
      const t = setup({ argv: ['--sources', 'ogn'] });
      await expect(t.run()).resolves.toBe(0);
      expect(t.outputs()).toMatchObject({ adsb_dates: [], adsb_targets: [] });
      expect(t.outputs().ogn_targets).toHaveLength(1);
      expect(t.listTargets).not.toHaveBeenCalledWith('adsb');
      expect(t.fetch.calls).toHaveLength(0);
    });

    it('looks for no days without an ADS-B target', async () => {
      const t = setup({ listTargets: jest.fn(source => (source === 'adsb' ? [] : TARGETS.ogn)) });
      await expect(t.run()).resolves.toBe(0);
      expect(t.outputs()).toMatchObject({ adsb_dates: [], adsb_targets: [] });
      expect(t.fetch.calls).toHaveLength(0);
    });

    it('appends the outputs to $GITHUB_OUTPUT', async () => {
      const file = tmpOutput();
      try {
        fs.writeFileSync(file, 'earlier=1\n');
        const t = setup({
          fetch: fakeGitHub({ published: ['2026-07-14'], markers: { '2026-07-12': [false], '2026-07-13': [false] } }),
          env: { GITHUB_TOKEN: 'gh', GITHUB_REPOSITORY: REPOSITORY, GITHUB_OUTPUT: file },
          listTargets: jest.fn(source => (source === 'adsb' ? TARGETS.adsb.slice(0, 1) : [])),
        });
        await expect(t.run()).resolves.toBe(0);
        expect(fs.readFileSync(file, 'utf8')).toBe('earlier=1\n'
          + 'adsb_dates=["2026-07-14"]\n'
          + 'adsb_targets=[{"key":"lsze_test","project":"lsze","env":"test","secret":"MOVEMENT_DETECTION_TOKEN_LSZE_TEST"}]\n'
          + 'ogn_targets=[]\n');
      } finally {
        fs.rmSync(path.dirname(file), { recursive: true, force: true });
      }
    });

    it.each([
      [1, 'the artifacts cannot be listed', { fetch: fakeGitHub({ artifactsStatus: 500 }) }, 'artifacts of odch/flightbox: HTTP 500'],
      [1, 'the release lookup fails', { fetch: fakeGitHub({ releaseStatus: 500 }) }, 'HTTP 500'],
      [1, 'the target config is invalid', { listTargets: jest.fn(() => { throw new Error('bad config'); }) }, 'bad config'],
      [2, 'GITHUB_REPOSITORY is missing', { env: { GITHUB_TOKEN: 'gh' } }, 'GITHUB_TOKEN and GITHUB_REPOSITORY are needed'],
      [2, 'the date is invalid', { argv: ['--sources', 'adsb', '--date', '2026-02-30'] }, 'invalid date'],
      [2, 'an argument is unknown', { argv: ['--sources', 'adsb', '--dry-run'] }, 'unknown argument: --dry-run'],
    ])('returns %i without outputs when %s', async (code, name, options, message) => {
      const t = setup(options);
      await expect(t.run()).resolves.toBe(code);
      expect(t.logged()).toMatch(message);
      expect(t.outputs()).toEqual({});
    });
  });
});
