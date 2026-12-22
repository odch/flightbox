jest.mock('../../util/firebase');
jest.mock('../../util/appApi', () => ({
  ...jest.requireActual('../../util/appApi'),
  appApiRequest: jest.fn(),
}));

import {getIdToken} from '../../util/firebase';
import {appApiRequest, AppApiError} from '../../util/appApi';
import {loadFrequentAerodromes} from './remote';

describe('modules', () => {
  describe('frequentAerodromes/remote', () => {
    const request = appApiRequest as jest.Mock;

    beforeEach(() => {
      jest.clearAllMocks();
      (getIdToken as jest.Mock).mockResolvedValue('token');
    });

    it('gets the caller\'s frequent aerodromes through the app API', async () => {
      request.mockResolvedValue({aerodromes: ['LSZR', 'LSGG']});

      await expect(loadFrequentAerodromes()).resolves.toEqual(['LSZR', 'LSGG']);
      expect(request).toHaveBeenCalledTimes(1);
      expect(request).toHaveBeenCalledWith('GET', 'app/movements/frequent-aerodromes', 'token');
    });

    it('answers an empty list', async () => {
      request.mockResolvedValue({aerodromes: []});

      await expect(loadFrequentAerodromes()).resolves.toEqual([]);
    });

    it.each([
      ['no aerodromes', {}],
      ['aerodromes that are no array', {aerodromes: 'LSZR'}],
      ['an aerodrome that is no string', {aerodromes: ['LSZR', 5]}],
      ['a null aerodrome', {aerodromes: [null]}],
    ])('rejects a malformed answer: %s', async (label, answer) => {
      request.mockResolvedValue(answer);

      await expect(loadFrequentAerodromes()).rejects.toThrow(Error);
    });

    it('passes the API\'s refusal on', async () => {
      const failure = new AppApiError('Failed', 403, 'shared-session');
      request.mockRejectedValue(failure);

      await expect(loadFrequentAerodromes()).rejects.toBe(failure);
    });

    it('rejects without a request when no ID token can be had', async () => {
      (getIdToken as jest.Mock).mockRejectedValue(new Error('Not signed in'));

      await expect(loadFrequentAerodromes()).rejects.toThrow('Not signed in');
      expect(request).not.toHaveBeenCalled();
    });
  });
});
