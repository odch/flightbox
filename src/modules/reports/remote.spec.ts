import {appApiRequest, AppApiError} from '../../util/appApi';
import {loadAirstatCsv, loadInvoiceArrivals, loadLandingArrivals} from './remote';

jest.mock('../../util/appApi', () => ({
  ...jest.requireActual('../../util/appApi'),
  appApiRequest: jest.fn(),
}));

const request = appApiRequest as jest.Mock;

const ARRIVAL = {
  key: '-Na1',
  dateTime: '2026-09-10T08:00:00.000Z',
  immatriculation: 'HBKOF',
  lastname: 'Muster',
  paymentMethod: {method: 'invoice', invoiceRecipientName: 'MG Ragaz'},
};
const SECOND_ARRIVAL = {key: '-Na2', dateTime: '2026-09-11T08:00:00.000Z', immatriculation: 'HBXAB'};

const API = 'https://europe-west1-test-project.cloudfunctions.net/api';
const AIRSTAT_CSV = 'ARP,TYPMO,ACREG,TYPTR,NUMMO,ORIDE,PAX,DATMO,TIMMO,PIMO,TYPPI,DIRDE,CID,CDT,CDM\n'
  + 'LSZT,D,HBKOF,42,1,LSZH,0,20260902,0830,10,A,N,LSZT,20261003,1012\n';

// An answer of the API as fetch hands it over: the CSV as text, a refusal
// as the JSON error envelope
function answer(status: number, body: string, contentType: string) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {get: (name: string) => (name.toLowerCase() === 'content-type' ? contentType : null)},
    text: () => Promise.resolve(body),
    json: () => Promise.resolve().then(() => JSON.parse(body)),
  };
}
const csvAnswer = (csv: string) => answer(200, csv, 'text/csv; charset=utf-8');
const errorAnswer = (status: number, error: unknown) =>
  answer(status, JSON.stringify({error}), 'application/json; charset=utf-8');

describe('modules', () => {
  describe('reports', () => {
    describe('remote', () => {
      beforeEach(() => {
        request.mockReset();
      });

      // The airstat CSV of the server's engine: the text of the answer, with
      // the request and the error mapping of the other report requests
      describe('loadAirstatCsv', () => {
        const fetchMock = () => (global as any).fetch as jest.Mock;

        // Checked at the network: the request helper of the app API runs as
        // it is, whichever function of it the CSV takes
        beforeEach(() => {
          (global as any).__FIREBASE_PROJECT_ID__ = 'test-project';
          (global as any).fetch = jest.fn().mockResolvedValue(csvAnswer(AIRSTAT_CSV));
          request.mockImplementation(jest.requireActual('../../util/appApi').appApiRequest);
        });

        it('asks for the month without the internal columns, with the comma and the ID token', async () => {
          await loadAirstatCsv(2026, 9, {internal: false, delimiter: ','}, 'id-token');

          expect(fetchMock()).toHaveBeenCalledTimes(1);
          const [url, init] = fetchMock().mock.calls[0];
          expect(url).toBe(`${API}/reports/airstat?year=2026&month=9&internal=false&delimiter=comma`);
          expect(init.headers).toEqual(expect.objectContaining({Authorization: 'Bearer id-token'}));
          expect([undefined, 'GET']).toContain(init.method);
          expect(init.body).toBeUndefined();
        });

        it('asks for the internal columns only for true', async () => {
          await loadAirstatCsv(2026, 12, {internal: true, delimiter: ','}, 'id-token');
          await loadAirstatCsv(2026, 12, {internal: 'true' as any, delimiter: ','}, 'id-token');
          await loadAirstatCsv(2026, 12, {internal: 1 as any, delimiter: ','}, 'id-token');

          expect(fetchMock().mock.calls.map(call => call[0])).toEqual([
            `${API}/reports/airstat?year=2026&month=12&internal=true&delimiter=comma`,
            `${API}/reports/airstat?year=2026&month=12&internal=false&delimiter=comma`,
            `${API}/reports/airstat?year=2026&month=12&internal=false&delimiter=comma`,
          ]);
        });

        it('asks for the delimiter of the form by its name', async () => {
          await loadAirstatCsv(2026, 9, {internal: true, delimiter: ';'}, 'id-token');
          await loadAirstatCsv(2026, 9, {internal: false} as any, 'id-token');

          expect(fetchMock().mock.calls.map(call => call[0])).toEqual([
            `${API}/reports/airstat?year=2026&month=9&internal=true&delimiter=semicolon`,
            `${API}/reports/airstat?year=2026&month=9&internal=false&delimiter=comma`,
          ]);
        });

        it.each([
          ['a tab', '\t'],
          ['the name of the delimiter', 'semicolon'],
          ['a pipe', '|'],
          ['an empty text', ''],
        ])('rejects %s as delimiter without a request', async (_, delimiter) => {
          await expect(loadAirstatCsv(2026, 9, {internal: false, delimiter}, 'id-token'))
            .rejects.toBeInstanceOf(TypeError);
          expect(fetchMock()).not.toHaveBeenCalled();
        });

        it('answers the CSV of the server as it is', async () => {
          const csv = `${AIRSTAT_CSV}LSZT,A,HBKOF,42,1,LSZZ,0,20260902,0915,10,A,"a,b",LSZT,20261003,1012\n#tag\n`;
          fetchMock().mockResolvedValue(csvAnswer(csv));

          await expect(loadAirstatCsv(2026, 9, {internal: false, delimiter: ','}, 'id-token')).resolves.toBe(csv);
        });

        it('answers the header alone of a month without movements', async () => {
          fetchMock().mockResolvedValue(csvAnswer('ARP,TYPMO\n'));

          await expect(loadAirstatCsv(2026, 9, {internal: false, delimiter: ','}, 'id-token'))
            .resolves.toBe('ARP,TYPMO\n');
        });

        it.each([
          [403, {code: 'permission-denied', message: 'Admins only', details: {reason: 'admin-required'}},
            'admin-required'],
          [400, {code: 'invalid-argument', message: 'Invalid query', details: {reason: 'validation-failed',
            validationErrors: [{field: 'year', reason: 'not-allowed'}]}}, 'validation-failed'],
          [401, {code: 'unauthenticated', message: 'Unauthenticated'}, null],
          [500, {code: 'internal', message: 'Internal error'}, null],
          [422, {code: 'unprocessable-entity', message: 'Some movements of this month cannot be reported.',
            details: {reason: 'invalid-movement-data', problems: [
              {code: 'unknown_flight_type', list: 'arrivals', reference: 'NA1', value: 'bogus'},
            ]}}, 'invalid-movement-data'],
        ] as const)('rejects an answer %s with its status and reason', async (status, error, reason) => {
          fetchMock().mockResolvedValue(errorAnswer(status, error));

          const failure = await loadAirstatCsv(2026, 9, {internal: false, delimiter: ','}, 'id-token')
            .catch(e => e);

          expect(failure).toBeInstanceOf(AppApiError);
          expect(failure.message)
            .toBe(`Failed to GET reports/airstat?year=2026&month=9&internal=false&delimiter=comma: ${status}`);
          expect(failure.status).toBe(status);
          expect(failure.reason).toBe(reason);
        });

        it('rejects an error answer that is no JSON with its status', async () => {
          fetchMock().mockResolvedValue(answer(502, '<html>Bad Gateway</html>', 'text/html'));

          const failure = await loadAirstatCsv(2026, 9, {internal: false, delimiter: ','}, 'id-token')
            .catch(e => e);

          expect(failure).toBeInstanceOf(AppApiError);
          expect(failure.status).toBe(502);
          expect(failure.reason).toBeNull();
        });

        it('rejects with the error of the network', async () => {
          const offline = new TypeError('Failed to fetch');
          fetchMock().mockRejectedValue(offline);

          await expect(loadAirstatCsv(2026, 9, {internal: false, delimiter: ','}, 'id-token')).rejects.toBe(offline);
        });

        it.each([
          ['year null', null, 9],
          ['year as a string', '2026', 9],
          ['a fractional year', 2026.5, 9],
          ['month null', 2026, null],
          ['month as a string', 2026, '9'],
          ['month NaN', 2026, NaN],
        ])('rejects %s without a request', async (__, year, month) => {
          await expect(loadAirstatCsv(year as any, month as any, {internal: false, delimiter: ','}, 'id-token'))
            .rejects.toThrow(new TypeError('The report needs a year and a month'));
          expect(fetchMock()).not.toHaveBeenCalled();
        });
      });

      describe.each([
        ['loadLandingArrivals', loadLandingArrivals, 'reports/landings/arrivals'],
        ['loadInvoiceArrivals', loadInvoiceArrivals, 'reports/invoices/arrivals'],
      ])('%s', (_, load, path) => {
        it('asks for the month, without the internal flag', async () => {
          request.mockResolvedValue({arrivals: []});

          await load(2026, 9, 'id-token');

          expect(request.mock.calls).toEqual([['GET', `${path}?year=2026&month=9`, 'id-token']]);
        });

        it('answers the arrivals as records in their order', async () => {
          request.mockResolvedValue({arrivals: [ARRIVAL, SECOND_ARRIVAL]});

          const records = await load(2026, 9, 'id-token');

          expect(records.map(record => record.key)).toEqual(['-Na1', '-Na2']);
          expect(records[0].val()).toEqual({
            dateTime: '2026-09-10T08:00:00.000Z',
            immatriculation: 'HBKOF',
            lastname: 'Muster',
            paymentMethod: {method: 'invoice', invoiceRecipientName: 'MG Ragaz'},
          });
          expect(records[1].val()).toEqual({dateTime: '2026-09-11T08:00:00.000Z', immatriculation: 'HBXAB'});
        });

        it('answers an empty list for a month without arrivals', async () => {
          request.mockResolvedValue({arrivals: []});

          await expect(load(2026, 9, 'id-token')).resolves.toEqual([]);
        });

        // As the database snapshots did: a builder that changes what it read
        // must not change what the next one reads
        it('hands out a fresh deep copy on every val()', async () => {
          request.mockResolvedValue({arrivals: [ARRIVAL]});
          const [record] = await load(2026, 9, 'id-token');

          const first = record.val();
          first.lastname = 'x';
          first.paymentMethod.method = 'card';
          const second = record.val();

          expect(second.lastname).toBe('Muster');
          expect(second.paymentMethod).toEqual({method: 'invoice', invoiceRecipientName: 'MG Ragaz'});
          expect(second).not.toBe(first);
          expect(second.paymentMethod).not.toBe(first.paymentMethod);
          expect(record.val()).not.toBe(record.val());
          expect(record.val().paymentMethod).not.toBe(record.val().paymentMethod);
        });

        it('does not hand out the key as a field', async () => {
          request.mockResolvedValue({arrivals: [SECOND_ARRIVAL]});
          const [record] = await load(2026, 9, 'id-token');

          expect(Object.keys(record.val())).toEqual(['dateTime', 'immatriculation']);
        });

        it.each([
          ['year null', null, 9],
          ['year as a string', '2026', 9],
          ['a fractional year', 2026.5, 9],
          ['month null', 2026, null],
          ['month as a string', 2026, '9'],
          ['a fractional month', 2026, 9.5],
          ['month NaN', 2026, NaN],
        ])('rejects %s without a request', async (__, year, month) => {
          await expect(load(year as any, month as any, 'id-token'))
            .rejects.toThrow(new TypeError('The report needs a year and a month'));
          await expect(load(year as any, month as any, 'id-token')).rejects.toBeInstanceOf(TypeError);
          expect(request).not.toHaveBeenCalled();
        });

        it.each([
          ['without the list', {}],
          ['with the list null', {arrivals: null}],
          ['with the list as an object', {arrivals: {'-Na1': ARRIVAL}}],
          ['with the list as a string', {arrivals: '[]'}],
          ['with an entry null', {arrivals: [ARRIVAL, null]}],
          ['with an entry as a string', {arrivals: ['-Na1']}],
          ['with an entry as an array', {arrivals: [['-Na1']]}],
          ['with an entry without a key', {arrivals: [{immatriculation: 'HBKOF'}]}],
          ['with an empty key', {arrivals: [{key: '', immatriculation: 'HBKOF'}]}],
          ['with a numeric key', {arrivals: [{key: 1, immatriculation: 'HBKOF'}]}],
          ['with a key null', {arrivals: [{key: null, immatriculation: 'HBKOF'}]}],
        ])('rejects an answer %s, never as an empty report', async (__, answer) => {
          request.mockResolvedValue(answer);

          await expect(load(2026, 9, 'id-token'))
            .rejects.toThrow(new Error('Unexpected answer for the report: arrivals'));
        });

        it('rejects with the error of the request', async () => {
          const refusal = new AppApiError(`Failed to GET ${path}?year=2026&month=9: 403`, 403, 'admin-required');
          request.mockRejectedValue(refusal);

          await expect(load(2026, 9, 'id-token')).rejects.toBe(refusal);
        });
      });
    });
  });
});
