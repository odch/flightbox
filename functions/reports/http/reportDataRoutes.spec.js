/** @jest-environment node */
'use strict';

jest.mock('firebase-functions/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }));
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('firebase-admin/database', () => ({ getDatabase: jest.fn() }));

const express = require('express');
const logger = require('firebase-functions/logger');
const { registerReportDataRoutes } = require('./reportDataRoutes');
const { listen } = require('../../api/http/testing/listen');
const { createFakeRtdb } = require('../airstat/testing/fakeRtdb');
const { monthRange } = require('../airstat/zurichTime');
const { generateAirstatReport } = require('../airstat');

const YEAR = 2026;
const MONTH = 3;
// March 2026 in Zurich: summer time starts on the 29th
const RANGE = monthRange(YEAR, MONTH);
const BEFORE_START = '2026-02-28T22:59:59.999Z';
const AFTER_END = '2026-03-31T22:00:00.000Z';

const AIRSTAT_PATH = '/reports/airstat';
const LANDINGS_PATH = '/reports/landings/arrivals';
const INVOICES_PATH = '/reports/invoices/arrivals';
const MONTH_QUERY = `year=${YEAR}&month=${MONTH}`;

// What the ID tokens carry: `token-<uid>` is a valid token of that uid
const TOKEN_CLAIMS = {
  // the static admin login of a project with shared access: no address
  a1: {},
  p1: { email: 'pilot@example.com', email_verified: true },
  r1: { email: 'reader@example.com', email_verified: true },
  guest: {},
  kiosk: {},
};

// Firebase rejects everything else: access tokens of the central login and
// API keys are no Firebase ID tokens
const authClient = {
  verifyIdToken: jest.fn(async token => {
    if (!token.startsWith('token-')) {
      throw Object.assign(new Error('Decoding Firebase ID token failed.'), { code: 'auth/argument-error' });
    }
    const uid = token.slice('token-'.length);
    return { uid, ...(TOKEN_CLAIMS[uid] || {}) };
  }),
};

// An access token of the central login: a JWT of its issuer (unsigned here;
// only its shape matters)
function loginShapedToken() {
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  return [
    part({ alg: 'RS256', typ: 'at+jwt', kid: 'k1' }),
    part({ iss: 'https://login.example.com', sub: 'acc-1', aud: 'flightbox-test', email: 'admin@example.com' }),
    'c2lnbmF0dXJl',
  ].join('.');
}

const ACCESS = {
  // the guest and kiosk sessions with an admin entry, which the use case
  // still refuses
  admins: { a1: true, guest: true, kiosk: true },
  // r1 is on the read-access list: it may read the movement list, not the
  // reports. The aircraft lists are reference data of the airstat CSV.
  settings: { readAccess: { 'reader@example%2Ecom': true }, aircrafts: { club: { HBKOF: true } } },
  aerodromes: { LSZH: { name: 'Zürich' }, LSZE: { name: 'Bad Ragaz' } },
};

// What the engine needs of the project config (tasks/generateServerConfig.js)
const AERODROME = Object.freeze({ ICAO: 'LSZE', runways: [{ name: '12', type: 'A' }, { name: '30', type: 'A' }] });
const MEMBERS_CONFIG = Object.freeze({ aerodrome: AERODROME, memberManagement: true });
const PLAIN_CONFIG = Object.freeze({ aerodrome: AERODROME });

// Every reference data read of the airstat engine
const REFERENCE_READS = [
  { path: '/settings/aircrafts/club' },
  { path: '/settings/aircrafts/homeBase' },
  { path: '/aerodromes' },
];

// A departure and an arrival in March (at its first and last instant in
// Zurich) and one movement each just outside it, with every personal field
const AIRSTAT_STORE = {
  ...ACCESS,
  departures: {
    '-NdPrev': {
      dateTime: BEFORE_START, negativeTimestamp: -Date.parse(BEFORE_START), immatriculation: 'HBPRV',
      flightType: 'private', aircraftCategory: 'Flugzeug', departureRoute: 'S', location: 'LSZB',
      lastname: 'Vormonat', email: 'vormonat@example.com',
    },
    '-NdFirst': {
      dateTime: RANGE.startAt,
      negativeTimestamp: -Date.parse(RANGE.startAt),
      immatriculation: 'HBKOF',
      aircraftType: 'C172',
      aircraftCategory: 'Flugzeug',
      mtow: 750,
      flightType: 'private',
      departureRoute: 'N',
      runway: '30',
      duration: '01:00',
      location: 'LSZH',
      locationName: 'Zürich',
      passengerCount: 1,
      firstname: 'Max',
      lastname: 'Muster',
      email: 'max@example.com',
      phone: '+41 79 123 45 67',
      memberNr: '4711',
      remarks: 'Tankstopp',
      createdBy: 'p1',
      createdBy_orderKey: 'p1_-1772319600000',
      customsFormId: 'cf-1',
    },
  },
  arrivals: {
    '-NaLast': {
      dateTime: RANGE.endAt,
      negativeTimestamp: -Date.parse(RANGE.endAt),
      immatriculation: 'HBKOF',
      aircraftType: 'C172',
      aircraftCategory: 'Flugzeug',
      mtow: 750,
      flightType: 'private',
      arrivalRoute: 'N',
      runway: '30',
      location: 'LSZH',
      locationName: 'Zürich',
      passengerCount: 1,
      landingCount: 2,
      goAroundCount: 0,
      landingFeeTotal: 40,
      goAroundFeeTotal: 0,
      feeTotalNet: 37.14,
      feeVat: 2.86,
      feeRoundingDifference: 0,
      feeTotalGross: 40,
      paymentMethod: { method: 'invoice', invoiceRecipientName: 'MG Ragaz', status: 'completed', paymentIntentId: 'pi_1' },
      firstname: 'Erika',
      lastname: 'Beispiel',
      email: 'erika@example.com',
      phone: '+41 79 765 43 21',
      memberNr: '815',
      remarks: 'Zwei Landungen',
      createdBy: 'p1',
    },
    '-NaNext': {
      dateTime: AFTER_END, negativeTimestamp: -Date.parse(AFTER_END), immatriculation: 'HBNXT',
      flightType: 'private', aircraftCategory: 'Flugzeug', arrivalRoute: 'S', landingCount: 1,
      lastname: 'Folgemonat', email: 'folgemonat@example.com',
    },
  },
};

// CDT and CDM (columns 14 and 15) are the time of the generation: the
// same placeholder in every data row, so two CSVs of the same data compare
const CREATION_COLUMNS = [13, 14];
function withoutCreationTime(csv, delimiter = ',') {
  return csv.split('\n').map((line, index) => {
    if (index === 0 || line === '') {
      return line;
    }
    const cells = line.split(delimiter);
    expect(cells[13]).toMatch(/^\d{8}$/);
    expect(cells[14]).toMatch(/^\d{4}$/);
    CREATION_COLUMNS.forEach(column => {
      cells[column] = '<creation>';
    });
    return cells.join(delimiter);
  }).join('\n');
}

// The CSV the engine makes of the same data, without its creation time
async function engineCsv(store, config, request) {
  const { csv } = await generateAirstatReport(createFakeRtdb(store), config, request, { now: 0 });
  return withoutCreationTime(csv, request.delimiter);
}

const AIRSTAT_HEADER = 'ARP,TYPMO,ACREG,TYPTR,NUMMO,ORIDE,PAX,DATMO,TIMMO,PIMO,TYPPI,DIRDE,CID,CDT,CDM';
const INTERNAL_HEADER = `${AIRSTAT_HEADER},KEY,MEMBERNR,LASTNAME,EMAIL,MTOW,CLUB,HOME_BASE,ORIGINAL_ORIDE,`
  + 'REMARKS,FEES,LDG_COUNT,GA_COUNT,PAYMENT_METHOD,INVOICE_RECIPIENT';
// The month of AIRSTAT_STORE without the internal columns: the departure,
// the arrival and the circuits of its second landing
const AIRSTAT_CSV = [
  AIRSTAT_HEADER,
  'LSZE,D,HBKOF,42,1,LSZH,1,20260301,0000,30,A,N,LSZE,<creation>,<creation>',
  'LSZE,A,HBKOF,42,1,LSZH,1,20260331,2359,30,A,N,LSZE,<creation>,<creation>',
  'LSZE,V,HBKOF,42,2,LSZE,1,20260331,2359,30,A,,LSZE,<creation>,<creation>',
  '',
].join('\n');

// Movements of March the engine cannot render: a dateTime the database
// rules do not allow, and a flight type it does not know
const INVALID_STORE = {
  ...ACCESS,
  departures: {
    '-NdBad': {
      dateTime: '2026-03-15T10:00:00Z', immatriculation: 'HBBAD', flightType: 'private',
      aircraftCategory: 'Flugzeug', departureRoute: 'N', lastname: 'Fehler', email: 'fehler@example.com',
    },
  },
  arrivals: {
    '-NaOdd': {
      dateTime: '2026-03-16T10:00:00.000Z', immatriculation: 'HBODD', flightType: 'bogus',
      aircraftCategory: 'Flugzeug', arrivalRoute: 'N', landingCount: 1, lastname: 'Seltsam',
      email: 'seltsam@example.com',
    },
  },
};

// One arrival per payment case of March, each with its own personal data
function storedArrival(n, day, fields) {
  const dateTime = `2026-03-${String(day).padStart(2, '0')}T08:00:00.000Z`;
  return {
    dateTime,
    negativeTimestamp: -Date.parse(dateTime),
    aircraftType: 'DR40',
    aircraftCategory: 'Flugzeug',
    flightType: 'private',
    arrivalRoute: 'N',
    runway: '30',
    location: 'LSZH',
    passengerCount: 0,
    goAroundCount: 0,
    feeTotalNet: 18.57,
    feeVat: 1.43,
    feeRoundingDifference: 0,
    feeTotalGross: 20,
    landingFeeTotal: 20,
    firstname: `First${n}`,
    lastname: `Last${n}`,
    email: `pilot${n}@example.com`,
    phone: `+41 79 000 00 ${n}`,
    memberNr: `M${n}`,
    remarks: `Bemerkung ${n}`,
    createdBy: `uid${n}`,
    ...fields,
  };
}

const ARRIVALS_STORE = {
  ...ACCESS,
  departures: {},
  arrivals: {
    '-Na00': storedArrival(0, 1, {
      dateTime: BEFORE_START, immatriculation: 'HBPRV', mtow: 750, landingCount: 1, paymentMethod: { method: 'cash' },
    }),
    '-Na01': storedArrival(1, 2, {
      immatriculation: 'HBKOF', mtow: 750, landingCount: 1, paymentMethod: { method: 'cash', status: 'completed' },
    }),
    '-Na02': storedArrival(2, 3, {
      immatriculation: 'HBXAB', mtow: 980, landingCount: 2,
      paymentMethod: { method: 'checkout', status: 'completed', checkoutSessionId: 'cs_2' },
    }),
    '-Na03': storedArrival(3, 4, {
      immatriculation: 'HBKOF', mtow: 750, landingCount: 3,
      paymentMethod: { method: 'invoice', invoiceRecipientName: 'MG Ragaz' },
    }),
    '-Na04': storedArrival(4, 5, {
      immatriculation: 'HBZCD', mtow: 1000, landingCount: 1, paymentMethod: { method: 'invoice' },
    }),
    '-Na05': storedArrival(5, 6, {
      immatriculation: 'HBZCD', mtow: 1000, landingCount: 1,
      paymentMethod: { method: 'invoice', invoiceRecipientName: '' },
    }),
    '-Na06': storedArrival(6, 7, {
      immatriculation: 'HBCRD', mtow: 980, landingCount: 1,
      paymentMethod: { method: 'card', status: 'completed', paymentIntentId: 'pi_6' },
    }),
    '-Na07': storedArrival(7, 8, {
      immatriculation: 'HBCRD', mtow: 980, landingCount: 1, paymentMethod: { method: 'card_external' },
    }),
    '-Na08': storedArrival(8, 9, {
      immatriculation: 'HBTWN', mtow: 750, landingCount: 1, paymentMethod: { method: 'twint_external' },
    }),
    '-Na09': storedArrival(9, 10, {
      immatriculation: 'HBPND', mtow: 750, landingCount: 1,
      paymentMethod: { method: 'invoice', invoiceRecipientName: 'MG Ragaz', status: 'pending' },
    }),
    '-Na10': storedArrival(10, 11, { immatriculation: 'HBUNP', mtow: 750, landingCount: 1 }),
    '-Na11': storedArrival(11, 12, {
      immatriculation: 'HBSTR', mtow: 750, landingCount: 1, paymentMethod: 'cash',
    }),
    '-Na12': storedArrival(12, 13, {
      immatriculation: '', mtow: 750, landingCount: 1, paymentMethod: { method: 'cash' },
    }),
    '-Na13': storedArrival(13, 14, {
      immatriculation: 'HBKOF', mtow: 750, landingCount: 1,
      paymentMethod: { method: 'cash', invoiceRecipientName: 'Stray AG' },
    }),
    '-Na14': storedArrival(14, 1, {
      dateTime: AFTER_END, immatriculation: 'HBNXT', mtow: 750, landingCount: 1, paymentMethod: { method: 'cash' },
    }),
  },
};

const PRINTED_FEES = { feeTotalNet: 18.57, feeVat: 1.43, feeRoundingDifference: 0, feeTotalGross: 20, landingFeeTotal: 20 };

const LANDINGS_ANSWER = {
  arrivals: [
    { key: '-Na01', immatriculation: 'HBKOF', mtow: 750, landingCount: 1 },
    { key: '-Na02', immatriculation: 'HBXAB', mtow: 980, landingCount: 2 },
    { key: '-Na03', immatriculation: 'HBKOF', mtow: 750, landingCount: 3 },
    { key: '-Na04', immatriculation: 'HBZCD', mtow: 1000, landingCount: 1 },
    { key: '-Na05', immatriculation: 'HBZCD', mtow: 1000, landingCount: 1 },
    { key: '-Na06', immatriculation: 'HBCRD', mtow: 980, landingCount: 1 },
    { key: '-Na07', immatriculation: 'HBCRD', mtow: 980, landingCount: 1 },
    { key: '-Na08', immatriculation: 'HBTWN', mtow: 750, landingCount: 1 },
    { key: '-Na09', immatriculation: 'HBPND', mtow: 750, landingCount: 1 },
    { key: '-Na10', immatriculation: 'HBUNP', mtow: 750, landingCount: 1 },
    { key: '-Na11', immatriculation: 'HBSTR', mtow: 750, landingCount: 1 },
    { key: '-Na13', immatriculation: 'HBKOF', mtow: 750, landingCount: 1 },
  ],
};

const INVOICES_ANSWER = {
  arrivals: [
    {
      key: '-Na01', dateTime: '2026-03-02T08:00:00.000Z', immatriculation: 'HBKOF', mtow: 750,
      firstname: 'First1', lastname: 'Last1', email: 'pilot1@example.com', flightType: 'private',
      ...PRINTED_FEES, paymentMethod: { method: 'cash' },
    },
    {
      key: '-Na02', dateTime: '2026-03-03T08:00:00.000Z', immatriculation: 'HBXAB', mtow: 980,
      firstname: 'First2', lastname: 'Last2', email: 'pilot2@example.com', flightType: 'private',
      ...PRINTED_FEES, paymentMethod: { method: 'checkout' },
    },
    {
      key: '-Na03', dateTime: '2026-03-04T08:00:00.000Z', immatriculation: 'HBKOF', mtow: 750,
      firstname: 'First3', lastname: 'Last3', email: 'pilot3@example.com', flightType: 'private',
      ...PRINTED_FEES, paymentMethod: { method: 'invoice', invoiceRecipientName: 'MG Ragaz' },
    },
    {
      key: '-Na12', dateTime: '2026-03-13T08:00:00.000Z', immatriculation: '', mtow: 750,
      firstname: 'First12', lastname: 'Last12', email: 'pilot12@example.com', flightType: 'private',
      ...PRINTED_FEES, paymentMethod: { method: 'cash' },
    },
    {
      key: '-Na13', dateTime: '2026-03-14T08:00:00.000Z', immatriculation: 'HBKOF', mtow: 750,
      firstname: 'First13', lastname: 'Last13', email: 'pilot13@example.com', flightType: 'private',
      ...PRINTED_FEES, paymentMethod: { method: 'cash' },
    },
  ],
};

const ADMIN_REQUIRED = {
  error: { code: 'permission-denied', message: 'Admins only', details: { reason: 'admin-required' } },
};
const invalidQuery = (...validationErrors) => ({
  error: {
    code: 'invalid-argument',
    message: 'Invalid query',
    details: { reason: 'validation-failed', validationErrors },
  },
});
const INTERNAL_ERROR = { error: { code: 'internal', message: 'Internal error' } };
// Movements the airstat CSV cannot render: the problem list of the
// API-key report (/v1/reports/airstat), without the stored keys
const INVALID_MOVEMENTS = {
  error: {
    code: 'unprocessable-entity',
    message: 'Some movements of this month cannot be reported. Correct them and try again.',
    details: {
      reason: 'invalid-movement-data',
      problems: [
        { code: 'invalid_date_time', list: 'departures', reference: 'DBAD', value: '2026-03-15T10:00:00Z' },
        { code: 'unknown_flight_type', list: 'arrivals', reference: 'AODD', value: 'bogus' },
      ],
    },
  },
};

const ROUTES = [
  ['airstat', `${AIRSTAT_PATH}?${MONTH_QUERY}&internal=true`],
  ['landings', `${LANDINGS_PATH}?${MONTH_QUERY}`],
  ['invoices', `${INVOICES_PATH}?${MONTH_QUERY}`],
];
const ROUTES_ON_BOTH_PATHS = ROUTES.flatMap(([report, path]) => [[report, path], [report, `/api${path}`]]);

const moveReads = calls => calls.filter(call => call.path === '/departures' || call.path === '/arrivals');
const paths = calls => calls.map(call => call.path);

// Every call of the logger, as one text
const allLogs = () => JSON.stringify([logger.info.mock.calls, logger.warn.mock.calls, logger.error.mock.calls]);
const reportLogs = () => logger.info.mock.calls.filter(([message]) => String(message).startsWith('Report data'));

describe('functions', () => {
  describe('reports/http/reportDataRoutes', () => {
    // ONE fake database per test, shared by appAuth's admin lookup and the
    // movement store, so its calls hold every read of a request
    let fake;
    let membersServer;
    let plainServer;

    const deps = () => ({ auth: () => authClient, db: () => fake });

    beforeAll(async () => {
      const membersApp = express();
      registerReportDataRoutes(membersApp, MEMBERS_CONFIG, deps());
      membersServer = await listen(membersApp);

      const plainApp = express();
      registerReportDataRoutes(plainApp, PLAIN_CONFIG, deps());
      plainServer = await listen(plainApp);
    });

    afterAll(async () => {
      await membersServer.close();
      await plainServer.close();
    });

    beforeEach(() => {
      jest.clearAllMocks();
      fake = createFakeRtdb(AIRSTAT_STORE);
    });

    const request = (path, { uid = 'a1', token, server = membersServer, headers = {}, method = 'GET' } = {}) => {
      const bearer = token !== undefined ? token : uid ? `token-${uid}` : null;
      return server.request(path, {
        method,
        headers: { ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}), ...headers },
      });
    };

    const json = async response => {
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('content-type')).toMatch(/^application\/json/);
      return response.json();
    };

    // The CSV of an answer, after its headers: a download of the file the
    // engine names, never cached
    const csvOf = async (response, fileName) => {
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8');
      expect(response.headers.get('content-disposition')).toBe(`attachment; filename="${fileName}"`);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('x-request-id')).toEqual(expect.any(String));
      return response.text();
    };

    describe('routes', () => {
      it('registers GET only, on both paths, behind requestId, noStore, appAuth and requireAdmin', () => {
        const app = express();
        registerReportDataRoutes(app, PLAIN_CONFIG, deps());
        const layers = app.router.stack.filter(layer => layer.route);

        expect(layers.map(layer => [Object.keys(layer.route.methods), layer.route.path])).toEqual([
          [['get'], ['/reports/airstat', '/api/reports/airstat']],
          [['get'], ['/reports/landings/arrivals', '/api/reports/landings/arrivals']],
          [['get'], ['/reports/invoices/arrivals', '/api/reports/invoices/arrivals']],
        ]);
        const chain = ['requestId', 'noStore', expect.any(String), 'requireAdmin', expect.any(String)];
        expect(layers.map(layer => layer.route.stack.map(entry => entry.name))).toEqual([chain, chain, chain]);
      });

      it('does not touch the database while registering', () => {
        const db = jest.fn();
        registerReportDataRoutes(express(), MEMBERS_CONFIG, { auth: () => authClient, db });
        expect(db).not.toHaveBeenCalled();
      });

      it.each(ROUTES)('answers no other method on the %s route', async (_, path) => {
        const response = await request(`/api${path}`, { method: 'POST' });

        expect(response.status).toBe(404);
        expect(fake.calls).toEqual([]);
      });
    });

    describe('callers without a Firebase ID token', () => {
      const CASES = ROUTES_ON_BOTH_PATHS.flatMap(([report, path]) => [
        ['no token', report, path, null],
        ['a forged token', report, path, 'forged'],
        ['an access token of the central login', report, path, loginShapedToken()],
        ['an API key', report, path, 'fbx_0123456789abcdef'],
      ]);

      it.each(CASES)('answers %s on the %s route %s with 401 without reading', async (_, report, path, token) => {
        const response = await request(path, { token: token === null ? undefined : token, uid: null });

        expect(response.status).toBe(401);
        expect(response.headers.get('www-authenticate')).toBe('Bearer');
        expect(response.headers.get('x-request-id')).toEqual(expect.any(String));
        expect((await json(response)).error.code).toBe('unauthenticated');
        expect(fake.calls).toEqual([]);
        if (token !== null) {
          expect(authClient.verifyIdToken).toHaveBeenCalledWith(token, true);
          expect(allLogs()).not.toContain(token);
        }
        expect(reportLogs()).toEqual([]);
      });

      it.each([
        ['revoked', 'auth/id-token-revoked'],
        ['expired', 'auth/id-token-expired'],
        ['of a disabled user', 'auth/user-disabled'],
      ])('answers an ID token that is %s with 401 without reading', async (_, code) => {
        authClient.verifyIdToken.mockRejectedValueOnce(Object.assign(new Error('rejected'), { code }));

        const response = await request(`/api${AIRSTAT_PATH}?${MONTH_QUERY}&internal=true`, { uid: 'a1' });

        expect(response.status).toBe(401);
        expect(response.headers.get('www-authenticate')).toBe('Bearer');
        expect((await json(response)).error.code).toBe('unauthenticated');
        expect(authClient.verifyIdToken).toHaveBeenCalledWith('token-a1', true);
        expect(fake.calls).toEqual([]);
        expect(reportLogs()).toEqual([]);
      });

      // The query is looked at only once the caller is known to be an admin
      it.each(ROUTES)('answers the %s route 401 for a broken query without a token', async (_, path) => {
        const response = await request(`/api${path.split('?')[0]}?year=1999&month=13&delimiter=%3B`, { uid: null });

        expect(response.status).toBe(401);
        expect((await json(response)).error.code).toBe('unauthenticated');
        expect(fake.calls).toEqual([]);
      });
    });

    describe('callers that are not admins', () => {
      // Validation runs after the admin check: a pilot learns nothing about
      // the query, and nothing but the admin entry is read
      it.each(ROUTES)('refuses a pilot the %s route before looking at a broken query', async (_, path) => {
        const response = await request(`/api${path.split('?')[0]}?year=1999&month=13&delimiter=%3B`, { uid: 'p1' });

        expect(response.status).toBe(403);
        expect(await json(response)).toEqual(ADMIN_REQUIRED);
        expect(paths(fake.calls)).toEqual(['/admins/p1']);
        expect(reportLogs()).toEqual([]);
      });

      it.each(ROUTES_ON_BOTH_PATHS)('refuses a pilot the %s route %s and reads only the admin entry',
        async (_, path) => {
          const response = await request(path, { uid: 'p1' });

          expect(response.status).toBe(403);
          expect(await json(response)).toEqual(ADMIN_REQUIRED);
          expect(paths(fake.calls)).toEqual(['/admins/p1']);
          expect(reportLogs()).toEqual([]);
          expect(allLogs()).not.toContain('pilot@example.com');
        });

      it.each(ROUTES.flatMap(([report, path]) => [
        ['guest', report, `/api${path}`],
        ['kiosk', report, `/api${path}`],
      ]))('refuses the %s session the %s report even with an admin entry', async (uid, report, path) => {
        const response = await request(path, { uid });

        expect(response.status).toBe(403);
        expect(await json(response)).toEqual(ADMIN_REQUIRED);
        expect(paths(fake.calls)).toEqual([`/admins/${uid}`]);
        expect(reportLogs()).toEqual([
          ['Report data refused', { requestId: response.headers.get('x-request-id'), uid, report, reason: 'admin-required' }],
        ]);
      });

      it.each(ROUTES)('refuses a login with read access the %s report', async (_, path) => {
        const response = await request(`/api${path}`, { uid: 'r1' });

        expect(response.status).toBe(403);
        expect(await json(response)).toEqual(ADMIN_REQUIRED);
        expect(paths(fake.calls)).toEqual(['/admins/r1']);
        expect(allLogs()).not.toContain('reader@example.com');
      });
    });

    describe('the query', () => {
      it.each([
        ['without a year', `${AIRSTAT_PATH}?month=3`, [{ field: 'year', reason: 'required' }]],
        ['with a year outside the engine', `${AIRSTAT_PATH}?year=1999&month=3`, [{ field: 'year', reason: 'not-allowed' }]],
        ['with a repeated year', `${AIRSTAT_PATH}?year=2026&year=2027&month=3`,
          [{ field: 'year', reason: 'invalid-format' }]],
        ['with month 13', `${AIRSTAT_PATH}?year=2026&month=13`, [{ field: 'month', reason: 'invalid-format' }]],
        ['with internal=yes', `${AIRSTAT_PATH}?${MONTH_QUERY}&internal=yes`, [{ field: 'internal', reason: 'not-allowed' }]],
        ['with the delimiter as a character', `${AIRSTAT_PATH}?${MONTH_QUERY}&delimiter=%3B`,
          [{ field: 'delimiter', reason: 'not-allowed' }]],
        ['with delimiter=tab', `${AIRSTAT_PATH}?${MONTH_QUERY}&delimiter=tab`,
          [{ field: 'delimiter', reason: 'not-allowed' }]],
        ['with a repeated delimiter', `${AIRSTAT_PATH}?${MONTH_QUERY}&delimiter=comma&delimiter=comma`,
          [{ field: 'delimiter', reason: 'not-allowed' }]],
        ['with an unknown key', `${AIRSTAT_PATH}?${MONTH_QUERY}&sep=semicolon`,
          [{ field: 'sep', reason: 'unknown-field' }]],
        ['of the landings with a delimiter', `${LANDINGS_PATH}?${MONTH_QUERY}&delimiter=comma`,
          [{ field: 'delimiter', reason: 'unknown-field' }]],
        ['of the invoices with a delimiter', `${INVOICES_PATH}?${MONTH_QUERY}&delimiter=semicolon`,
          [{ field: 'delimiter', reason: 'unknown-field' }]],
        ['of the landings with internal', `${LANDINGS_PATH}?${MONTH_QUERY}&internal=true`,
          [{ field: 'internal', reason: 'unknown-field' }]],
        ['of the invoices with internal', `${INVOICES_PATH}?${MONTH_QUERY}&internal=false`,
          [{ field: 'internal', reason: 'unknown-field' }]],
        ['of the landings without a month', `${LANDINGS_PATH}?year=2026`, [{ field: 'month', reason: 'required' }]],
        ['of the invoices with year 2100', `${INVOICES_PATH}?year=2100&month=3`,
          [{ field: 'year', reason: 'not-allowed' }]],
      ])('answers a query %s with 400, after the admin check and before any movement read',
        async (_, path, validationErrors) => {
          const response = await request(`/api${path}`);

          expect(response.status).toBe(400);
          expect(await json(response)).toEqual(invalidQuery(...validationErrors));
          expect(paths(fake.calls)).toEqual(['/admins/a1']);
          expect(reportLogs()).toEqual([]);
        });
    });

    describe('the airstat CSV', () => {
      it('reads the admin entry, then the month and the reference data of the engine', async () => {
        const response = await request(`/api${AIRSTAT_PATH}?${MONTH_QUERY}`);

        expect(response.status).toBe(200);
        expect(fake.calls).toEqual([
          { path: '/admins/a1' },
          { path: '/departures', orderByChild: 'dateTime', startAt: RANGE.startAt, endAt: RANGE.endAt },
          { path: '/arrivals', orderByChild: 'dateTime', startAt: RANGE.startAt, endAt: RANGE.endAt },
          ...REFERENCE_READS,
        ]);
        expect(RANGE).toEqual({ startAt: '2026-02-28T23:00:00.000Z', endAt: '2026-03-31T21:59:59.999Z' });
      });

      it.each([
        ['without parameters', `${MONTH_QUERY}`],
        ['with internal=false', `${MONTH_QUERY}&internal=false`],
        ['with delimiter=comma', `${MONTH_QUERY}&delimiter=comma`],
        ['with both', `${MONTH_QUERY}&internal=false&delimiter=comma`],
        ['with a two-digit month', 'year=2026&month=03'],
      ])('answers the CSV of the month without the internal columns %s', async (_, query) => {
        const response = await request(`/api${AIRSTAT_PATH}?${query}`);

        const csv = await csvOf(response, 'ARP_LSZE_032026.csv');
        expect(withoutCreationTime(csv)).toBe(AIRSTAT_CSV);
        expect(withoutCreationTime(csv))
          .toBe(await engineCsv(AIRSTAT_STORE, MEMBERS_CONFIG, { year: 2026, month: 3, delimiter: ',' }));
      });

      it('answers the same on the path without /api', async () => {
        const response = await request(`${AIRSTAT_PATH}?${MONTH_QUERY}&internal=false`);

        expect(withoutCreationTime(await csvOf(response, 'ARP_LSZE_032026.csv'))).toBe(AIRSTAT_CSV);
      });

      it('answers the CSV with the semicolon', async () => {
        const response = await request(`/api${AIRSTAT_PATH}?${MONTH_QUERY}&delimiter=semicolon`);

        const csv = await csvOf(response, 'ARP_LSZE_032026.csv');
        expect(withoutCreationTime(csv, ';')).toBe(AIRSTAT_CSV.replace(/,/g, ';'));
      });

      it('creates the CSV at the time of the request, in Zurich time', async () => {
        const before = new Date();
        const csv = await csvOf(await request(`/api${AIRSTAT_PATH}?${MONTH_QUERY}`), 'ARP_LSZE_032026.csv');
        const after = new Date();

        const zurichDay = date => date.toLocaleDateString('sv-SE', { timeZone: 'Europe/Zurich' }).replace(/-/g, '');
        const [, firstRow] = csv.split('\n');
        expect([zurichDay(before), zurichDay(after)]).toContain(firstRow.split(',')[13]);
      });

      it('adds the internal columns and the member number where the project manages members', async () => {
        const response = await request(`/api${AIRSTAT_PATH}?${MONTH_QUERY}&internal=true`);

        const csv = await csvOf(response, 'ARP_LSZE_032026_internal.csv');
        const lines = withoutCreationTime(csv).split('\n');
        expect(lines[0]).toBe(INTERNAL_HEADER);
        expect(lines[1]).toBe('LSZE,D,HBKOF,42,1,LSZH,1,20260301,0000,30,A,N,LSZE,<creation>,<creation>,'
          + 'IRST,4711,Muster,max@example.com,750,1,,,Tankstopp,0,0,0,,');
        expect(withoutCreationTime(csv)).toBe(await engineCsv(AIRSTAT_STORE, MEMBERS_CONFIG,
          { year: 2026, month: 3, internal: true, delimiter: ',' }));
      });

      it('adds no member number where the project does not manage members', async () => {
        const response = await request(`/api${AIRSTAT_PATH}?${MONTH_QUERY}&internal=true`, { server: plainServer });

        const csv = await csvOf(response, 'ARP_LSZE_032026_internal.csv');
        expect(csv.split('\n')[0]).toBe(INTERNAL_HEADER.replace(',MEMBERNR', ''));
        expect(csv).not.toContain('4711');
        expect(withoutCreationTime(csv)).toBe(await engineCsv(AIRSTAT_STORE, PLAIN_CONFIG,
          { year: 2026, month: 3, internal: true, delimiter: ',' }));
      });

      it('never answers personal data without the internal columns', async () => {
        const csv = await csvOf(await request(`/api${AIRSTAT_PATH}?${MONTH_QUERY}`), 'ARP_LSZE_032026.csv');

        ['Muster', 'max@example.com', 'Beispiel', 'erika@example.com', 'Max', 'Erika', '+41 79', '4711', '815',
          'Tankstopp', 'Zwei Landungen', 'MG Ragaz', 'invoice'].forEach(value => expect(csv).not.toContain(value));
      });

      it('never answers the movements of the months around it', async () => {
        const csv = await csvOf(await request(`/api${AIRSTAT_PATH}?${MONTH_QUERY}&internal=true`),
          'ARP_LSZE_032026_internal.csv');

        ['HBPRV', 'HBNXT', 'Vormonat', 'Folgemonat'].forEach(value => expect(csv).not.toContain(value));
      });

      it('answers the header alone for a month without movements', async () => {
        const response = await request(`/api${AIRSTAT_PATH}?year=2025&month=7&internal=true`);

        const csv = await csvOf(response, 'ARP_LSZE_072025_internal.csv');
        expect(csv).toBe(`${INTERNAL_HEADER}\n`);
      });

      it('logs the request and the row count once, never a row', async () => {
        const response = await request(`/api${AIRSTAT_PATH}?${MONTH_QUERY}&internal=true&delimiter=semicolon`);
        const csv = await csvOf(response, 'ARP_LSZE_032026_internal.csv');

        expect(reportLogs()).toEqual([
          ['Report data served', {
            requestId: response.headers.get('x-request-id'),
            uid: 'a1',
            report: 'airstat',
            year: 2026,
            month: 3,
            internal: true,
            rowCount: 3,
          }],
        ]);
        expect(logger.warn).not.toHaveBeenCalled();
        expect(logger.error).not.toHaveBeenCalled();
        ['Muster', 'max@example.com', 'Beispiel', 'erika@example.com', 'HBKOF', 'Tankstopp', 'Zwei Landungen',
          'MG Ragaz', '-NdFirst', '-NaLast', 'IRST', '4711', 'ARP;TYPMO', csv.split('\n')[1]]
          .forEach(value => expect(allLogs()).not.toContain(value));
      });

      describe('movements the CSV cannot render', () => {
        beforeEach(() => {
          fake = createFakeRtdb(INVALID_STORE);
        });

        it.each([
          ['without the internal columns', `/api${AIRSTAT_PATH}?${MONTH_QUERY}`],
          ['with the internal columns', `/api${AIRSTAT_PATH}?${MONTH_QUERY}&internal=true&delimiter=semicolon`],
          ['on the path without /api', `${AIRSTAT_PATH}?${MONTH_QUERY}`],
        ])('answers 422 with the movements to correct, %s', async (_, path) => {
          const response = await request(path);

          expect(response.status).toBe(422);
          expect(response.headers.get('content-disposition')).toBeNull();
          expect(await json(response)).toEqual(INVALID_MOVEMENTS);
        });

        it('answers no stored key and no personal data of these movements', async () => {
          const response = await request(`/api${AIRSTAT_PATH}?${MONTH_QUERY}&internal=true`);
          const text = JSON.stringify(await json(response));

          ['-NdBad', '-NaOdd', 'Fehler', 'fehler@example.com', 'Seltsam', 'seltsam@example.com', 'HBBAD', 'HBODD']
            .forEach(value => expect(text).not.toContain(value));
        });

        it('logs no row and no personal data, and serves nothing', async () => {
          const response = await request(`/api${AIRSTAT_PATH}?${MONTH_QUERY}&internal=true`);
          expect(response.status).toBe(422);

          expect(reportLogs().filter(([message]) => message === 'Report data served')).toEqual([]);
          expect(allLogs()).toContain(response.headers.get('x-request-id'));
          ['Fehler', 'fehler@example.com', 'Seltsam', 'seltsam@example.com', 'HBBAD', 'HBODD']
            .forEach(value => expect(allLogs()).not.toContain(value));
        });
      });

      it('answers 500 on a project without the aerodrome the CSV needs, reading nothing but the admin entry',
        async () => {
          const app = express();
          registerReportDataRoutes(app, { memberManagement: true }, deps());
          const server = await listen(app);
          try {
            const response = await request(`/api${AIRSTAT_PATH}?${MONTH_QUERY}`, { server });

            expect(response.status).toBe(500);
            expect(await json(response)).toEqual(INTERNAL_ERROR);
            expect(paths(fake.calls)).toEqual(['/admins/a1']);
            expect(reportLogs().filter(([message]) => message === 'Report data served')).toEqual([]);
          } finally {
            await server.close();
          }
        });
    });

    describe('the arrivals of the landings and the invoices', () => {
      beforeEach(() => {
        fake = createFakeRtdb(ARRIVALS_STORE);
      });

      it.each([
        ['landings', LANDINGS_PATH],
        ['invoices', INVOICES_PATH],
      ])('reads the admin entry and the arrivals of the Zurich month for the %s', async (_, path) => {
        const response = await request(`/api${path}?${MONTH_QUERY}`);

        expect(response.status).toBe(200);
        expect(fake.calls).toEqual([
          { path: '/admins/a1' },
          { path: '/arrivals', orderByChild: 'dateTime', startAt: RANGE.startAt, endAt: RANGE.endAt },
        ]);
      });

      it('answers registration, MTOW and landings of every arrival with a registration', async () => {
        const response = await request(`/api${LANDINGS_PATH}?${MONTH_QUERY}`);

        expect(response.status).toBe(200);
        expect(await json(response)).toEqual(LANDINGS_ANSWER);
      });

      it('answers the paid arrivals the invoices print, with their printed fields only', async () => {
        const response = await request(`/api${INVOICES_PATH}?${MONTH_QUERY}`);

        expect(response.status).toBe(200);
        expect(await json(response)).toEqual(INVOICES_ANSWER);
      });

      it('never answers the personal data of arrivals the invoices do not print', async () => {
        const text = JSON.stringify(await json(await request(`/api${INVOICES_PATH}?${MONTH_QUERY}`)));

        [4, 5, 6, 7, 8, 9, 10, 11, 0, 14].forEach(n => {
          expect(text).not.toContain(`Last${n}"`);
          expect(text).not.toContain(`pilot${n}@example.com`);
        });
        ['Stray AG', '+41 79', 'Bemerkung', 'cs_2', 'pi_6', 'completed', 'pending', 'uid1'].forEach(value =>
          expect(text).not.toContain(value));
      });

      it.each([
        ['landings', LANDINGS_PATH, LANDINGS_ANSWER.arrivals.length],
        ['invoices', INVOICES_PATH, INVOICES_ANSWER.arrivals.length],
      ])('logs the count of the %s once, never a row', async (report, path, count) => {
        const response = await request(`/api${path}?${MONTH_QUERY}`);
        expect(response.status).toBe(200);

        expect(reportLogs()).toEqual([
          ['Report data served', {
            requestId: response.headers.get('x-request-id'),
            uid: 'a1',
            report,
            year: 2026,
            month: 3,
            arrivals: count,
          }],
        ]);
        ['Last1', 'pilot1@example.com', 'HBKOF', 'MG Ragaz', '-Na01', 'Bemerkung'].forEach(value =>
          expect(allLogs()).not.toContain(value));
      });

      it('compresses a large answer for a caller that accepts gzip', async () => {
        const response = await request(`/api${INVOICES_PATH}?${MONTH_QUERY}`, {
          headers: { 'Accept-Encoding': 'gzip' },
        });

        expect(response.status).toBe(200);
        expect(response.headers.get('content-encoding')).toBe('gzip');
        expect(response.headers.get('vary')).toMatch(/Accept-Encoding/);
        expect(await json(response)).toEqual(INVOICES_ANSWER);
      });
    });

    describe('failures', () => {
      // The admin lookup works, the movement query fails
      const failingMovementsDb = message => {
        const working = createFakeRtdb(AIRSTAT_STORE);
        return {
          calls: working.calls,
          ref: path => {
            if (path.startsWith('/admins/')) {
              return working.ref(path);
            }
            throw new Error(message);
          },
        };
      };

      it.each(ROUTES)('answers 500 without the error when the %s query fails', async (_, path) => {
        fake = failingMovementsDb('database down for Max Muster');

        const response = await request(`/api${path}`);

        expect(response.status).toBe(500);
        const text = JSON.stringify(await json(response));
        expect(JSON.parse(text)).toEqual(INTERNAL_ERROR);
        expect(text).not.toContain('database down');
        expect(reportLogs()).toEqual([]);
      });

      // As the Admin SDK reports a failed query: a rejected promise
      it.each(ROUTES)('answers 500 without the error when the database rejects the %s query', async (_, path) => {
        const working = createFakeRtdb(AIRSTAT_STORE);
        fake = {
          calls: working.calls,
          ref: refPath => (refPath.startsWith('/admins/')
            ? working.ref(refPath)
            : {
              orderByChild: () => ({
                startAt: () => ({
                  endAt: () => ({ once: () => Promise.reject(new Error('permission denied for Max Muster')) }),
                }),
              }),
            }),
        };

        const response = await request(`/api${path}`);

        expect(response.status).toBe(500);
        const text = JSON.stringify(await json(response));
        expect(JSON.parse(text)).toEqual(INTERNAL_ERROR);
        expect(text).not.toContain('permission denied');
        expect(reportLogs()).toEqual([]);
      });

      it('answers 500 without caching when the admin lookup fails', async () => {
        fake = { calls: [], ref: () => { throw new Error('admins unavailable'); } };

        const response = await request(`/api${AIRSTAT_PATH}?${MONTH_QUERY}`);

        expect(response.status).toBe(500);
        expect(await json(response)).toEqual(INTERNAL_ERROR);
      });

      // An outage of the token check is our problem, not a sign-out of the
      // caller: 500, not 401, and nothing read
      it('answers 500 without caching when the token check fails', async () => {
        authClient.verifyIdToken.mockRejectedValueOnce(
          Object.assign(new Error('Error fetching public keys for Google certs'), { code: 'auth/argument-error' }));

        const response = await request(`/api${AIRSTAT_PATH}?${MONTH_QUERY}&internal=true`);

        expect(response.status).toBe(500);
        expect(response.headers.get('www-authenticate')).toBeNull();
        expect(await json(response)).toEqual(INTERNAL_ERROR);
        expect(fake.calls).toEqual([]);
        expect(reportLogs()).toEqual([]);
      });
    });

    it('reads the movements only after the admin check', async () => {
      await request(`/api${AIRSTAT_PATH}?${MONTH_QUERY}`, { uid: 'p1' });
      await request(`/api${AIRSTAT_PATH}?${MONTH_QUERY}`, { uid: 'guest' });
      await request(`/api${AIRSTAT_PATH}?${MONTH_QUERY}`, { uid: null });

      expect(moveReads(fake.calls)).toEqual([]);
    });
  });
});
