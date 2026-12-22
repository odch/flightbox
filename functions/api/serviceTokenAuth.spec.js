'use strict';

jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const crypto = require('crypto');
const { serviceTokenOrAdminAuth, tokenMatches, MIN_TOKEN_LENGTH } = require('./serviceTokenAuth');
const { createMemoryDb } = require('../apiKeys/testing/memoryDb');

const TOKEN = 'k4Jx2'.repeat(9);
const sha256 = value => crypto.createHash('sha256').update(value, 'utf8').digest('hex');
const PATH = '/serviceTokens/movementDetection';

const response = () => ({ status: jest.fn().mockReturnThis(), send: jest.fn().mockReturnThis(), setHeader: jest.fn() });

async function call({ authorization, query = {}, data = { serviceTokens: { movementDetection: { sha256: sha256(TOKEN) } } }, db } = {}) {
  const adminAuth = jest.fn();
  const middleware = serviceTokenOrAdminAuth(PATH, 'movement-detection', {
    db: () => db || createMemoryDb(data), legacyAuth: { authMode: 'firebase', fbAdminAuth: adminAuth },
  });
  const req = { headers: authorization === undefined ? {} : { authorization }, query };
  const res = response();
  const next = jest.fn();
  await middleware(req, res, next);
  return { req, res, next, adminAuth };
}

describe('functions', () => {
  describe('api/serviceTokenAuth', () => {
    describe('tokenMatches', () => {
      it('compares the SHA-256 of the token', () => {
        expect(tokenMatches(TOKEN, sha256(TOKEN))).toBe(true);
        expect(tokenMatches(`${TOKEN}x`, sha256(TOKEN))).toBe(false);
      });

      it('refuses short tokens even with a matching hash', () => {
        const short = 'x'.repeat(MIN_TOKEN_LENGTH - 1);
        expect(tokenMatches(short, sha256(short))).toBe(false);
        const exact = 'x'.repeat(MIN_TOKEN_LENGTH);
        expect(tokenMatches(exact, sha256(exact))).toBe(true);
      });

      it.each([
        [undefined], [null], [''], ['abc'], [sha256(TOKEN).toUpperCase()], [`${sha256(TOKEN)}0`], [42],
      ])('refuses the stored hash %p', stored => {
        expect(tokenMatches(TOKEN, stored)).toBe(false);
      });
    });

    describe('serviceTokenOrAdminAuth', () => {
      it('lets the service token through and names the caller', async () => {
        const { req, next, adminAuth, res } = await call({ authorization: `Bearer ${TOKEN}` });
        expect(next).toHaveBeenCalled();
        expect(req.serviceCaller).toBe('movement-detection');
        expect(adminAuth).not.toHaveBeenCalled();
        expect(res.status).not.toHaveBeenCalled();
      });

      it('accepts the bearer scheme in any case', async () => {
        const { next } = await call({ authorization: `bearer ${TOKEN}` });
        expect(next).toHaveBeenCalled();
      });

      it.each([
        ['a wrong token', `Bearer ${'z'.repeat(40)}`, undefined],
        ['no stored hash', `Bearer ${TOKEN}`, {}],
        ['a stored value without sha256', `Bearer ${TOKEN}`, { serviceTokens: { movementDetection: 'x' } }],
      ])('answers 401 for %s', async (_, authorization, data) => {
        const { res, next, adminAuth } = await call({ authorization, data });
        expect(res.status).toHaveBeenCalledWith(401);
        expect(res.setHeader).toHaveBeenCalledWith('WWW-Authenticate', 'Bearer error="invalid_token"');
        expect(res.send).toHaveBeenCalledWith({ error: 'invalid_token' });
        expect(next).not.toHaveBeenCalled();
        expect(adminAuth).not.toHaveBeenCalled();
      });

      it.each([
        ['no header', undefined],
        ['a Firebase ID token', 'Bearer eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1In0.c2ln'],
        ['another scheme', 'Basic dXNlcjpwYXNz'],
      ])('hands %s to the admin check', async (_, authorization) => {
        const { req, res, next, adminAuth } = await call({ authorization });
        expect(adminAuth).toHaveBeenCalledWith(req, res, next);
        expect(req.serviceCaller).toBeUndefined();
      });

      it('rejects credentials in the URL', async () => {
        const { res, next, adminAuth } = await call({ authorization: `Bearer ${TOKEN}`, query: { token: TOKEN } });
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.send).toHaveBeenCalledWith(expect.objectContaining({ error: 'credentials_in_url' }));
        expect(next).not.toHaveBeenCalled();
        expect(adminAuth).not.toHaveBeenCalled();
      });

      it('answers 500 when the database read fails', async () => {
        const db = { ref: () => ({ once: () => Promise.reject(new Error('down')) }) };
        const { res, next } = await call({ authorization: `Bearer ${TOKEN}`, db });
        expect(res.status).toHaveBeenCalledWith(500);
        expect(res.send).toHaveBeenCalledWith({ error: 'internal_error' });
        expect(next).not.toHaveBeenCalled();
      });

      it('reads the hash on every request, so a new secret works without a deploy', async () => {
        const db = createMemoryDb({ serviceTokens: { movementDetection: { sha256: sha256(TOKEN) } } });
        const middleware = serviceTokenOrAdminAuth(PATH, 'job', {
          db: () => db, legacyAuth: { authMode: 'firebase', fbAdminAuth: jest.fn() },
        });
        const run = async token => {
          const res = response();
          const next = jest.fn();
          await middleware({ headers: { authorization: `Bearer ${token}` }, query: {} }, res, next);
          return next.mock.calls.length === 1;
        };
        expect(await run(TOKEN)).toBe(true);
        const rotated = 'r'.repeat(44);
        await db.ref(PATH).set({ sha256: sha256(rotated) });
        expect(await run(TOKEN)).toBe(false);
        expect(await run(rotated)).toBe(true);
      });
    });
  });
});
