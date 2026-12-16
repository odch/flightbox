'use strict';

const { promisify } = require('node:util');
const zlib = require('node:zlib');

const gzip = promisify(zlib.gzip);

// Smaller answers go as they are: gzip saves little there
const MIN_COMPRESSED_BYTES = 1024;

/**
 * Answers 200 with `body` as JSON, compressed with gzip when the caller
 * accepts it: Cloud Functions do not compress answers themselves, and
 * large lists (the aircraft register, the aerodromes) shrink to a tenth.
 * Express adds an ETag, so a cached answer is revalidated with 304.
 */
async function sendCompressedJson(req, res, body) {
  const json = Buffer.from(JSON.stringify(body));
  res.vary('Accept-Encoding');
  res.type('json');
  if (json.length >= MIN_COMPRESSED_BYTES && req.acceptsEncodings('gzip', 'identity') === 'gzip') {
    res.set('Content-Encoding', 'gzip');
    res.status(200).send(await gzip(json));
    return;
  }
  res.status(200).send(json);
}

module.exports = { sendCompressedJson, MIN_COMPRESSED_BYTES };
