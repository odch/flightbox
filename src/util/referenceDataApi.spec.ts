import {
  findAerodrome,
  loadAerodromes,
  loadAircraftRegister,
  ReferenceDataApiError,
} from './referenceDataApi';

const BASE = 'https://europe-west1-test-project.cloudfunctions.net/api';

// The parts of a fetch Response the client reads (jsdom has no Response)
const response = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: () => Promise.resolve(body),
});

describe('util', () => {
  describe('referenceDataApi', () => {
    let fetchMock: jest.Mock;

    beforeEach(() => {
      (global as any).__FIREBASE_PROJECT_ID__ = 'test-project';
      fetchMock = jest.fn();
      (global as any).fetch = fetchMock;
    });

    describe('loadAircraftRegister', () => {
      it('loads the register with the ID token of the session', async () => {
        const aircraft = [{registration: 'HBKOF', type: 'DR40', category: 'Flugzeug', mtow: 1000}];
        fetchMock.mockResolvedValue(response(200, {aircraft}));

        await expect(loadAircraftRegister('id-token')).resolves.toEqual(aircraft);
        expect(fetchMock).toHaveBeenCalledWith(`${BASE}/aircraft-register`, {
          headers: {Authorization: 'Bearer id-token'},
        });
      });

      it('leaves out entries without a registration and reads anything else as none', async () => {
        fetchMock.mockResolvedValue(response(200, {aircraft: [{registration: 'HBKOF'}, {type: 'DR40'}, null, 'HBABC']}));
        await expect(loadAircraftRegister('id-token')).resolves.toEqual([{registration: 'HBKOF'}]);

        for (const body of [{}, {aircraft: 'HBKOF'}, null]) {
          fetchMock.mockResolvedValue(response(200, body));
          await expect(loadAircraftRegister('id-token')).resolves.toEqual([]);
        }
      });

      it('fails with the status of a refusal', async () => {
        fetchMock.mockResolvedValue(response(401, {error: {code: 'unauthenticated'}}));

        const failure: any = await loadAircraftRegister('id-token').catch(e => e);
        expect(failure).toBeInstanceOf(ReferenceDataApiError);
        expect(failure.status).toBe(401);
      });
    });

    describe('loadAerodromes', () => {
      it('loads the aerodromes', async () => {
        const aerodromes = [{icao: 'LSZT', name: 'LOMMIS', country: 'CH', timezone: 'Europe/Zurich'}];
        fetchMock.mockResolvedValue(response(200, {aerodromes: [...aerodromes, {name: 'NO CODE'}]}));

        await expect(loadAerodromes('id-token')).resolves.toEqual(aerodromes);
        expect(fetchMock).toHaveBeenCalledWith(`${BASE}/aerodromes`, {headers: {Authorization: 'Bearer id-token'}});
      });

      it('fails with the status of a refusal', async () => {
        fetchMock.mockResolvedValue(response(500, {}));
        await expect(loadAerodromes('id-token')).rejects.toMatchObject({status: 500});
      });
    });

    describe('findAerodrome', () => {
      it('finds an aerodrome by its code', async () => {
        const aerodrome = {icao: 'LSZT', name: 'LOMMIS'};
        fetchMock.mockResolvedValue(response(200, {aerodrome}));

        await expect(findAerodrome('LSZT', 'id-token')).resolves.toEqual(aerodrome);
        expect(fetchMock).toHaveBeenCalledWith(`${BASE}/aerodromes/LSZT`, {headers: {Authorization: 'Bearer id-token'}});
      });

      it('encodes the code in the path', async () => {
        fetchMock.mockResolvedValue(response(400, {}));

        await expect(findAerodrome('a/b?c', 'id-token')).resolves.toBeNull();
        expect(fetchMock.mock.calls[0][0]).toBe(`${BASE}/aerodromes/a%2Fb%3Fc`);
      });

      it('is null for an unknown code or an answer without an aerodrome', async () => {
        for (const [status, body] of [[404, {}], [400, {}], [200, {}], [200, {aerodrome: {name: 'X'}}]] as const) {
          fetchMock.mockResolvedValue(response(status, body));
          await expect(findAerodrome('LSZR', 'id-token')).resolves.toBeNull();
        }
      });

      it('fails on any other refusal', async () => {
        fetchMock.mockResolvedValue(response(503, {}));
        await expect(findAerodrome('LSZT', 'id-token')).rejects.toMatchObject({status: 503});

        fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
        await expect(findAerodrome('LSZT', 'id-token')).rejects.toThrow('Failed to fetch');
      });
    });
  });
});
