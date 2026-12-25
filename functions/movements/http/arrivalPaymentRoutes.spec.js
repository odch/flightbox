/** @jest-environment node */
'use strict';

jest.mock('firebase-functions/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));
jest.mock('firebase-admin/app', () => ({ getApp: jest.fn() }));

const express = require('express');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const logger = require('firebase-functions/logger');
const {
  registerArrivalPaymentRoutes, PAYMENT_PATHS, PAYMENT_STATUS_PATHS, PAYMENT_CANCEL_PATHS,
} = require('./arrivalPaymentRoutes');
const movementsModule = require('../index');
const { createRtdbMovementRepository } = require('../adapters/rtdbMovementRepository');
const { FeeNotComputableError } = require('../../fees');
const { listen } = require('../../api/http/testing/listen');
const { createLoginTokenVerifier } = require('../../api/http/loginTokens');
const { loadVariant } = require('../domain/testing/projectPolicies');
const { stored, LOCK_DATE, LOCK_DATE_ISO, BEFORE_LOCK } = require('../domain/testing/movementCases');

const KEY = '-Nabc123_XYZ-def4567';
const OTHER_KEY = '-Nother123_XYZ-def45';
const PAYMENT_ID = '-Npay1aaaaaaaaaaaaaa';
const STRIPE_URL = 'https://checkout.stripe.com/c/pay/cs_test_1#fid';

// Tokens are "token-<uid>"; these uids have an e-mail address, verified
// unless listed in UNVERIFIED.
const EMAILS = {
  'pilot-uid': 'pilot@example.com',
  'other-uid': 'other@example.com',
  'admin-uid': 'admin@example.com',
  'unverified-uid': 'pilot@example.com',
};
const UNVERIFIED = new Set(['unverified-uid']);
const ADMINS = { 'admin-uid': true };

function fakeAuth() {
  return {
    verifyIdToken: jest.fn(async token => {
      if (!token.startsWith('token-')) {
        const error = new Error('bad token');
        error.code = 'auth/argument-error';
        throw error;
      }
      const uid = token.slice('token-'.length);
      return EMAILS[uid] ? { uid, email: EMAILS[uid], email_verified: !UNVERIFIED.has(uid) } : { uid };
    }),
  };
}

function fakeDb() {
  return {
    ref: path => ({
      once: async () => ({ val: () => ADMINS[path.replace('/admins/', '')] ?? null }),
    }),
  };
}

// In-memory repository: `movements` maps "arrival/<key>" to the arrival.
// recordPaymentMethodIf decides as the adapter's transaction does (null
// first, then the stored value) and writes paymentMethod iff allowed.
function fakeRepository({ settings = {} } = {}) {
  const movements = {};
  return {
    movements,
    findMovement: jest.fn(async (type, key) => movements[`${type}/${key}`] ?? null),
    loadWriteSettings: jest.fn(async () => ({ lockDate: null, lockDateIso: null, customsBaseUrl: null, ...settings })),
    loadPaymentFacts: jest.fn(async actor => ({
      invoiceRecipientNames: actor.email === 'pilot@example.com' ? ['Fluggruppe A'] : [],
      isHomeBase: false,
    })),
    recordPaymentMethodIf: jest.fn(async (key, decide) => {
      const current = movements[`arrival/${key}`] ?? null;
      let decision = decide(null);
      if (current !== null) {
        decision = decide(JSON.parse(JSON.stringify(current)));
      }
      if (!decision.ok) {
        return decision;
      }
      movements[`arrival/${key}`] = { ...current, paymentMethod: decision.paymentMethod };
      return { ...decision, arrival: movements[`arrival/${key}`] };
    }),
    updateMovementIf: jest.fn(async () => { throw new Error('no movement update expected'); }),
  };
}

// In-memory card payment store.
function fakeCardPayments({ checkout = { url: 'https://pay.example.com/c/1' } } = {}) {
  const entries = {};
  let next = 0;
  return {
    entries,
    checkout,
    create: jest.fn(async entry => {
      next += 1;
      const id = `-Ncreated${next}`.padEnd(20, 'c');
      entries[id] = entry;
      return id;
    }),
    find: jest.fn(async id => entries[id] ?? null),
    cancelPending: jest.fn(async id => {
      const current = entries[id] ?? null;
      if (current && current.status === 'pending') {
        entries[id] = { ...current, status: 'cancelled' };
      }
      return entries[id] ?? null;
    }),
    waitForCheckout: jest.fn(async function waitForCheckout() { return this.checkout; }),
  };
}

const CENTRAL_LOGIN = {
  issuer: 'https://login.example.ch',
  jwksUri: 'https://login.example.ch/jwks',
  audience: 'flightbox-lsze-test',
};
const SUB = '7f3c1a52-0d7e-4c43-9a55-2a1f1a0e8b11';
const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const JWKS = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'ES256', use: 'sig' }] };

// What the login issues to the pilot app by token exchange.
const loginToken = (claims = {}) => jwt.sign(
  { sub: SUB, email: 'pilot@example.com', email_verified: true, scope: 'movements:write', ...claims },
  privateKey,
  {
    algorithm: 'ES256', issuer: CENTRAL_LOGIN.issuer, audience: CENTRAL_LOGIN.audience, expiresIn: 300,
    header: { typ: 'at+jwt', kid: 'k1', alg: 'ES256' },
  }
);

const NOT_FOUND_PAYMENT = { code: 'not-found', message: 'Payment not found', details: { reason: 'not-found' } };
const NOT_FOUND_MOVEMENT = { code: 'not-found', message: 'Movement not found', details: { reason: 'not-found' } };

describe('functions', () => {
  describe('movements/http/arrivalPaymentRoutes', () => {
    const lsze = loadVariant('lsze'); // checkout (notKiosk), card_external (kiosk), invoice
    const lszt = loadVariant('lszt'); // card and cash for the kiosk, checkout else
    let repository;
    let cardPayments;
    let servers;

    const proxy = get => new Proxy({}, { get: (_, method) => get()[method] });

    beforeAll(async () => {
      const fetchImpl = jest.fn(async () => ({ ok: true, status: 200, json: async () => JWKS }));
      const appOn = variant => {
        const app = express();
        const config = { ...variant.serverConfig, centralLogin: CENTRAL_LOGIN };
        registerArrivalPaymentRoutes(app, config, {
          auth: fakeAuth,
          db: fakeDb,
          repository: proxy(() => repository),
          cardPayments: proxy(() => cardPayments),
          loginTokens: createLoginTokenVerifier(CENTRAL_LOGIN, { fetchImpl }),
          now: () => 1700000000000,
          sleep: async () => undefined,
        });
        return listen(app);
      };
      servers = { lsze: await appOn(lsze), lszt: await appOn(lszt) };
    });

    afterAll(() => Promise.all(Object.values(servers).map(server => server.close())));

    beforeEach(() => {
      jest.clearAllMocks();
      repository = fakeRepository();
      cardPayments = fakeCardPayments();
    });

    // uid: a Firebase ID token "token-<uid>"; token: any bearer token.
    const send = (method, path, { uid = 'pilot-uid', token, body, raw, server = 'lsze' } = {}) => {
      const bearer = token !== undefined ? token : (uid ? `token-${uid}` : null);
      return servers[server].request(path, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
        },
        body: method === 'GET' ? undefined : (raw !== undefined ? raw : JSON.stringify(body)),
      });
    };

    const expectError = async (response, status, error) => {
      expect(response.status).toBe(status);
      expect(response.headers.get('x-request-id')).toBeTruthy();
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toEqual({ error });
    };

    const priced = { landingFeeSingle: 27.75, landingFeeTotal: 27.75, feeTotalGross: 30 };
    const storeArrival = (key, overrides = {}, policy = lsze.policy) => {
      repository.movements[`arrival/${key}`] = { ...stored('arrival', policy, overrides), ...priced, ...overrides };
    };
    const storeOwn = (key = KEY, overrides = {}, policy) => storeArrival(key, { createdBy: 'pilot@example.com', ...overrides }, policy);
    const storeEntry = (id, overrides = {}) => {
      cardPayments.entries[id] = {
        amount: 3000, currency: 'CHF', method: 'card', email: 'pilot@example.com', immatriculation: 'HBABC',
        refNr: '4567', arrivalReference: KEY, status: 'pending', timestamp: 1, owner: 'pilot-uid', ...overrides,
      };
    };

    const paymentPath = (key = KEY, prefix = '/api') => `${prefix}/app/movements/arrivals/${key}/payment`;
    const statusPath = (id = PAYMENT_ID, key = KEY, prefix = '/api') => `${paymentPath(key, prefix)}/${id}`;
    const cancelPath = (id = PAYMENT_ID, key = KEY, prefix = '/api') => `${statusPath(id, key, prefix)}/cancel`;

    const loggedText = () => JSON.stringify([logger.info.mock.calls, logger.warn.mock.calls, logger.error.mock.calls]);
    const expectNoSecretsLogged = () => {
      const text = loggedText();
      ['pilot@example.com', 'HBABC', 'Bearer', 'token-', '"amount"', 'checkout.stripe.com', 'pay.example.com']
        .forEach(secret => expect(text).not.toContain(secret));
    };

    describe('GET .../payment', () => {
      it('tells the pilot how to pay, exactly these fields, on both paths', async () => {
        storeOwn();
        for (const prefix of ['/api', '']) {
          const response = await send('GET', paymentPath(KEY, prefix));

          expect(response.status).toBe(200);
          expect(response.headers.get('cache-control')).toBe('no-store');
          expect(await response.json()).toEqual({
            due: true, amount: 30, currency: 'CHF', state: 'open',
            options: [{ method: 'checkout' }, { method: 'invoice', invoiceRecipientName: 'Fluggruppe A' }],
          });
        }
        expect(logger.info).not.toHaveBeenCalled();
      });

      it('answers a Firebase pilot 404 for another pilot\'s arrival (was 403)', async () => {
        storeArrival(KEY, { createdBy: 'other@example.com' });

        await expectError(await send('GET', paymentPath()), 404, NOT_FOUND_MOVEMENT);
      });

      it('answers 404 for an own-looking arrival to a token whose address is not verified', async () => {
        storeOwn();

        await expectError(await send('GET', paymentPath(), { uid: 'unverified-uid' }), 404, NOT_FOUND_MOVEMENT);
      });

      it('answers 404 for no arrival and for keys outside the push-key characters, without reading', async () => {
        await expectError(await send('GET', paymentPath('-Nmissing')), 404, NOT_FOUND_MOVEMENT);
        repository.findMovement.mockClear();
        for (const key of ['a.b', 'k'.repeat(129), 'a%2Fb', '%24x']) {
          await expectError(await send('GET', paymentPath(key)), 404, NOT_FOUND_MOVEMENT);
        }
        expect(repository.findMovement).not.toHaveBeenCalled();
      });

      it('lets an admin load another pilot\'s arrival and the kiosk an ownerless one', async () => {
        storeArrival(KEY, { createdBy: 'other@example.com' });
        expect((await send('GET', paymentPath(), { uid: 'admin-uid' })).status).toBe(200);

        storeArrival(OTHER_KEY, {}, lszt.policy);
        const response = await send('GET', paymentPath(OTHER_KEY), { uid: 'kiosk', server: 'lszt' });
        expect(response.status).toBe(200);
        expect((await response.json()).options).toEqual([{ method: 'card' }, { method: 'cash' }]);
      });

      it('lets the guest load an ownerless arrival and answers it 404 for an owned one', async () => {
        storeArrival(KEY);
        storeOwn(OTHER_KEY);

        const response = await send('GET', paymentPath(), { uid: 'guest' });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
          due: true, amount: 30, currency: 'CHF', state: 'open', options: [{ method: 'checkout' }],
        });
        await expectError(await send('GET', paymentPath(OTHER_KEY), { uid: 'guest' }), 404, NOT_FOUND_MOVEMENT);
        await expectError(await send('GET', paymentPath(OTHER_KEY), { uid: 'kiosk' }), 404, NOT_FOUND_MOVEMENT);
      });

      it('logs nothing for a read, a refused one included', async () => {
        storeOwn();
        storeArrival(OTHER_KEY, { createdBy: 'other@example.com' });
        await send('GET', paymentPath());
        await send('GET', paymentPath(OTHER_KEY));
        await send('GET', paymentPath('-Nmissing'));
        await send('GET', paymentPath(OTHER_KEY), { token: loginToken() });

        expect(logger.info).not.toHaveBeenCalled();
        expect(logger.warn).not.toHaveBeenCalled();
        expect(logger.error).not.toHaveBeenCalled();
      });

      it('answers 401 without a token or with a bad one, with no-store', async () => {
        await expectError(await send('GET', paymentPath(), { uid: null }), 401, expect.objectContaining({ code: 'unauthenticated' }));
        await expectError(await send('GET', paymentPath(), { token: 'garbage' }), 401, expect.objectContaining({ code: 'unauthenticated' }));
      });

      describe('with a token of the central login', () => {
        it('gives the pilot app the options of its own arrival', async () => {
          storeOwn();
          const response = await send('GET', paymentPath(), { token: loginToken() });

          expect(response.status).toBe(200);
          expect((await response.json()).options).toEqual([{ method: 'checkout' }, { method: 'invoice', invoiceRecipientName: 'Fluggruppe A' }]);
        });

        it('keeps 403 not-owner for another pilot\'s arrival', async () => {
          storeArrival(KEY, { createdBy: 'other@example.com' });

          await expectError(await send('GET', paymentPath(), { token: loginToken() }), 403, {
            code: 'permission-denied', message: 'Not allowed to pay this movement', details: { reason: 'not-owner' },
          });
        });

        it('answers 403 insufficient-scope without movements:write, with no-store', async () => {
          storeOwn();

          await expectError(await send('GET', paymentPath(), { token: loginToken({ scope: 'movements:read' }) }), 403,
            expect.objectContaining({ code: 'permission-denied', details: { reason: 'insufficient-scope' } }));
        });
      });
    });

    describe('POST .../payment', () => {
      it('answers 409 fee-pending for a stored fee that is not the one the server computes, creating nothing', async () => {
        storeOwn(KEY, { feeTotalGross: 0.5 });
        repository.loadPaymentFacts.mockImplementation(async () => ({
          invoiceRecipientNames: [], isHomeBase: false, serverComputesFees: true,
        }));
        repository.expectedFeeTotalGross = jest.fn(async () => 30);

        await expectError(await send('POST', paymentPath(), { body: { method: 'checkout' } }), 409, {
          code: 'failed-precondition',
          message: 'The landing fee is being computed, please try again',
          details: { reason: 'fee-pending' },
        });
        expect(repository.movements[`arrival/${KEY}`].paymentMethod).toBeUndefined();
        expect(cardPayments.create).not.toHaveBeenCalled();
      });

      describe('where the server cannot compute its fee (a strategy it does not have)', () => {
        beforeEach(() => {
          repository.loadPaymentFacts.mockImplementation(async actor => ({
            invoiceRecipientNames: actor.email === 'pilot@example.com' ? ['Fluggruppe A'] : [], isHomeBase: false, serverComputesFees: true,
          }));
          repository.expectedFeeTotalGross = jest.fn(async () => {
            throw new FeeNotComputableError('Unknown landing-fee strategy lszi for pilot@example.com');
          });
        });

        it('still answers GET with the stored fee and logs the failure with the request id and key only', async () => {
          storeOwn();
          const response = await send('GET', paymentPath());

          expect(response.status).toBe(200);
          expect(await response.json()).toEqual({
            due: true, amount: 30, currency: 'CHF', state: 'open',
            options: [{ method: 'invoice', invoiceRecipientName: 'Fluggruppe A' }],
          });
          expect(logger.error.mock.calls).toEqual([['Landing fee cannot be computed', {
            requestId: response.headers.get('x-request-id'), key: KEY,
          }]]);
          expectNoSecretsLogged();
          expect(loggedText()).not.toContain('lszi');
        });

        it('offers the kiosk no terminal and a pilot with only an online payment nothing', async () => {
          storeArrival(OTHER_KEY, {}, lszt.policy);
          const kiosk = await send('GET', paymentPath(OTHER_KEY), { uid: 'kiosk', server: 'lszt' });
          expect(kiosk.status).toBe(200);
          expect((await kiosk.json()).options).toEqual([{ method: 'cash' }]);

          storeOwn();
          repository.loadPaymentFacts.mockImplementationOnce(async () => ({
            invoiceRecipientNames: [], isHomeBase: false, serverComputesFees: true,
          }));
          const pilot = await send('GET', paymentPath());
          expect(pilot.status).toBe(200);
          expect((await pilot.json()).options).toEqual([]);
        });

        it('answers 409 fee-not-computable for an online or terminal payment, creating nothing', async () => {
          storeOwn();
          await expectError(await send('POST', paymentPath(), { body: { method: 'checkout' } }), 409, {
            code: 'failed-precondition',
            message: 'The landing fee cannot be computed, please choose another payment method',
            details: { reason: 'fee-not-computable' },
          });
          storeArrival(OTHER_KEY, {}, lszt.policy);
          await expectError(await send('POST', paymentPath(OTHER_KEY), { uid: 'kiosk', server: 'lszt', body: { method: 'card' } }), 409,
            expect.objectContaining({ details: { reason: 'fee-not-computable' } }));
          expect(repository.movements[`arrival/${KEY}`].paymentMethod).toBeUndefined();
          expect(repository.movements[`arrival/${OTHER_KEY}`].paymentMethod).toBeUndefined();
          expect(cardPayments.create).not.toHaveBeenCalled();
        });

        it('answers 500 for any other failure (e.g. the database), as before, without a fee log', async () => {
          repository.expectedFeeTotalGross = jest.fn(async () => {
            throw new Error('database down at /aircrafts/HBPIV');
          });
          storeOwn();
          await expectError(await send('GET', paymentPath()), 500, expect.objectContaining({ code: 'internal' }));
          storeArrival(OTHER_KEY, {}, lszt.policy);
          await expectError(await send('POST', paymentPath(OTHER_KEY), { uid: 'kiosk', server: 'lszt', body: { method: 'cash' } }), 500,
            expect.objectContaining({ code: 'internal' }));
          expect(repository.movements[`arrival/${OTHER_KEY}`].paymentMethod).toBeUndefined();
          expect(logger.error.mock.calls.map(([message]) => message)).not.toContain('Landing fee cannot be computed');
        });

        it('records cash and an invoice', async () => {
          storeArrival(OTHER_KEY, {}, lszt.policy);
          const cash = await send('POST', paymentPath(OTHER_KEY), { uid: 'kiosk', server: 'lszt', body: { method: 'cash' } });
          expect(cash.status).toBe(200);
          expect(await cash.json()).toEqual({ method: 'cash' });

          storeOwn();
          const invoice = await send('POST', paymentPath(), { body: { method: 'invoice', invoiceRecipientName: 'Fluggruppe A' } });
          expect(invoice.status).toBe(200);
          expect(await invoice.json()).toEqual({ method: 'invoice', invoiceRecipientName: 'Fluggruppe A' });
        });
      });

      it('records cash and answers only the method', async () => {
        storeArrival(KEY, {}, lszt.policy);
        const response = await send('POST', paymentPath(), { uid: 'kiosk', server: 'lszt', body: { method: 'cash' } });

        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(await response.json()).toEqual({ method: 'cash' });
        expect(repository.movements[`arrival/${KEY}`].paymentMethod).toEqual({ method: 'cash' });
        expect(cardPayments.create).not.toHaveBeenCalled();
        expect(repository.updateMovementIf).not.toHaveBeenCalled();
      });

      it('records an invoice and answers the recipient', async () => {
        storeOwn();
        const response = await send('POST', paymentPath(), { body: { method: 'invoice', invoiceRecipientName: 'Fluggruppe A' } });

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ method: 'invoice', invoiceRecipientName: 'Fluggruppe A' });
        expect(repository.movements[`arrival/${KEY}`].paymentMethod).toEqual({ method: 'invoice', invoiceRecipientName: 'Fluggruppe A' });
      });

      it('starts an online payment for the web app and answers its id', async () => {
        storeOwn();
        const response = await send('POST', paymentPath(), { body: { method: 'checkout' } });

        expect(response.status).toBe(200);
        const body = await response.json();
        expect(body).toEqual({ method: 'checkout', checkoutUrl: 'https://pay.example.com/c/1', paymentId: expect.stringMatching(/^[-0-9A-Za-z_]{20}$/) });
        const entry = cardPayments.entries[body.paymentId];
        expect(entry).toMatchObject({ amount: 3000, method: 'checkout', owner: 'pilot-uid', arrivalReference: KEY, status: 'pending' });
        expect(entry).not.toHaveProperty('returnTo');
        expect(repository.movements[`arrival/${KEY}`].paymentMethod).toEqual({ method: 'checkout', status: 'pending' });
      });

      it('answers the pilot app exactly the method and the checkout URL, as before', async () => {
        storeOwn();
        const response = await send('POST', paymentPath(), { token: loginToken(), body: { method: 'checkout' } });

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ method: 'checkout', checkoutUrl: 'https://pay.example.com/c/1' });
        expect(Object.values(cardPayments.entries)).toEqual([
          expect.objectContaining({ owner: `login:${SUB}`, returnTo: 'app', amount: 3000 }),
        ]);
      });

      it('answers no checkout URL that is not https', async () => {
        storeOwn();
        cardPayments.checkout = { url: 'http://pay.example.com/c/1' };
        const response = await send('POST', paymentPath(), { body: { method: 'checkout' } });

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ method: 'checkout', checkoutUrl: null, paymentId: expect.any(String) });
      });

      it('starts a terminal payment of the kiosk and answers exactly the method and its id', async () => {
        storeArrival(KEY, {}, lszt.policy);
        const response = await send('POST', paymentPath(), { uid: 'kiosk', server: 'lszt', body: { method: 'card' } });

        expect(response.status).toBe(200);
        const body = await response.json();
        expect(body).toEqual({ method: 'card', paymentId: expect.stringMatching(/^[-0-9A-Za-z_]{20}$/) });
        expect(cardPayments.entries[body.paymentId]).toMatchObject({ amount: 3000, method: 'card', owner: 'kiosk', status: 'pending' });
        expect(cardPayments.waitForCheckout).not.toHaveBeenCalled();
        expect(repository.movements[`arrival/${KEY}`].paymentMethod).toEqual({ method: 'card', status: 'pending' });
      });

      it('lets the guest pay an ownerless arrival online and refuses it an owned one, writing nothing', async () => {
        storeArrival(KEY);
        storeOwn(OTHER_KEY);

        const response = await send('POST', paymentPath(), { uid: 'guest', body: { method: 'checkout' } });
        expect(response.status).toBe(200);
        const body = await response.json();
        expect(body).toEqual({ method: 'checkout', checkoutUrl: 'https://pay.example.com/c/1', paymentId: expect.any(String) });
        expect(cardPayments.entries[body.paymentId]).toMatchObject({ owner: 'guest', arrivalReference: KEY, amount: 3000 });
        expect(repository.movements[`arrival/${KEY}`].paymentMethod).toEqual({ method: 'checkout', status: 'pending' });

        const before = JSON.parse(JSON.stringify(repository.movements[`arrival/${OTHER_KEY}`]));
        await expectError(await send('POST', paymentPath(OTHER_KEY), { uid: 'guest', body: { method: 'checkout' } }), 404, NOT_FOUND_MOVEMENT);
        expect(repository.movements[`arrival/${OTHER_KEY}`]).toEqual(before);
        expect(cardPayments.create).toHaveBeenCalledTimes(1);
      });

      it('answers 404 to a token whose address is not verified, writing nothing', async () => {
        storeOwn();

        await expectError(await send('POST', paymentPath(), { uid: 'unverified-uid', body: { method: 'checkout' } }), 404, NOT_FOUND_MOVEMENT);
        expect(repository.recordPaymentMethodIf).not.toHaveBeenCalled();
        expect(cardPayments.create).not.toHaveBeenCalled();
        expect(repository.movements[`arrival/${KEY}`].paymentMethod).toBeUndefined();
      });

      it('records and answers no invoice recipient sent with another method', async () => {
        storeOwn();
        const online = await send('POST', paymentPath(), { body: { method: 'checkout', invoiceRecipientName: 'Fluggruppe A' } });
        expect(online.status).toBe(200);
        const body = await online.json();
        expect(body).toEqual({ method: 'checkout', checkoutUrl: 'https://pay.example.com/c/1', paymentId: expect.any(String) });
        expect(repository.movements[`arrival/${KEY}`].paymentMethod).toEqual({ method: 'checkout', status: 'pending' });
        expect(cardPayments.entries[body.paymentId]).not.toHaveProperty('invoiceRecipientName');

        storeArrival(OTHER_KEY, {}, lszt.policy);
        const cash = await send('POST', paymentPath(OTHER_KEY), {
          uid: 'kiosk', server: 'lszt', body: { method: 'cash', invoiceRecipientName: 'Fluggruppe A' },
        });
        expect(cash.status).toBe(200);
        expect(await cash.json()).toEqual({ method: 'cash' });
        expect(repository.movements[`arrival/${OTHER_KEY}`].paymentMethod).toEqual({ method: 'cash' });
      });

      it('never offers the terminal to the pilot app, writing nothing', async () => {
        storeOwn(KEY, {}, lszt.policy);
        const before = JSON.parse(JSON.stringify(repository.movements[`arrival/${KEY}`]));

        await expectError(await send('POST', paymentPath(), { server: 'lszt', token: loginToken(), body: { method: 'card' } }), 400, {
          code: 'invalid-argument', message: 'This payment method is not offered for this arrival', details: { reason: 'method-not-offered' },
        });
        expect(cardPayments.create).not.toHaveBeenCalled();
        expect(cardPayments.entries).toEqual({});
        expect(repository.movements[`arrival/${KEY}`]).toEqual(before);
      });

      it('answers 409 no-payment-due for a stored fee below one cent, writing nothing', async () => {
        storeOwn(KEY, { feeTotalGross: 0.004 });

        await expectError(await send('POST', paymentPath(), { body: { method: 'checkout' } }), 409, {
          code: 'failed-precondition', message: 'No landing fee is due for this arrival', details: { reason: 'no-payment-due' },
        });
        expect(cardPayments.entries).toEqual({});
        expect(repository.movements[`arrival/${KEY}`].paymentMethod).toBeUndefined();
      });

      it.each([
        ['amount', { method: 'checkout', amount: 1 }],
        ['owner', { method: 'checkout', owner: 'other-uid' }],
        ['status', { method: 'checkout', status: 'completed' }],
      ])('refuses a body with %s, recording nothing', async (field, body) => {
        storeOwn();

        await expectError(await send('POST', paymentPath(), { body }), 400, {
          code: 'invalid-argument',
          message: 'Validation failed',
          details: { reason: 'validation-failed', validationErrors: [{ field, reason: 'unknown-field' }] },
        });
        expect(repository.recordPaymentMethodIf).not.toHaveBeenCalled();
        expect(cardPayments.create).not.toHaveBeenCalled();
      });

      it.each([['a string', 'twint'], ['null', null], ['a list with a number', ['twint', 1]]])(
        'answers 400 for paymentMethodTypes as %s', async (label, paymentMethodTypes) => {
          storeOwn();
          await expectError(await send('POST', paymentPath(), { body: { method: 'checkout', paymentMethodTypes } }), 400, {
            code: 'invalid-argument',
            message: 'Validation failed',
            details: { reason: 'validation-failed', validationErrors: [{ field: 'paymentMethodTypes', reason: 'not-a-list-of-strings' }] },
          });
          expect(repository.recordPaymentMethodIf).not.toHaveBeenCalled();
        });

      it('refuses a limit of the online payment that is not offered', async () => {
        storeOwn();
        await expectError(await send('POST', paymentPath(), { body: { method: 'checkout', paymentMethodTypes: ['twint'] } }), 400, {
          code: 'invalid-argument',
          message: 'This payment method is not offered for this arrival',
          details: { reason: 'method-not-offered' },
        });
        expect(cardPayments.create).not.toHaveBeenCalled();
      });

      it('answers 400 for a body without method, a recipient that is no string and a body that is no object', async () => {
        storeOwn();
        await expectError(await send('POST', paymentPath(), { body: { foo: 1 } }), 400, {
          code: 'invalid-argument',
          message: 'Validation failed',
          details: { reason: 'validation-failed', validationErrors: [{ field: 'method', reason: 'required' }, { field: 'foo', reason: 'unknown-field' }] },
        });
        await expectError(await send('POST', paymentPath(), { body: { method: 'invoice', invoiceRecipientName: 5 } }), 400, {
          code: 'invalid-argument',
          message: 'Validation failed',
          details: { reason: 'validation-failed', validationErrors: [{ field: 'invoiceRecipientName', reason: 'not-a-string' }] },
        });
        expect((await send('POST', paymentPath(), { body: ['checkout'] })).status).toBe(400);
        expect((await send('POST', paymentPath(), { body: { method: 'invoice', invoiceRecipientName: 'x'.repeat(70 * 1024) } })).status).toBe(400);
        expect(repository.recordPaymentMethodIf).not.toHaveBeenCalled();
      });

      it('answers 400 for a method that is not offered', async () => {
        storeOwn();

        await expectError(await send('POST', paymentPath(), { body: { method: 'invoice', invoiceRecipientName: 'X' } }), 400, {
          code: 'invalid-argument', message: 'This payment method is not offered for this arrival', details: { reason: 'method-not-offered' },
        });
      });

      it('answers 409 for a paid, a due-less, a locked arrival and a failed checkout', async () => {
        storeOwn(KEY, { paymentMethod: { method: 'checkout', status: 'completed' } });
        await expectError(await send('POST', paymentPath(), { body: { method: 'checkout' } }), 409, {
          code: 'failed-precondition', message: 'The landing fee is already paid or its payment arranged', details: { reason: 'already-paid' },
        });

        storeOwn(KEY, { feeTotalGross: 0 });
        await expectError(await send('POST', paymentPath(), { body: { method: 'checkout' } }), 409, {
          code: 'failed-precondition', message: 'No landing fee is due for this arrival', details: { reason: 'no-payment-due' },
        });

        repository = fakeRepository({ settings: { lockDate: LOCK_DATE, lockDateIso: LOCK_DATE_ISO } });
        storeOwn(KEY, { dateTime: BEFORE_LOCK, negativeTimestamp: -Date.parse(BEFORE_LOCK) });
        await expectError(await send('POST', paymentPath(), { body: { method: 'checkout' } }), 409, {
          code: 'failed-precondition', message: 'Movement is locked', details: { reason: 'movement-locked' },
        });
        expect(cardPayments.create).not.toHaveBeenCalled();

        repository = fakeRepository();
        storeOwn();
        cardPayments.checkout = { failed: true };
        await expectError(await send('POST', paymentPath(), { body: { method: 'checkout' } }), 409, {
          code: 'failed-precondition', message: 'The online payment could not be started', details: { reason: 'checkout-failed' },
        });
      });

      it('answers a Firebase pilot 404 and the pilot app 403 for another pilot\'s arrival', async () => {
        storeArrival(KEY, { createdBy: 'other@example.com' });

        await expectError(await send('POST', paymentPath(), { body: { method: 'checkout' } }), 404, NOT_FOUND_MOVEMENT);
        await expectError(await send('POST', paymentPath(), { token: loginToken(), body: { method: 'checkout' } }), 403, {
          code: 'permission-denied', message: 'Not allowed to pay this movement', details: { reason: 'not-owner' },
        });
        expect(repository.recordPaymentMethodIf).not.toHaveBeenCalled();
        expect(cardPayments.create).not.toHaveBeenCalled();
      });

      it('answers 401 without a token and 403 to the pilot app without movements:write', async () => {
        storeOwn();
        await expectError(await send('POST', paymentPath(), { uid: null, body: { method: 'checkout' } }), 401,
          expect.objectContaining({ code: 'unauthenticated' }));
        await expectError(await send('POST', paymentPath(), { token: loginToken({ scope: 'movements:read' }), body: { method: 'checkout' } }), 403,
          expect.objectContaining({ details: { reason: 'insufficient-scope' } }));
        expect(repository.recordPaymentMethodIf).not.toHaveBeenCalled();
      });

      it('logs a recorded payment with ids only', async () => {
        storeOwn();
        const response = await send('POST', paymentPath(), { body: { method: 'checkout' } });
        const { paymentId } = await response.json();

        expect(logger.info).toHaveBeenCalledWith('Arrival payment recorded', {
          requestId: expect.any(String), uid: 'pilot-uid', key: KEY, method: 'checkout', paymentId,
        });
        expectNoSecretsLogged();
      });

      it('logs a recorded cash payment without a payment id', async () => {
        storeArrival(KEY, {}, lszt.policy);
        await send('POST', paymentPath(), { uid: 'kiosk', server: 'lszt', body: { method: 'cash' } });

        expect(logger.info.mock.calls).toEqual([['Arrival payment recorded', {
          requestId: expect.any(String), uid: 'kiosk', key: KEY, method: 'cash',
        }]]);
        expect(logger.info.mock.calls[0][1]).not.toHaveProperty('paymentId');
      });

      it('logs a refusal with its reason only, also for validation errors', async () => {
        storeOwn(KEY, { paymentMethod: { method: 'checkout', status: 'completed' } });
        await send('POST', paymentPath(), { body: { method: 'checkout' } });
        await send('POST', paymentPath(), { body: { method: 'checkout', amount: 1 } });

        expect(logger.info.mock.calls).toEqual([
          ['Arrival payment refused', { requestId: expect.any(String), uid: 'pilot-uid', key: KEY, reason: 'already-paid' }],
          ['Arrival payment refused', { requestId: expect.any(String), uid: 'pilot-uid', key: KEY, reason: 'validation-failed' }],
        ]);
        expectNoSecretsLogged();
      });

      it('logs a refusal of the pilot app with its uid, never its token or address', async () => {
        storeArrival(KEY, { createdBy: 'other@example.com' });
        const token = loginToken();
        await send('POST', paymentPath(), { token, body: { method: 'checkout' } });

        expect(logger.info.mock.calls).toEqual([['Arrival payment refused', {
          requestId: expect.any(String), uid: `login:${SUB}`, key: KEY, reason: 'not-owner',
        }]]);
        const text = loggedText();
        expect(text).not.toContain(token);
        expect(text).not.toContain(token.split('.')[2]);
        expect(text).not.toContain('other@example.com');
        expectNoSecretsLogged();
      });

      it('answers 500 without detail when recording fails', async () => {
        storeOwn();
        repository.recordPaymentMethodIf.mockRejectedValue(new Error('transaction failed at arrivals/x'));

        await expectError(await send('POST', paymentPath(), { body: { method: 'checkout' } }), 500,
          expect.objectContaining({ code: 'internal' }));
        expect(loggedText()).not.toContain('pilot@example.com');
      });
    });

    describe('GET .../payment/:paymentId', () => {
      it('answers the caller\'s own entry: status and method only', async () => {
        storeOwn();
        storeEntry(PAYMENT_ID);
        for (const prefix of ['/api', '']) {
          const response = await send('GET', statusPath(PAYMENT_ID, KEY, prefix));

          expect(response.status).toBe(200);
          expect(response.headers.get('cache-control')).toBe('no-store');
          expect(await response.json()).toEqual({ status: 'pending', method: 'card' });
        }
        expect(logger.info).not.toHaveBeenCalled();
      });

      it('adds the checkout URL of a pending online payment only when it is https', async () => {
        storeOwn();
        storeEntry(PAYMENT_ID, { method: 'checkout', data: STRIPE_URL });
        expect(await (await send('GET', statusPath())).json()).toEqual({ status: 'pending', method: 'checkout', checkoutUrl: STRIPE_URL });

        storeEntry(PAYMENT_ID, { method: 'checkout', data: 'http://pay.example.com/c/1' });
        expect(await (await send('GET', statusPath())).json()).toEqual({ status: 'pending', method: 'checkout' });
      });

      it('lets an admin see a legacy entry without owner', async () => {
        storeOwn();
        storeEntry(PAYMENT_ID, { owner: undefined, status: 'success' });

        const response = await send('GET', statusPath(), { uid: 'admin-uid' });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ status: 'success', method: 'card' });
      });

      it('answers every unknown, foreign or invalid payment with the same 404', async () => {
        storeOwn();
        storeArrival(OTHER_KEY, { createdBy: 'pilot@example.com' });
        const foreignId = '-Nforeignaaaaaaaaaaa';
        const otherArrivalId = '-Notherarrivalaaaaaa';
        const legacyId = '-Nlegacyaaaaaaaaaaaa';
        storeEntry(foreignId, { owner: 'other-uid' });
        storeEntry(otherArrivalId, { arrivalReference: OTHER_KEY });
        storeEntry(legacyId, { owner: undefined });
        const paths = [
          statusPath(foreignId),
          statusPath(otherArrivalId),
          statusPath(legacyId),
          statusPath('-Nmissingaaaaaaaaaaa'),
          statusPath('short'),
          statusPath('-Nabc.def45678901234'),
          statusPath(PAYMENT_ID, 'a.b'),
          statusPath(PAYMENT_ID, '-Nmissing'),
        ];
        for (const path of paths) {
          await expectError(await send('GET', path), 404, NOT_FOUND_PAYMENT);
        }
        // A refusal is not logged: there is nothing to tell apart.
        expect(logger.info).not.toHaveBeenCalled();
        expect(logger.warn).not.toHaveBeenCalled();
      });

      it('lets an admin see the entry of another caller', async () => {
        storeOwn();
        storeEntry(PAYMENT_ID, { owner: 'pilot-uid', status: 'failure' });

        const response = await send('GET', statusPath(), { uid: 'admin-uid' });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ status: 'failure', method: 'card' });
      });

      it('answers 404 to a token whose address is not verified, for its own-looking arrival and entry', async () => {
        storeOwn();
        storeEntry(PAYMENT_ID, { owner: 'unverified-uid' });

        await expectError(await send('GET', statusPath(), { uid: 'unverified-uid' }), 404, NOT_FOUND_PAYMENT);
        await expectError(await send('POST', cancelPath(), { uid: 'unverified-uid' }), 404, NOT_FOUND_PAYMENT);
        expect(cardPayments.cancelPending).not.toHaveBeenCalled();
        expect(cardPayments.entries[PAYMENT_ID].status).toBe('pending');
      });

      it('answers 404 for the entry of an arrival the caller may not pay', async () => {
        storeArrival(KEY, { createdBy: 'other@example.com' });
        storeEntry(PAYMENT_ID);

        await expectError(await send('GET', statusPath()), 404, NOT_FOUND_PAYMENT);
      });

      it('answers 404 to the guest for an entry of the kiosk', async () => {
        storeArrival(KEY, {}, lszt.policy);
        storeEntry(PAYMENT_ID, { owner: 'kiosk' });

        expect((await send('GET', statusPath(), { uid: 'kiosk', server: 'lszt' })).status).toBe(200);
        await expectError(await send('GET', statusPath(), { uid: 'guest', server: 'lszt' }), 404, NOT_FOUND_PAYMENT);
      });

      it('reads nothing for an invalid key or id', async () => {
        await send('GET', statusPath('short'));
        await send('GET', statusPath(PAYMENT_ID, 'a.b'));

        expect(repository.findMovement).not.toHaveBeenCalled();
        expect(cardPayments.find).not.toHaveBeenCalled();
      });

      it('answers 401 to the central login and without a token, with no-store', async () => {
        storeOwn();
        storeEntry(PAYMENT_ID, { owner: `login:${SUB}` });

        await expectError(await send('GET', statusPath(), { token: loginToken() }), 401, expect.objectContaining({ code: 'unauthenticated' }));
        await expectError(await send('GET', statusPath(), { uid: null }), 401, expect.objectContaining({ code: 'unauthenticated' }));
        expect(cardPayments.find).not.toHaveBeenCalled();
      });
    });

    describe('POST .../payment/:paymentId/cancel', () => {
      it('cancels a pending entry and answers its view, on both paths', async () => {
        storeOwn();
        for (const prefix of ['/api', '']) {
          storeEntry(PAYMENT_ID);
          const response = await send('POST', cancelPath(PAYMENT_ID, KEY, prefix));

          expect(response.status).toBe(200);
          expect(response.headers.get('cache-control')).toBe('no-store');
          expect(await response.json()).toEqual({ status: 'cancelled', method: 'card' });
          expect(cardPayments.entries[PAYMENT_ID].status).toBe('cancelled');
        }
        expect(cardPayments.cancelPending).toHaveBeenCalledWith(PAYMENT_ID);
      });

      it('answers the success that won and leaves it', async () => {
        storeOwn();
        storeEntry(PAYMENT_ID, { status: 'success' });

        const response = await send('POST', cancelPath());
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ status: 'success', method: 'card' });
        expect(cardPayments.entries[PAYMENT_ID].status).toBe('success');
        expect(logger.info.mock.calls).toEqual([['Card payment cancel answered', {
          requestId: expect.any(String), uid: 'pilot-uid', key: KEY, paymentId: PAYMENT_ID, status: 'success',
        }]]);
      });

      it('lets an admin cancel the pending entry of another caller', async () => {
        storeOwn();
        storeEntry(PAYMENT_ID, { owner: 'pilot-uid' });

        const response = await send('POST', cancelPath(), { uid: 'admin-uid' });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ status: 'cancelled', method: 'card' });
        expect(cardPayments.entries[PAYMENT_ID].status).toBe('cancelled');
      });

      it('lets the kiosk cancel its entry and answers the guest 404 for it', async () => {
        storeArrival(KEY, {}, lszt.policy);
        storeEntry(PAYMENT_ID, { owner: 'kiosk' });

        await expectError(await send('POST', cancelPath(), { uid: 'guest', server: 'lszt' }), 404, NOT_FOUND_PAYMENT);
        expect(cardPayments.entries[PAYMENT_ID].status).toBe('pending');
        const response = await send('POST', cancelPath(), { uid: 'kiosk', server: 'lszt' });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ status: 'cancelled', method: 'card' });
      });

      it('ignores a request body', async () => {
        storeOwn();
        storeEntry(PAYMENT_ID);

        const response = await send('POST', cancelPath(), { body: { status: 'success', owner: 'other-uid' } });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ status: 'cancelled', method: 'card' });
        expect((await send('POST', cancelPath(), { raw: 'not json' })).status).toBe(200);
      });

      it('answers 404 alike for unknown, foreign, legacy or invalid payments and cancels none of them', async () => {
        storeOwn();
        storeArrival(OTHER_KEY, { createdBy: 'pilot@example.com' });
        storeEntry('-Nforeignaaaaaaaaaaa', { owner: 'other-uid' });
        storeEntry('-Notherarrivalaaaaaa', { arrivalReference: OTHER_KEY });
        storeEntry('-Nlegacyaaaaaaaaaaaa', { owner: undefined });
        for (const path of [
          cancelPath('-Nforeignaaaaaaaaaaa'), cancelPath('-Notherarrivalaaaaaa'), cancelPath('-Nlegacyaaaaaaaaaaaa'),
          cancelPath('-Nmissingaaaaaaaaaaa'), cancelPath('short'), cancelPath(PAYMENT_ID, 'a.b'),
        ]) {
          await expectError(await send('POST', path), 404, NOT_FOUND_PAYMENT);
        }
        expect(cardPayments.cancelPending).not.toHaveBeenCalled();
        expect(cardPayments.entries['-Nforeignaaaaaaaaaaa'].status).toBe('pending');
        expect(logger.info).not.toHaveBeenCalled();
      });

      it('answers 404 when the entry vanished meanwhile', async () => {
        storeOwn();
        storeEntry(PAYMENT_ID);
        cardPayments.cancelPending.mockResolvedValue(null);

        await expectError(await send('POST', cancelPath()), 404, NOT_FOUND_PAYMENT);
      });

      it('answers 401 to the central login and without a token', async () => {
        storeOwn();
        storeEntry(PAYMENT_ID, { owner: `login:${SUB}` });

        await expectError(await send('POST', cancelPath(), { token: loginToken() }), 401, expect.objectContaining({ code: 'unauthenticated' }));
        await expectError(await send('POST', cancelPath(), { uid: null }), 401, expect.objectContaining({ code: 'unauthenticated' }));
        expect(cardPayments.cancelPending).not.toHaveBeenCalled();
      });

      it('logs the cancel with ids and the answered status only', async () => {
        storeOwn();
        storeEntry(PAYMENT_ID);
        await send('POST', cancelPath());

        expect(logger.info.mock.calls).toEqual([['Card payment cancel answered', {
          requestId: expect.any(String), uid: 'pilot-uid', key: KEY, paymentId: PAYMENT_ID, status: 'cancelled',
        }]]);
        expectNoSecretsLogged();
      });
    });

    describe('invoice recipients of the stored list', () => {
      // The repository's own loadPaymentFacts on a database that lists
      // pilot@example.com for Fluggruppe A; the rest stays in memory.
      const withStoredRecipients = () => {
        const database = {
          ref: path => ({
            once: async () => ({
              val: () => (path === '/settings/invoiceRecipients'
                ? [{ name: 'Fluggruppe A', emails: ['pilot@example.com'] }]
                : null),
            }),
          }),
        };
        const adapter = createRtdbMovementRepository({ db: () => database });
        repository.loadPaymentFacts = jest.fn(adapter.loadPaymentFacts);
      };
      // The shared guest account after a session set an address on it,
      // without proving it.
      const withUnprovenGuestAddress = async run => {
        EMAILS.guest = 'pilot@example.com';
        UNVERIFIED.add('guest');
        try {
          await run();
        } finally {
          delete EMAILS.guest;
          UNVERIFIED.delete('guest');
        }
      };

      // The shared guest account after a session set an address on it and
      // proved it (a verification link sent with the guest's own token).
      const withProvenSharedAddress = async (uid, run) => {
        EMAILS[uid] = 'pilot@example.com';
        try {
          await run();
        } finally {
          delete EMAILS[uid];
        }
      };

      it.each(['guest', 'kiosk'])('offers no recipient to the shared %s session, even with a proven address', async uid => {
        withStoredRecipients();
        storeArrival(KEY);

        await withProvenSharedAddress(uid, async () => {
          const response = await send('GET', paymentPath(), { uid });
          expect(response.status).toBe(200);
          expect((await response.json()).options).not.toContainEqual(expect.objectContaining({ method: 'invoice' }));
        });
      });

      it('refuses an invoice to the shared guest session with a proven address, writing nothing', async () => {
        withStoredRecipients();
        storeArrival(KEY);
        const before = JSON.parse(JSON.stringify(repository.movements[`arrival/${KEY}`]));

        await withProvenSharedAddress('guest', async () => {
          await expectError(await send('POST', paymentPath(), {
            uid: 'guest', body: { method: 'invoice', invoiceRecipientName: 'Fluggruppe A' },
          }), 400, {
            code: 'invalid-argument', message: 'This payment method is not offered for this arrival', details: { reason: 'method-not-offered' },
          });
        });
        expect(repository.movements[`arrival/${KEY}`]).toEqual(before);
        expect(cardPayments.create).not.toHaveBeenCalled();
      });

      it('offers the recipients listed for a proven address', async () => {
        withStoredRecipients();
        storeOwn();

        const response = await send('GET', paymentPath());
        expect(response.status).toBe(200);
        expect((await response.json()).options).toEqual([
          { method: 'checkout' }, { method: 'invoice', invoiceRecipientName: 'Fluggruppe A' },
        ]);
      });

      it('offers no recipient for an address that is not proven', async () => {
        withStoredRecipients();
        storeArrival(KEY);

        await withUnprovenGuestAddress(async () => {
          const response = await send('GET', paymentPath(), { uid: 'guest' });
          expect(response.status).toBe(200);
          expect((await response.json()).options).toEqual([{ method: 'checkout' }]);
        });
      });

      it('refuses an invoice for an address that is not proven, writing nothing', async () => {
        withStoredRecipients();
        storeArrival(KEY);
        const before = JSON.parse(JSON.stringify(repository.movements[`arrival/${KEY}`]));

        await withUnprovenGuestAddress(async () => {
          await expectError(await send('POST', paymentPath(), {
            uid: 'guest', body: { method: 'invoice', invoiceRecipientName: 'Fluggruppe A' },
          }), 400, {
            code: 'invalid-argument', message: 'This payment method is not offered for this arrival', details: { reason: 'method-not-offered' },
          });
        });
        expect(repository.movements[`arrival/${KEY}`]).toEqual(before);
        expect(cardPayments.create).not.toHaveBeenCalled();
      });
    });

    describe('registerArrivalPaymentRoutes', () => {
      const routesOf = app => app.router.stack
        .filter(layer => layer.route)
        .map(layer => [Object.keys(layer.route.methods).sort(), layer.route.path, layer.route.stack.length]);

      it('names the paths of the four routes', () => {
        expect(PAYMENT_PATHS).toEqual(['/app/movements/arrivals/:key/payment', '/api/app/movements/arrivals/:key/payment']);
        expect(PAYMENT_STATUS_PATHS).toEqual([
          '/app/movements/arrivals/:key/payment/:paymentId', '/api/app/movements/arrivals/:key/payment/:paymentId',
        ]);
        expect(PAYMENT_CANCEL_PATHS).toEqual([
          '/app/movements/arrivals/:key/payment/:paymentId/cancel', '/api/app/movements/arrivals/:key/payment/:paymentId/cancel',
        ]);
      });

      it('registers the options, the choice, the status and the cancel, no-store first after the request id', () => {
        const app = express();
        registerArrivalPaymentRoutes(app, lsze.serverConfig, {
          auth: fakeAuth, db: fakeDb, repository: fakeRepository(), cardPayments: fakeCardPayments(),
        });

        expect(routesOf(app)).toEqual([
          [['get'], PAYMENT_PATHS, 5],
          [['post'], PAYMENT_PATHS, 6],
          [['get'], PAYMENT_STATUS_PATHS, 4],
          [['post'], PAYMENT_CANCEL_PATHS, 4],
        ]);
        app.router.stack.filter(layer => layer.route).forEach(layer => {
          expect(layer.route.stack[0].name).toBe('requestId');
          expect(layer.route.stack[1].name).toBe('noStore');
        });
      });

      it('answers 500 when the config lacks the policy fields', async () => {
        const app = express();
        registerArrivalPaymentRoutes(app, { firebaseProjectId: 'x' }, {
          auth: fakeAuth, db: fakeDb, repository: proxy(() => repository), cardPayments: proxy(() => cardPayments),
        });
        const server = await listen(app);
        try {
          storeOwn();
          const response = await server.request(paymentPath(), { headers: { Authorization: 'Bearer token-pilot-uid' } });
          expect(response.status).toBe(500);
          expect((await response.json()).error.code).toBe('internal');
        } finally {
          await server.close();
        }
      });

      it('is exported by the movements module', () => {
        expect(movementsModule.registerArrivalPaymentRoutes).toBe(registerArrivalPaymentRoutes);
      });
    });
  });
});
