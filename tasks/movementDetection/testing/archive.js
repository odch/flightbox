'use strict';

// A synthetic adsb.lol day archive (two tar parts) and a fake fetch serving
// it like the GitHub release API and download CDN.

const zlib = require('zlib');
const tar = require('./tarBuilder');
const T = require('./traces');
const { response } = require('./fakeFetch');

const tagOf = date => `v${date.replace(/-/g, '.')}-planes-readsb-prod-0`;

function departure(start, seed) {
  const b = new T.TraceBuilder({ start, at: [-150, 200], seed });
  b.hold(40);
  T.takeoff(b, '30');
  T.departTo(b, 300);
  return b.points();
}

function arrival(start, seed) {
  const b = new T.TraceBuilder({ start, seed });
  T.arriveFrom(b, 10, '30');
  T.final(b, '30');
  T.fullStop(b, '30');
  return b.points();
}

// Far away (Zurich area): fails the quick filter.
function farAway(start) {
  const b = new T.TraceBuilder({ start, at: [40000, -40000], seed: 9 });
  b.agl = 3000;
  b.move([42000, -42000], { durationS: 120, gs: 120 });
  return b.points();
}

/**
 * Members: a gzip departure (4b0001, registration 'HB-TST1'), a plain-JSON
 * arrival (4b0002, no registration), a far-away trace, a non-ICAO '~'
 * trace near the field, a directory and a non-trace file.
 */
function buildArchive(date) {
  const dayStartS = Date.parse(`${date}T00:00:00Z`) / 1000;
  const json = (icao, points, extra) =>
    Buffer.from(JSON.stringify(T.readsbTrace({ icao, dayStartS, points, ...extra })));
  const entries = [
    tar.directory('./traces/01/'),
    tar.entry({
      name: './traces/01/trace_full_4b0001.json',
      data: zlib.gzipSync(json('4b0001', departure(dayStartS + 8 * 3600, 1), { registration: 'HB-TST1', type: 'C172' })),
    }),
    tar.entry({ name: './heatmap/00.bin.ttf', data: 'not a trace' }),
    tar.entry({
      name: './traces/02/trace_full_4b0002.json',
      data: json('4b0002', arrival(dayStartS + 10 * 3600, 2)),
    }),
    tar.entry({
      name: './traces/03/trace_full_4b0003.json',
      data: zlib.gzipSync(json('4b0003', farAway(dayStartS + 9 * 3600))),
    }),
    tar.entry({
      name: './traces/04/trace_full_~abc123.json',
      data: zlib.gzipSync(json('~abc123', departure(dayStartS + 11 * 3600, 3))),
    }),
  ];
  const whole = tar.archive(entries, { trailing: 2048 });
  // Split in the middle of the third header (the non-trace file).
  const cut = entries[0].length + entries[1].length + 100;
  return { whole, parts: [whole.subarray(0, cut), whole.subarray(cut)], tag: tagOf(date) };
}

const EXPECTED_KINDS = [['takeoff', '4b0001'], ['landing', '4b0002']];

/**
 * Fake fetch for the release API and the downloads. `bodyFor(partIndex,
 * init, attempt)` may override a download response (resume tests).
 */
function archiveFetch(date, { parts, bodyFor, chunkSize = 4096 } = {}) {
  const tag = tagOf(date);
  const year = date.slice(0, 4);
  const api = `https://api.github.com/repos/adsblol/globe_history_${year}/releases/tags/${tag}`;
  const urlOf = suffix => `https://github.com/adsblol/globe_history_${year}/releases/download/${tag}/${tag}.tar.${suffix}`;
  const attempts = {};
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url, init });
    if (url === api) {
      return response(200, {
        json: {
          tag_name: tag,
          assets: [
            { name: `${tag}.tar.ab`, state: 'uploaded', browser_download_url: urlOf('ab') },
            { name: `${tag}.tar.aa`, state: 'uploaded', browser_download_url: urlOf('aa') },
            { name: `${tag}.tar.aa.sha256`, state: 'uploaded', browser_download_url: urlOf('aa.sha256') },
          ],
        },
      });
    }
    const index = ['aa', 'ab'].findIndex(suffix => url === urlOf(suffix));
    if (index === -1) {
      return response(404, { text: 'not found' });
    }
    attempts[index] = (attempts[index] || 0) + 1;
    if (bodyFor) {
      const custom = bodyFor(index, init, attempts[index]);
      if (custom) {
        return custom;
      }
    }
    return response(200, {
      body: tar.asyncChunks(tar.chunked(parts[index], [chunkSize])),
      headers: { 'Content-Length': parts[index].length },
    });
  };
  fetch.calls = calls;
  return fetch;
}

module.exports = { buildArchive, archiveFetch, EXPECTED_KINDS, tagOf };
