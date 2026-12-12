/** @jest-environment node */
'use strict';

jest.mock('firebase-functions/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const express = require('express');
const logger = require('firebase-functions/logger');
const { registerPilotAppRoutes } = require('./pilotAppRoutes');
const { appConfigOf } = require('../domain/appConfig');
const { listen } = require('../../api/http/testing/listen');

// A generated project config (tasks/generateServerConfig.js).
const CONFIG = Object.freeze({
  project: 'lsxy',
  env: 'test',
  firebaseProjectId: 'lsxy-test',
  reportApiEnabled: false,
  memberManagement: false,
  movementDetectionEnabled: false,
  movementWritesViaApi: false,
  lockOnDateTime: false,
  loginForm: 'email',
  enabledFlightTypes: ['private', 'instruction'],
  aircraftCategories: ['Flugzeug', 'Motorsegler'],
  aerodrome: {
    ICAO: 'LSXY',
    name: 'Testflugplatz',
    timeZone: 'Europe/Zurich',
    referencePoint: { lat: 47.1, lon: 9.2 },
    runways: [{ name: '12', type: 'A' }, { name: '30', type: 'A' }],
    departureRoutes: [{ name: 'N', label: 'Nord' }],
    arrivalRoutes: [{ name: 'N', label: 'Nord' }],
    noRunwayIfHelicopter: true,
  },
  paymentMethods: [{ name: 'checkout', authCondition: 'notKiosk' }, { name: 'invoice' }],
  homebasePayment: true,
  themeColor: '#063155',
  appUrl: 'https://lsxy-test.web.app',
  departureCommitRequirements: [{ de: 'Meine Ausweise sind gültig.', en: 'My documents are valid.' }],
  centralLogin: {
    issuer: 'https://app.example.ch',
    jwksUri: 'https://app.example.ch/oidc/jwks',
    audience: 'flightbox-lsxy-test',
  },
});

describe('functions', () => {
  describe('pilotApp/http/pilotAppRoutes', () => {
    let server;

    beforeAll(async () => {
      const app = express();
      registerPilotAppRoutes(app, CONFIG);
      server = await listen(app);
    });

    afterAll(() => server.close());

    beforeEach(() => jest.clearAllMocks());

    describe('GET /app/config', () => {
      it.each(['/api/app/config', '/app/config'])('answers the instance configuration on %s, without login', async path => {
        const response = await server.request(path);

        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('public, max-age=300');
        expect(response.headers.get('content-type')).toMatch(/^application\/json/);
        expect(response.headers.get('x-request-id')).toBeTruthy();
        expect(await response.json()).toEqual(appConfigOf(CONFIG));
      });

      it('answers the same with any Authorization header (it does not check one)', async () => {
        const response = await server.request('/api/app/config', { headers: { Authorization: 'Bearer not-a-token' } });

        expect(response.status).toBe(200);
        expect((await response.json()).icao).toBe('LSXY');
      });

      it('gives of centralLogin only the audience', async () => {
        const body = await (await server.request('/api/app/config')).json();

        expect(body.centralLogin).toEqual({ audience: 'flightbox-lsxy-test' });
        expect(JSON.stringify(body)).not.toContain('https://app.example.ch');
      });

      it('answers 500 for a config without the fields, and logs it', async () => {
        const app = express();
        registerPilotAppRoutes(app, { reportApiEnabled: true, firebaseProjectId: 'lsxy-test' });
        const old = await listen(app);
        try {
          const response = await old.request('/api/app/config');

          expect(response.status).toBe(500);
          expect(await response.json()).toEqual({ error: { code: 'internal', message: 'Internal error' } });
          expect(logger.error).toHaveBeenCalledWith('API request failed', expect.objectContaining({
            error: expect.stringContaining('Invalid app config'),
          }));
        } finally {
          await old.close();
        }
      });
    });
  });
});
