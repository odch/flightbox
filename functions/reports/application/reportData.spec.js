'use strict';

const { generateAirstatCsv, loadLandingArrivals, loadInvoiceArrivals } = require('./reportData');
const { monthRange } = require('../airstat/zurichTime');
const { AirstatDataError } = require('../airstat/errors');

const ADMIN = Object.freeze({
  uid: 'a1',
  email: null,
  emailVerified: false,
  isAdmin: true,
  isGuest: false,
  isKiosk: false,
});

const REFUSAL = { ok: false, code: 'permission-denied', reason: 'admin-required' };

const REFUSED_ACTORS = [
  ['a pilot', { ...ADMIN, uid: 'p1', email: 'pilot@example.com', emailVerified: true, isAdmin: false }],
  ['a login with read access', { ...ADMIN, uid: 'r1', email: 'reader@example.com', emailVerified: true,
    isAdmin: false }],
  ['the guest session with an admin entry', { ...ADMIN, uid: 'guest', isGuest: true }],
  ['the kiosk session with an admin entry', { ...ADMIN, uid: 'kiosk', isKiosk: true }],
  ['a caller whose token carries scopes', { ...ADMIN, uid: 'login:acc-1', scopes: ['movements:read'] }],
  ['no actor', undefined],
];

const ARRIVALS = [
  {
    key: '-Na1',
    value: {
      dateTime: '2026-10-01T07:00:00.000Z', immatriculation: 'HBKOF', flightType: 'private',
      aircraftCategory: 'Flugzeug', location: 'LSZH', arrivalRoute: 'N', runway: '30', landingCount: 2,
      goAroundCount: 0, firstname: 'Max', lastname: 'Muster', email: 'max@example.com', phone: '079',
      memberNr: '4711', mtow: 750, remarks: 'Ankunft', landingFeeTotal: 40, goAroundFeeTotal: 0,
      feeTotalNet: 37.14, feeVat: 2.86, feeRoundingDifference: 0, feeTotalGross: 40,
      paymentMethod: { method: 'invoice', invoiceRecipientName: 'MG Ragaz', status: 'completed' },
    },
  },
  {
    key: '-Na2',
    value: {
      dateTime: '2026-10-01T08:00:00.000Z', immatriculation: 'HBXAB', mtow: 980, landingCount: 1,
      firstname: 'Erika', lastname: 'Beispiel', email: 'erika@example.com',
      paymentMethod: { method: 'card', status: 'completed' },
    },
  },
  {
    key: '-Na3',
    value: {
      dateTime: '2026-10-01T09:00:00.000Z', immatriculation: '', mtow: 750, landingCount: 1,
      firstname: 'Ohne', lastname: 'Kennzeichen', email: 'ohne@example.com',
      paymentMethod: { method: 'cash' },
    },
  },
  {
    key: '-Na4',
    value: {
      dateTime: '2026-10-01T10:00:00.000Z', immatriculation: 'HBZCD', mtow: 1000,
      firstname: 'Pia', lastname: 'Pending', email: 'pia@example.com',
      paymentMethod: { method: 'invoice', invoiceRecipientName: 'MG Ragaz', status: 'pending' },
    },
  },
];

const RANGE = monthRange(2026, 10);

const copy = value => JSON.parse(JSON.stringify(value));

function storeOf({ arrivals = ARRIVALS } = {}) {
  const lists = { departures: [], arrivals };
  return {
    loadMovementsOfMonth: jest.fn(async type => copy(lists[type])),
  };
}

describe('functions', () => {
  describe('reports/application/reportData', () => {
    describe('generateAirstatCsv', () => {
      const CSV = 'ARP,TYPMO,ACREG,TYPTR,NUMMO,ORIDE,PAX,DATMO,TIMMO,PIMO,TYPPI,DIRDE,CID,CDT,CDM\n'
        + 'LSZE,D,HBKOF,42,1,LSZH,0,20261001,0800,30,A,N,LSZE,20261103,0912\n';
      const GENERATED = Object.freeze({ csv: CSV, fileName: 'ARP_LSZE_102026.csv', rowCount: 1 });

      // The port: the airstat engine on the Admin SDK database
      // (adapters/engineAirstatReports.js)
      const airstatReportsOf = (generated = GENERATED) => ({ generate: jest.fn(async () => ({ ...generated })) });

      it('generates the CSV of the month the admin asks for', async () => {
        const airstatReports = airstatReportsOf();

        await generateAirstatCsv({
          airstatReports, actor: ADMIN, year: 2026, month: 10, internal: true, delimiter: ';',
        });

        expect(airstatReports.generate.mock.calls).toEqual([
          [{ year: 2026, month: 10, internal: true, delimiter: ';' }],
        ]);
      });

      it('answers the CSV, its file name and its row count', async () => {
        const result = await generateAirstatCsv({
          airstatReports: airstatReportsOf(), actor: ADMIN, year: 2026, month: 10, internal: false, delimiter: ',',
        });

        expect(result).toEqual({ ok: true, csv: CSV, fileName: 'ARP_LSZE_102026.csv', rowCount: 1 });
      });

      it('answers nothing of the generation but the CSV, its file name and its row count', async () => {
        const airstatReports = airstatReportsOf({ ...GENERATED, range: monthRange(2026, 10), rows: [['x']] });

        const result = await generateAirstatCsv({
          airstatReports, actor: ADMIN, year: 2026, month: 10, internal: false, delimiter: ',',
        });

        expect(result).toStrictEqual({ ok: true, csv: CSV, fileName: 'ARP_LSZE_102026.csv', rowCount: 1 });
      });

      it.each([
        ['the text true', 'true'],
        ['the number 1', 1],
        ['no value', undefined],
      ])('asks for the CSV without the internal columns for %s', async (_, internal) => {
        const airstatReports = airstatReportsOf();

        await generateAirstatCsv({ airstatReports, actor: ADMIN, year: 2026, month: 10, internal, delimiter: ',' });

        expect(airstatReports.generate.mock.calls).toEqual([
          [{ year: 2026, month: 10, internal: false, delimiter: ',' }],
        ]);
      });

      it('asks for the comma without a delimiter', async () => {
        const airstatReports = airstatReportsOf();

        await generateAirstatCsv({ airstatReports, actor: ADMIN, year: 2026, month: 10, internal: false });

        expect(airstatReports.generate.mock.calls).toEqual([
          [{ year: 2026, month: 10, internal: false, delimiter: ',' }],
        ]);
      });

      it.each(REFUSED_ACTORS)('refuses %s before generating anything', async (_, actor) => {
        const airstatReports = airstatReportsOf();

        expect(await generateAirstatCsv({
          airstatReports, actor, year: 2026, month: 10, internal: true, delimiter: ',',
        })).toEqual(REFUSAL);
        expect(airstatReports.generate).not.toHaveBeenCalled();
      });

      // The route tells the admin which movements to correct
      it('passes on that movements of the month cannot be reported', async () => {
        const failure = new AirstatDataError([
          { code: 'unknown_flight_type', list: 'arrivals', key: '-Na1', reference: 'NA1', value: 'bogus' },
        ]);
        const airstatReports = { generate: jest.fn().mockRejectedValue(failure) };

        await expect(generateAirstatCsv({
          airstatReports, actor: ADMIN, year: 2026, month: 10, internal: false, delimiter: ',',
        })).rejects.toBe(failure);
      });

      it('passes a failure of the generation on', async () => {
        const failure = new Error('database down');
        const airstatReports = { generate: jest.fn().mockRejectedValue(failure) };

        await expect(generateAirstatCsv({
          airstatReports, actor: ADMIN, year: 2026, month: 10, internal: false, delimiter: ',',
        })).rejects.toBe(failure);
      });
    });

    describe('loadLandingArrivals', () => {
      it('reads only the arrivals of the Zurich month', async () => {
        const store = storeOf();

        await loadLandingArrivals({ store, actor: ADMIN, year: 2026, month: 10 });

        expect(store.loadMovementsOfMonth.mock.calls).toEqual([['arrivals', RANGE]]);
      });

      it('answers registration, MTOW and landings of the arrivals with a registration, in query order', async () => {
        expect(await loadLandingArrivals({ store: storeOf(), actor: ADMIN, year: 2026, month: 10 })).toEqual({
          ok: true,
          arrivals: [
            { key: '-Na1', immatriculation: 'HBKOF', mtow: 750, landingCount: 2 },
            { key: '-Na2', immatriculation: 'HBXAB', mtow: 980, landingCount: 1 },
            { key: '-Na4', immatriculation: 'HBZCD', mtow: 1000 },
          ],
        });
      });

      it.each(REFUSED_ACTORS)('refuses %s before reading anything', async (_, actor) => {
        const store = storeOf();

        expect(await loadLandingArrivals({ store, actor, year: 2026, month: 10 })).toEqual(REFUSAL);
        expect(store.loadMovementsOfMonth).not.toHaveBeenCalled();
      });

      it('passes a failure of the store on', async () => {
        const failure = new Error('database down');
        const store = { loadMovementsOfMonth: jest.fn().mockRejectedValue(failure) };

        await expect(loadLandingArrivals({ store, actor: ADMIN, year: 2026, month: 10 })).rejects.toBe(failure);
      });
    });

    describe('loadInvoiceArrivals', () => {
      it('reads only the arrivals of the Zurich month', async () => {
        const store = storeOf();

        await loadInvoiceArrivals({ store, actor: ADMIN, year: 2026, month: 10 });

        expect(store.loadMovementsOfMonth.mock.calls).toEqual([['arrivals', RANGE]]);
      });

      it('answers only the paid arrivals the invoices print, with their printed fields', async () => {
        expect(await loadInvoiceArrivals({ store: storeOf(), actor: ADMIN, year: 2026, month: 10 })).toEqual({
          ok: true,
          arrivals: [
            {
              key: '-Na1', dateTime: '2026-10-01T07:00:00.000Z', immatriculation: 'HBKOF', mtow: 750,
              firstname: 'Max', lastname: 'Muster', email: 'max@example.com', flightType: 'private',
              feeTotalNet: 37.14, feeVat: 2.86, feeRoundingDifference: 0, feeTotalGross: 40, landingFeeTotal: 40,
              paymentMethod: { method: 'invoice', invoiceRecipientName: 'MG Ragaz' },
            },
            {
              key: '-Na3', dateTime: '2026-10-01T09:00:00.000Z', immatriculation: '', mtow: 750,
              firstname: 'Ohne', lastname: 'Kennzeichen', email: 'ohne@example.com',
              paymentMethod: { method: 'cash' },
            },
          ],
        });
      });

      it('never answers the personal data of card-paid or pending arrivals', async () => {
        const result = await loadInvoiceArrivals({ store: storeOf(), actor: ADMIN, year: 2026, month: 10 });
        const text = JSON.stringify(result);
        ['Erika', 'erika@example.com', 'Pia', 'pia@example.com', '079', '4711'].forEach(value =>
          expect(text).not.toContain(value));
      });

      it.each(REFUSED_ACTORS)('refuses %s before reading anything', async (_, actor) => {
        const store = storeOf();

        expect(await loadInvoiceArrivals({ store, actor, year: 2026, month: 10 })).toEqual(REFUSAL);
        expect(store.loadMovementsOfMonth).not.toHaveBeenCalled();
      });

      it('passes a failure of the store on', async () => {
        const failure = new Error('database down');
        const store = { loadMovementsOfMonth: jest.fn().mockRejectedValue(failure) };

        await expect(loadInvoiceArrivals({ store, actor: ADMIN, year: 2026, month: 10 })).rejects.toBe(failure);
      });
    });
  });
});
