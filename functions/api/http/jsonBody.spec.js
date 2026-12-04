/** @jest-environment node */
'use strict';

jest.mock('firebase-functions/logger', () => ({ error: jest.fn(), info: jest.fn() }));

const express = require('express');
const { jsonBody, isJsonObject } = require('./jsonBody');
const { listen } = require('./testing/listen');

const LIMIT = 100;

// What @google-cloud/functions-framework mounts before any route: every
// content type parsed, up to 1 GB, the bytes kept in req.rawBody.
function useFunctionsFrameworkParsers(app) {
  const options = { limit: '1024mb', verify: (req, res, buffer) => { req.rawBody = buffer; } };
  app.use(express.json(options));
  app.use(express.text(options));
  app.use(express.raw({ ...options, type: '*/*' }));
}

function echoApp({ behindFunctionsFramework = false } = {}) {
  const app = express();
  if (behindFunctionsFramework) {
    useFunctionsFrameworkParsers(app);
  }
  app.post('/echo', jsonBody({ limit: LIMIT }), (req, res) => res.json({ body: req.body }));
  return app;
}

const post = (server, contentType, body) =>
  server.request('/echo', { method: 'POST', headers: { 'Content-Type': contentType }, body });

const expectError = async (response, reason, message) => {
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: { code: 'invalid-argument', message, details: { reason } } });
};

describe('functions', () => {
  describe('api/http/jsonBody', () => {
    describe.each([
      ['on its own', false],
      ['behind the Cloud Functions body parsers', true],
    ])('%s', (_, behindFunctionsFramework) => {
      let server;

      beforeAll(async () => {
        server = await listen(echoApp({ behindFunctionsFramework }));
      });

      afterAll(() => server.close());

      it('hands a JSON body on parsed', async () => {
        const response = await post(server, 'application/json', '{"text":"Hallo"}');

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ body: { text: 'Hallo' } });
      });

      it('answers 400 for a body of another content type', async () => {
        await expectError(await post(server, 'text/plain', '{"text":"Hallo"}'),
          'invalid-body', 'The body must be a JSON object');
      });

      it('answers 400 for a body larger than the limit', async () => {
        const body = JSON.stringify({ text: 'x'.repeat(LIMIT) });

        await expectError(await post(server, 'application/json', body),
          'body-too-large', 'Malformed request body');
      });
    });

    it('answers 400 for malformed JSON', async () => {
      const server = await listen(echoApp());
      try {
        await expectError(await post(server, 'application/json', '{"text":'),
          'malformed-body', 'Malformed request body');
      } finally {
        await server.close();
      }
    });

    describe('isJsonObject', () => {
      it('is true for what JSON.parse makes of an object', () => {
        expect(isJsonObject(JSON.parse('{"text":"Hallo"}'))).toBe(true);
        expect(isJsonObject({})).toBe(true);
        expect(isJsonObject(Object.create(null))).toBe(true);
      });

      it('is false for anything else', () => {
        class Input {}
        [null, undefined, 'text', 1, true, [], Buffer.from('{}'), new Input()].forEach(value => {
          expect(isJsonObject(value)).toBe(false);
        });
      });
    });
  });
});
