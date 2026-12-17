// Parity: the invoices (PDF and Excel) and the landings report must print
// the same over the API's answer as over the month's arrivals the database
// query returned before, so the server's selection (paid, not pending, the
// payment method, the recipient name) and its field whitelists cannot change
// a printed report. "Before" is the month's /arrivals query on an in-memory
// database, each child as a record with key and val(), as the reports read
// it. "After" is what readArrivals() returns now: the client's request runs
// the API's query parser, use case and database adapter over the same
// database, and the answer goes through JSON as on the wire. The report
// modules are loaded with jest.resetModules() + require() after __CONF__ is
// set.

const {createFakeRtdb} = require('../../functions/reports/airstat/testing/fakeRtdb');
const {mulberry32} = require('../../functions/reports/airstat/testing/mulberry32');
const {monthRange} = require('../../functions/reports/airstat/zurichTime');
const {reportQueryOf} = require('../../functions/reports/domain/reportQuery');
const serverData = require('../../functions/reports/application/reportData');
const {createRtdbReportMovementStore} = require('../../functions/reports/adapters/rtdbReportMovementStore');

const YEAR = 2026;
// The month in which summer time ends, so its bounds differ in their offset
const MONTH = 10;
const SEEDS = Array.from({length: 20}, (_, index) => index + 1);
const ARRIVALS_PER_STORE = 80;

// Every payment variant, each at least once per store
const PAYMENTS = [
  {method: 'cash'},
  {method: 'cash', status: 'completed'},
  {method: 'checkout', status: 'completed', checkoutSessionId: 'cs_test_1'},
  {method: 'invoice', invoiceRecipientName: 'MG Ragaz'},
  {method: 'invoice', invoiceRecipientName: 'Flugschule Ost', status: 'completed'},
  {method: 'invoice', invoiceRecipientName: '__proto__'},
  {method: 'invoice', invoiceRecipientName: 'constructor'},
  {method: 'invoice'},
  {method: 'invoice', invoiceRecipientName: ''},
  {method: 'card', status: 'completed', paymentIntentId: 'pi_test_1'},
  {method: 'card_external'},
  {method: 'twint_external'},
  {method: 'cash', status: 'pending'},
  {method: 'checkout', status: 'pending', checkoutSessionId: 'cs_test_2'},
  {method: 'invoice', invoiceRecipientName: 'MG Ragaz', status: 'pending'},
  {method: 'card', status: 'pending'},
  undefined,
  'cash',
  ['cash'],
  {method: 'cash', invoiceRecipientName: 'Stray AG'},
  {method: 'checkout', invoiceRecipientName: 'Stray AG', status: 'completed'},
];

// Few registrations, so the landings sum entries; the MTOW sometimes differs
// per registration (an InvalidMTOW row)
const REGISTRATIONS = ['HBKOF', 'HBKOF', 'HBXAB', 'HBZCD', 'DEABC', '', undefined];
const MTOW_OF = {HBKOF: 750, HBXAB: 980, HBZCD: 1000, DEABC: 750};
const MTOWS = [750, 980, 1000];
const FLIGHT_TYPES = ['private', 'instruction', 'commercial'];
const FIRSTNAMES = ['Max', 'Erika', 'Hans-Peter', undefined];
const LASTNAMES = ['Muster', 'Beispiel', '=cmd()', 'Müller', undefined];
const EMAILS = ['max@example.com', 'erika@example.com', undefined];
const KEY_CHARS = '-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz';

const AIRCRAFTS = {club: {HBKOF: true, HBZCD: 'yes'}, homeBase: {HBXAB: true, DEABC: 1}};

// The actor of an admin's ID token, as appAuth resolves it
const ADMIN = Object.freeze({
  uid: 'admin-uid', email: null, emailVerified: false, isAdmin: true, isGuest: false, isKiosk: false,
});

const pick = (random, list) => list[Math.floor(random() * list.length)];

// Defined fields only, as the database stores them
const compact = object => JSON.parse(JSON.stringify(object));

function fees(random) {
  // A transition month: only the landing fee total
  if (random() < 0.2) {
    return {landingFeeTotal: pick(random, [20, 25, 40])};
  }
  const gross = pick(random, [20, 25, 40]);
  const net = Math.round(gross / 1.081 * 100) / 100;
  return {
    feeTotalNet: net,
    feeVat: Math.round((gross - net) * 100) / 100,
    feeRoundingDifference: 0,
    feeTotalGross: gross,
    landingFeeTotal: gross,
  };
}

function randomStore(seed) {
  const random = mulberry32(seed);
  const {startAt, endAt} = monthRange(YEAR, MONTH);
  const start = Date.parse(startAt);
  const end = Date.parse(endAt);
  const randomInstant = () => start + Math.floor(random() * (end - start + 1));
  const arrivals = {};

  const add = (instant, paymentMethod) => {
    let key = '-N';
    for (let c = 0; c < 18; c++) {
      key += pick(random, KEY_CHARS);
    }
    const immatriculation = pick(random, REGISTRATIONS);
    arrivals[key] = compact({
      dateTime: new Date(instant).toISOString(),
      negativeTimestamp: -instant,
      immatriculation,
      mtow: random() < 0.85 && MTOW_OF[immatriculation] ? MTOW_OF[immatriculation] : pick(random, MTOWS),
      landingCount: pick(random, [1, 1, 2, 3, undefined]),
      goAroundCount: pick(random, [0, 0, 1, undefined]),
      flightType: pick(random, FLIGHT_TYPES),
      aircraftCategory: 'Flugzeug',
      aircraftType: 'C172',
      arrivalRoute: 'N',
      location: 'LSZH',
      locationName: 'Zürich',
      firstname: pick(random, FIRSTNAMES),
      lastname: pick(random, LASTNAMES),
      email: pick(random, EMAILS),
      phone: '+41 79 123 45 67',
      remarks: pick(random, ['Tankstopp', '', undefined]),
      memberNr: pick(random, ['4711', undefined]),
      createdBy: 'pilot-uid',
      customsFormId: pick(random, ['cf-1', undefined]),
      ...fees(random),
      paymentMethod,
    });
  };

  // At the Zurich bounds of the month, and just outside them
  add(start - 1, pick(random, PAYMENTS));
  add(start, {method: 'cash'});
  add(end, {method: 'invoice', invoiceRecipientName: 'MG Ragaz'});
  add(end + 1, pick(random, PAYMENTS));
  PAYMENTS.forEach(payment => add(randomInstant(), payment));
  for (let i = PAYMENTS.length + 2; i < ARRIVALS_PER_STORE; i++) {
    add(randomInstant(), pick(random, PAYMENTS));
  }
  return {admins: {'admin-uid': true}, departures: {}, arrivals};
}

describe('util', () => {
  describe('invoices and landings report parity with the API', () => {
    let currentDb;
    let InvoicesReport;
    let InvoicesExcelReport;
    let LandingsReport;
    let Workbook;

    // The arrival routes of the API over the current database
    async function appApiRequest(method, path, token) {
      expect(method).toBe('GET');
      expect(token).toBe('id-token');
      const [route, search] = path.split('?');
      const load = {
        'reports/invoices/arrivals': serverData.loadInvoiceArrivals,
        'reports/landings/arrivals': serverData.loadLandingArrivals,
      }[route];
      expect(load).toEqual(expect.any(Function));
      const {query, validationErrors} = reportQueryOf(Object.fromEntries(new URLSearchParams(search)));
      expect(validationErrors).toBeUndefined();
      const result = await load({
        store: createRtdbReportMovementStore({db: () => currentDb}),
        actor: ADMIN,
        ...query,
      });
      expect(result.ok).toBe(true);
      return JSON.parse(JSON.stringify({arrivals: result.arrivals}));
    }

    // What readArrivals() returned before: the month's query, child by child
    async function arrivalsOfMonth() {
      const {startAt, endAt} = monthRange(YEAR, MONTH);
      const snapshot = await currentDb.ref('/arrivals').orderByChild('dateTime').startAt(startAt).endAt(endAt)
        .once('value');
      const records = [];
      snapshot.forEach(child => {
        records.push({key: child.key, val: () => child.val()});
      });
      return records;
    }

    function sheetsOf(report, grouped) {
      const workbook = new Workbook();
      report.addSheets(workbook, grouped.recipientNames, grouped.arrivalRecipients, grouped.customsRecipients);
      return workbook.worksheets.map(sheet => ({name: sheet.name, values: sheet.getSheetValues()}));
    }

    beforeAll(() => {
      global.__CONF__ = {
        aerodrome: {ICAO: 'LSZT', runways: [{name: '06', type: 'A'}, {name: '24', type: 'A'}]},
        enabledFlightTypes: {0: 'private', 1: 'instruction', 2: 'commercial'},
        memberManagement: false,
      };
      jest.resetModules();
      jest.doMock('./firebase', () => ({__esModule: true, getIdToken: async () => 'id-token'}));
      jest.doMock('pdfmake/build/pdfmake', () => ({createPdf: jest.fn()}));
      jest.doMock('pdfmake/build/vfs_fonts', () => ({}));
      jest.doMock('./appApi', () => ({
        ...jest.requireActual('./appApi'),
        appApiRequest,
      }));
      InvoicesReport = require('./InvoicesReport').default;
      InvoicesExcelReport = require('./InvoicesExcelReport').default;
      LandingsReport = require('./LandingsReport').default;
      ({Workbook} = require('exceljs'));
    });

    afterAll(() => {
      delete global.__CONF__;
    });

    describe.each(SEEDS)('seed %i', seed => {
      let before;

      beforeEach(async () => {
        currentDb = createFakeRtdb(randomStore(seed));
        before = await arrivalsOfMonth();
      });

      it('prints the same invoices PDF', async () => {
        const report = new InvoicesReport(YEAR, MONTH, {});
        const after = await report.readArrivals();

        expect(report.buildContent(after, [], [])).toEqual(report.buildContent(before, [], []));
        // The server's selection was applied
        expect(after.length).toBeLessThan(before.length);
      });

      it('prints the same invoices Excel workbook', async () => {
        const report = new InvoicesExcelReport(YEAR, MONTH, {});
        const after = await report.readArrivals();
        const groupedBefore = report.groupAll(before, [], []);
        const groupedAfter = report.groupAll(after, [], []);

        expect(groupedAfter.recipientNames).toEqual(groupedBefore.recipientNames);
        const sheetsBefore = sheetsOf(report, groupedBefore);
        const sheetsAfter = sheetsOf(report, groupedAfter);
        expect(sheetsAfter.map(sheet => sheet.name)).toEqual(sheetsBefore.map(sheet => sheet.name));
        expect(sheetsAfter).toEqual(sheetsBefore);
      });

      it('prints the same landings', async () => {
        const report = new LandingsReport(YEAR, MONTH, {});
        const after = await report.readArrivals();

        expect(report.getAircraftsSummary(after)).toEqual(report.getAircraftsSummary(before));
        expect(report.buildContent(after, AIRCRAFTS)).toBe(report.buildContent(before, AIRCRAFTS));
      });

      it('reads the month the reports read before', async () => {
        await new LandingsReport(YEAR, MONTH, {}).readArrivals();

        const apiQuery = currentDb.calls.filter(call => call.path === '/arrivals').pop();
        expect(apiQuery).toEqual({path: '/arrivals', orderByChild: 'dateTime', ...monthRange(YEAR, MONTH)});
      });
    });

    it('is not vacuous: the stores print every kind of recipient and invalid MTOWs', async () => {
      const printed = {cash: 0, checkout: 0, invoice: 0, invalidMtow: 0, outside: 0};
      for (const seed of SEEDS) {
        currentDb = createFakeRtdb(randomStore(seed));
        const invoices = new InvoicesReport(YEAR, MONTH, {});
        const {arrivalRecipients, recipientNames} = invoices.groupAll(await invoices.readArrivals(), [], []);
        printed.cash += (arrivalRecipients[invoices.cashRecipientName] || []).length;
        printed.checkout += (arrivalRecipients[invoices.checkoutRecipientName] || []).length;
        printed.invoice += recipientNames
          .filter(name => name !== invoices.cashRecipientName && name !== invoices.checkoutRecipientName)
          .filter(name => (arrivalRecipients[name] || []).length > 0).length;

        const landings = new LandingsReport(YEAR, MONTH, {});
        printed.invalidMtow += landings.getAircraftsSummary(await landings.readArrivals())
          .filter(row => row.invalidMtow === true).length;

        const all = Object.keys(randomStore(seed).arrivals).length;
        printed.outside += all - (await arrivalsOfMonth()).length;
      }

      expect(printed.cash).toBeGreaterThan(0);
      expect(printed.checkout).toBeGreaterThan(0);
      expect(printed.invoice).toBeGreaterThan(0);
      expect(printed.invalidMtow).toBeGreaterThan(0);
      // The arrivals just outside the month were stored and left out
      expect(printed.outside).toBe(2 * SEEDS.length);
    });
  });
});
