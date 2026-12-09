'use strict';

// Tiny tar writer for specs (ustar headers, GNU long names, pax paths).

const BLOCK = 512;

function writeOctal(buf, offset, length, value) {
  buf.write(value.toString(8).padStart(length - 1, '0') + '\0', offset, length, 'latin1');
}

function header({ name, size, type = '0', prefix = '', ustar = true, base256 = false }) {
  const buf = Buffer.alloc(BLOCK);
  buf.write(name, 0, 100, 'utf8');
  writeOctal(buf, 100, 8, 0o644);
  writeOctal(buf, 108, 8, 0);
  writeOctal(buf, 116, 8, 0);
  if (base256) {
    buf[124] = 0x80;
    let value = size;
    for (let k = 135; k > 124; k -= 1) {
      buf[k] = value % 256;
      value = Math.floor(value / 256);
    }
  } else {
    writeOctal(buf, 124, 12, size);
  }
  writeOctal(buf, 136, 12, 1784000000);
  buf.write(type, 156, 1, 'latin1');
  if (ustar) {
    buf.write('ustar\0', 257, 6, 'latin1');
    buf.write('00', 263, 2, 'latin1');
    buf.write(prefix, 345, 155, 'utf8');
  } else {
    buf.write('ustar  \0', 257, 8, 'latin1');
  }
  buf.fill(0x20, 148, 156);
  let sum = 0;
  for (let k = 0; k < BLOCK; k += 1) {
    sum += buf[k];
  }
  buf.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'latin1');
  return buf;
}

const pad = size => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK);

function entry({ name, data = Buffer.alloc(0), type = '0', prefix, ustar, base256 }) {
  const body = Buffer.isBuffer(data) ? data : Buffer.from(data);
  return Buffer.concat([header({ name, size: body.length, type, prefix, ustar, base256 }), body, pad(body.length)]);
}

// GNU 'L' entry: the long name of the next entry.
function longName(name) {
  return entry({ name: '././@LongLink', data: Buffer.from(`${name}\0`), type: 'L', ustar: false });
}

// pax 'x' entry with a path record for the next entry.
function paxPath(path) {
  const record = len => `${len} path=${path}\n`;
  let len = record(0).length;
  while (record(len).length !== len) {
    len = record(len).length;
  }
  return entry({ name: 'PaxHeaders/x', data: Buffer.from(`11 mtime=1\n${record(len)}`), type: 'x' });
}

function directory(name) {
  return entry({ name, type: '5' });
}

function archive(parts, { endBlocks = 2, trailing = 0 } = {}) {
  return Buffer.concat([...parts, Buffer.alloc(endBlocks * BLOCK + trailing)]);
}

// Splits a buffer into chunks of the given sizes (cycled), as Buffers or
// as plain Uint8Arrays (views into a fresh ArrayBuffer).
function chunked(buf, sizes, { uint8 = false } = {}) {
  const chunks = [];
  let pos = 0;
  let k = 0;
  while (pos < buf.length) {
    const size = typeof sizes === 'function' ? sizes(k) : sizes[k % sizes.length];
    const piece = buf.subarray(pos, pos + size);
    if (uint8) {
      const copy = new Uint8Array(piece.length + 3).subarray(1, piece.length + 1);
      copy.set(piece);
      chunks.push(copy);
    } else {
      chunks.push(Buffer.from(piece));
    }
    pos += size;
    k += 1;
  }
  return chunks;
}

async function* asyncChunks(chunks) {
  for (const chunk of chunks) {
    yield chunk;
  }
}

module.exports = { header, entry, longName, paxPath, directory, archive, chunked, asyncChunks };
