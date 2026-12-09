/** @jest-environment node */
'use strict';

const { parseTar } = require('./tar');
const tar = require('./testing/tarBuilder');
const { mulberry32 } = require('../../functions/reports/airstat/testing/mulberry32');

async function collect(source, options) {
  const entries = [];
  for await (const entry of parseTar(source, options)) {
    entries.push({ name: entry.name, size: entry.size, data: entry.data.toString('latin1') });
  }
  return entries;
}

const LONG = `./traces/ab/${'x'.repeat(120)}/trace_full_4b0001.json`;
const PAX = `./traces/cd/${'y'.repeat(130)}/trace_full_4b0002.json`;

const SAMPLE = tar.archive([
  tar.directory('./traces/'),
  tar.entry({ name: './traces/01/trace_full_4b0001.json', data: 'hello' }),
  tar.entry({ name: 'empty.json', data: '' }),
  tar.entry({ name: 'exact.json', data: 'z'.repeat(512) }),
  tar.longName(LONG),
  tar.entry({ name: '././@LongLink', data: 'long' }),
  tar.paxPath(PAX),
  tar.entry({ name: 'PaxHeaders/ignored', data: 'pax' }),
  tar.entry({ name: 'trace_full_4b0003.json', prefix: 'globe/traces/03', data: 'prefixed' }),
  tar.entry({ name: 'big.bin', data: 'b'.repeat(700), base256: true }),
  tar.entry({ name: 'gnu.json', data: 'gnu', ustar: false }),
], { trailing: 1024 });

const EXPECTED = [
  { name: './traces/01/trace_full_4b0001.json', size: 5, data: 'hello' },
  { name: 'empty.json', size: 0, data: '' },
  { name: 'exact.json', size: 512, data: 'z'.repeat(512) },
  { name: LONG, size: 4, data: 'long' },
  { name: PAX, size: 3, data: 'pax' },
  { name: 'globe/traces/03/trace_full_4b0003.json', size: 8, data: 'prefixed' },
  { name: 'big.bin', size: 700, data: 'b'.repeat(700) },
  { name: 'gnu.json', size: 3, data: 'gnu' },
];

describe('tasks', () => {
  describe('movementDetection/tar', () => {
    it('reads regular files, long names, pax paths and prefixes; skips directories', async () => {
      expect(await collect([SAMPLE])).toEqual(EXPECTED);
    });

    it.each([
      ['1-byte', [1]],
      ['511-byte', [511]],
      ['513-byte', [513]],
    ])('handles %s chunks', async (label, sizes) => {
      expect(await collect(tar.asyncChunks(tar.chunked(SAMPLE, sizes)))).toEqual(EXPECTED);
    });

    it('handles random chunk sizes as Buffers and as plain Uint8Arrays', async () => {
      for (const seed of [1, 2, 3]) {
        const rng = mulberry32(seed);
        const sizes = () => 1 + Math.floor(rng() * 1500);
        expect(await collect(tar.asyncChunks(tar.chunked(SAMPLE, sizes)))).toEqual(EXPECTED);
        const rng2 = mulberry32(seed);
        const uint8 = tar.chunked(SAMPLE, () => 1 + Math.floor(rng2() * 1500), { uint8: true });
        expect(Buffer.isBuffer(uint8[0])).toBe(false);
        expect(await collect(tar.asyncChunks(uint8))).toEqual(EXPECTED);
      }
    });

    it('accepts a sync iterable and skips empty chunks', async () => {
      const chunks = tar.chunked(SAMPLE, [100]);
      chunks.splice(3, 0, Buffer.alloc(0), new Uint8Array(0));
      expect(await collect(chunks)).toEqual(EXPECTED);
    });

    it('does not buffer unwanted entries', async () => {
      const seen = [];
      const wantEntry = header => {
        seen.push(header);
        return header.name.includes('trace_full_');
      };
      const entries = await collect([SAMPLE], { wantEntry });
      expect(entries.map(e => e.name)).toEqual([EXPECTED[0].name, LONG, PAX, EXPECTED[5].name]);
      expect(seen.map(h => h.name)).toEqual(EXPECTED.map(e => e.name));
      expect(seen[0]).toEqual({ name: EXPECTED[0].name, size: 5, type: 'file' });
    });

    it('skips entries larger than maxEntryBytes', async () => {
      const entries = await collect([SAMPLE], { maxEntryBytes: 600 });
      expect(entries.map(e => e.name)).not.toContain('big.bin');
      expect(entries).toHaveLength(EXPECTED.length - 1);
    });

    it('stops at the end marker and closes the source', async () => {
      let closed = false;
      async function* source() {
        try {
          yield SAMPLE;
          yield Buffer.from('garbage after the end marker');
        } finally {
          closed = true;
        }
      }
      expect(await collect(source())).toEqual(EXPECTED);
      expect(closed).toBe(true);
    });

    it('accepts a single end block at the end of the stream', async () => {
      const one = tar.archive([tar.entry({ name: 'a', data: 'x' })], { endBlocks: 1 });
      expect(await collect([one])).toEqual([{ name: 'a', size: 1, data: 'x' }]);
    });

    it.each([
      ['inside a header', 300],
      ['inside entry data', 520],
      ['inside the padding', 1200],
      ['between entries', 1536],
      ['before the end marker', 2560],
      ['with no data at all', 0],
    ])('throws on a stream truncated %s', async (label, length) => {
      const data = tar.archive([
        tar.entry({ name: 'a.json', data: 'q'.repeat(600) }),
        tar.entry({ name: 'b.json', data: 'r' }),
      ]);
      await expect(collect([data.subarray(0, length)])).rejects.toThrow('truncated tar');
    });

    it('throws on a corrupt header', async () => {
      const data = Buffer.from(SAMPLE);
      data[600] ^= 0xff;
      await expect(collect([data])).rejects.toThrow('invalid tar header');
    });
  });
});
