'use strict';

// Minimal streaming tar reader (ustar, GNU long names, pax path) over an
// async iterable of Buffers / Uint8Arrays. Only wanted regular files are
// buffered; everything else is skipped while streaming, so a multi-GB
// archive never has to fit in memory or on disk.

const BLOCK = 512;
const DEFAULT_MAX_ENTRY_BYTES = 64 * 1024 * 1024;
const MAX_META_BYTES = 1024 * 1024;
const EMPTY = Buffer.alloc(0);

// Never `instanceof Uint8Array`: Buffers from another realm (jest) fail it.
function toBuffer(chunk) {
  if (Buffer.isBuffer(chunk)) {
    return chunk;
  }
  if (typeof chunk === 'string') {
    return Buffer.from(chunk, 'latin1');
  }
  return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
}

class Reader {
  constructor(source) {
    this.iterator = typeof source[Symbol.asyncIterator] === 'function'
      ? source[Symbol.asyncIterator]()
      : source[Symbol.iterator]();
    this.chunk = EMPTY;
    this.pos = 0;
    this.ended = false;
  }

  async next() {
    while (!this.ended) {
      const { value, done } = await this.iterator.next();
      if (done) {
        this.ended = true;
        return false;
      }
      const buffer = toBuffer(value);
      if (buffer.length > 0) {
        this.chunk = buffer;
        this.pos = 0;
        return true;
      }
    }
    return false;
  }

  // Exactly n bytes, or fewer when the stream ends first.
  async read(n) {
    const parts = [];
    let missing = n;
    while (missing > 0) {
      if (this.pos >= this.chunk.length && !(await this.next())) {
        break;
      }
      const take = Math.min(missing, this.chunk.length - this.pos);
      parts.push(this.chunk.subarray(this.pos, this.pos + take));
      this.pos += take;
      missing -= take;
    }
    return parts.length === 1 ? parts[0] : Buffer.concat(parts, n - missing);
  }

  // Returns false when the stream ends before n bytes were skipped.
  async skip(n) {
    let missing = n;
    while (missing > 0) {
      if (this.pos >= this.chunk.length && !(await this.next())) {
        return false;
      }
      const take = Math.min(missing, this.chunk.length - this.pos);
      this.pos += take;
      missing -= take;
    }
    return true;
  }

  async close() {
    if (!this.ended && typeof this.iterator.return === 'function') {
      this.ended = true;
      await this.iterator.return();
    }
  }
}

const cString = (buf, start, end) => {
  const field = buf.subarray(start, end);
  const nul = field.indexOf(0);
  return (nul === -1 ? field : field.subarray(0, nul)).toString('utf8');
};

function parseOctal(buf, start, end) {
  const text = buf.subarray(start, end).toString('latin1').replace(/[\0 ]+$/, '').trim();
  if (text === '') {
    return 0;
  }
  if (!/^[0-7]+$/.test(text)) {
    throw new Error('invalid tar header');
  }
  return parseInt(text, 8);
}

// Octal, or base-256 (GNU) when the high bit of the first byte is set.
function parseSize(buf) {
  if (buf[124] & 0x80) {
    let value = buf[124] & 0x7f;
    for (let k = 125; k < 136; k += 1) {
      value = value * 256 + buf[k];
    }
    return value;
  }
  return parseOctal(buf, 124, 136);
}

function checksumOk(buf) {
  const stored = parseOctal(buf, 148, 156);
  let unsigned = 0;
  let signed = 0;
  for (let k = 0; k < BLOCK; k += 1) {
    const byte = k >= 148 && k < 156 ? 0x20 : buf[k];
    unsigned += byte;
    signed += byte > 127 ? byte - 256 : byte;
  }
  return stored === unsigned || stored === signed;
}

const isZeroBlock = buf => {
  for (let k = 0; k < BLOCK; k += 1) {
    if (buf[k] !== 0) {
      return false;
    }
  }
  return true;
};

// pax records: "<len> <key>=<value>\n"
function paxPath(data) {
  let pos = 0;
  let found;
  while (pos < data.length) {
    const space = data.indexOf(0x20, pos);
    if (space === -1) {
      break;
    }
    const length = parseInt(data.subarray(pos, space).toString('latin1'), 10);
    if (!Number.isInteger(length) || length <= 0 || pos + length > data.length) {
      break;
    }
    const record = data.subarray(space + 1, pos + length - 1).toString('utf8');
    const eq = record.indexOf('=');
    if (eq !== -1 && record.slice(0, eq) === 'path') {
      found = record.slice(eq + 1);
    }
    pos += length;
  }
  return found;
}

const padding = size => (BLOCK - (size % BLOCK)) % BLOCK;

const truncated = () => new Error('truncated tar');

/**
 * Yields {name, size, data} for each regular file for which
 * `wantEntry({name, size, type})` returns true and size <= maxEntryBytes.
 */
async function* parseTar(source, { wantEntry = () => true, maxEntryBytes = DEFAULT_MAX_ENTRY_BYTES } = {}) {
  const reader = new Reader(source);
  let longName;
  let paxName;
  try {
    for (;;) {
      const header = await reader.read(BLOCK);
      if (header.length < BLOCK) {
        throw truncated();
      }
      if (isZeroBlock(header)) {
        return;
      }
      if (!checksumOk(header)) {
        throw new Error('invalid tar header');
      }
      const size = parseSize(header);
      const type = String.fromCharCode(header[156]);
      let name = cString(header, 0, 100);
      if (header.subarray(257, 263).toString('latin1') === 'ustar\0') {
        const prefix = cString(header, 345, 500);
        if (prefix !== '') {
          name = `${prefix}/${name}`;
        }
      }
      if (paxName !== undefined) {
        name = paxName;
      } else if (longName !== undefined) {
        name = longName;
      }

      if (type === 'L' || type === 'x') {
        if (size > MAX_META_BYTES) {
          throw new Error('invalid tar header');
        }
        const data = await reader.read(size);
        if (data.length < size || !(await reader.skip(padding(size)))) {
          throw truncated();
        }
        if (type === 'L') {
          const nul = data.indexOf(0);
          longName = (nul === -1 ? data : data.subarray(0, nul)).toString('utf8');
        } else {
          const path = paxPath(data);
          if (path !== undefined) {
            paxName = path;
          }
        }
        continue;
      }

      if (type === 'K' || type === 'g') {
        // GNU long link name, pax global header: not needed, keep state.
        if (!(await reader.skip(size + padding(size)))) {
          throw truncated();
        }
        continue;
      }

      longName = undefined;
      paxName = undefined;
      const regular = type === '0' || type === '\0';
      if (regular && wantEntry({ name, size, type: 'file' }) && size <= maxEntryBytes) {
        const data = await reader.read(size);
        if (data.length < size || !(await reader.skip(padding(size)))) {
          throw truncated();
        }
        yield { name, size, data: Buffer.from(data) };
      } else if (!(await reader.skip(size + padding(size)))) {
        throw truncated();
      }
    }
  } finally {
    await reader.close();
  }
}

module.exports = { parseTar, toBuffer, BLOCK };
