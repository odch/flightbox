jest.mock('./firebase');
jest.mock('./referenceDataApi', () => ({findAerodrome: jest.fn()}));

import {getIdToken} from './firebase';
import {findAerodrome} from './referenceDataApi';
import {isUnknown} from './aerodromes';

describe('util', () => {
  describe('aerodromes', () => {
    beforeEach(() => {
      jest.clearAllMocks();
      (getIdToken as jest.Mock).mockResolvedValue('id-token');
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
