/** @jest-environment node */
'use strict';

const http = require('node:http');
const zlib = require('node:zlib');
const express = require('express');
const { sendCompressedJson, MIN_COMPRESSED_BYTES } = require('./compressedJson');
const { listen } = require('./testing/listen');

const LARGE = { items: Array.from({ length: 200 }, (_, i) => ({ key: `HB${i}`, type: 'DR40' })) };
const SMALL = { items: [] };

// The raw answer, without the decompression fetch does on its own
function rawRequest(url, headers) {
  return new Promise((resolve, reject) => {
    http.get(url, { headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

describe('functions', () => {
  describe('api/http/compressedJson', () => {
    let server;
    let baseUrl;

    beforeAll(async () => {
      const app = express();
      app.get('/large', (req, res) => sendCompressedJson(req, res, LARGE));
      app.get('/small', (req, res) => sendCompressedJson(req, res, SMALL));
      server = await listen(app);
      ({ baseUrl } = server);
    });

    afterAll(() => server.close());

    it('compresses a large answer for a caller that accepts gzip', async () => {
      const response = await rawRequest(`${baseUrl}/large`, { 'Accept-Encoding': 'gzip, deflate, br' });

      expect(response.status).toBe(200);
      expect(response.headers['content-encoding']).toBe('gzip');
      expect(response.headers['content-type']).toBe('application/json; charset=utf-8');
      expect(response.headers.vary).toBe('Accept-Encoding');
      expect(response.headers.etag).toBeDefined();
      expect(response.body.length).toBeLessThan(JSON.stringify(LARGE).length / 4);
      expect(JSON.parse(zlib.gunzipSync(response.body).toString())).toEqual(LARGE);
    });

    it('answers uncompressed to a caller that does not accept gzip', async () => {
      for (const headers of [{}, { 'Accept-Encoding': 'identity' }, { 'Accept-Encoding': 'br' }]) {
        const response = await rawRequest(`${baseUrl}/large`, headers);

        expect(response.headers['content-encoding']).toBeUndefined();
        expect(JSON.parse(response.body.toString())).toEqual(LARGE);
      }
    });

    it('answers a small body uncompressed', async () => {
      expect(JSON.stringify(SMALL).length).toBeLessThan(MIN_COMPRESSED_BYTES);
      const response = await rawRequest(`${baseUrl}/small`, { 'Accept-Encoding': 'gzip' });

      expect(response.headers['content-encoding']).toBeUndefined();
      expect(JSON.parse(response.body.toString())).toEqual(SMALL);
    });

    it('is decompressed by fetch', async () => {
      expect(await (await server.request('/large')).json()).toEqual(LARGE);
    });

    it('answers 304 to a revalidation of the same answer', async () => {
      const first = await rawRequest(`${baseUrl}/large`, { 'Accept-Encoding': 'gzip' });
      const second = await rawRequest(`${baseUrl}/large`, {
        'Accept-Encoding': 'gzip',
        'If-None-Match': first.headers.etag,
      });

      expect(second.status).toBe(304);
    });
  });
});
