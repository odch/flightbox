jest.mock('./firebase');
jest.mock('./referenceDataApi', () => ({loadAerodromes: jest.fn(), findAerodrome: jest.fn()}));

import {getIdToken} from './firebase';
import {findAerodrome, loadAerodromes} from './referenceDataApi';
import {fetch, isUnknown} from './aerodromes';

describe('util', () => {
  describe('aerodromes', () => {
    beforeEach(() => {
      jest.clearAllMocks();
      (getIdToken as jest.Mock).mockResolvedValue('id-token');
    });

    describe('fetch', () => {
      it('resolves with the aerodromes by code, through the API', async () => {
        (loadAerodromes as jest.Mock).mockResolvedValue([
          {icao: 'LSZT', name: 'LOMMIS', country: 'CH'},
          {icao: 'LSPV', name: 'WANGEN-LACHEN'},
        ]);

        expect(await fetch()).toEqual({
          LSZT: {name: 'LOMMIS', country: 'CH'},
          LSPV: {name: 'WANGEN-LACHEN'},
        });
        expect(loadAerodromes).toHaveBeenCalledWith('id-token');
      });

      it('resolves with an empty object when no aerodromes', async () => {
        (loadAerodromes as jest.Mock).mockResolvedValue([]);

        expect(await fetch()).toEqual({});
      });
    });

    describe('isUnknown', () => {
      it('resolves with false for a known aerodrome', async () => {
        (findAerodrome as jest.Mock).mockResolvedValue({icao: 'LSZT'});

        expect(await isUnknown('LSZT')).toBe(false);
        expect(findAerodrome).toHaveBeenCalledWith('LSZT', 'id-token');
      });

      it('resolves with true for an unknown aerodrome', async () => {
        (findAerodrome as jest.Mock).mockResolvedValue(null);

        expect(await isUnknown('WIESE')).toBe(true);
      });

      it('resolves with true when the check fails', async () => {
        (findAerodrome as jest.Mock).mockRejectedValue(new Error('offline'));

        expect(await isUnknown('LSZT')).toBe(true);
      });

      it('resolves with true without a session', async () => {
        (getIdToken as jest.Mock).mockImplementation(() => {
          throw new TypeError('no current user');
        });

        expect(await isUnknown('LSZT')).toBe(true);
      });
    });
  });
});
