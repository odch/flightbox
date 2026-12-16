jest.mock('./firebase');
jest.mock('../modules/settings/settingsApi', () => ({loadSettingList: jest.fn()}));

import {getIdToken} from './firebase';
import {loadSettingList} from '../modules/settings/settingsApi';
import {fetch, REGISTRATION_REGEX} from './aircrafts';

describe('util', () => {
  describe('aircrafts', () => {
    beforeEach(() => {
      jest.clearAllMocks();
      (getIdToken as jest.Mock).mockResolvedValue('id-token');
    });

    describe('REGISTRATION_REGEX', () => {
      it('matches non-alphanumeric characters', () => {
        expect('HB-KOF'.replace(REGISTRATION_REGEX, '')).toBe('HBKOF');
      });

      it('does not match uppercase alphanumeric', () => {
        expect('HBKOF'.replace(REGISTRATION_REGEX, '')).toBe('HBKOF');
      });
    });

    describe('fetch', () => {
      it('returns the club and the home-base aircraft as sets, through the settings API', async () => {
        (loadSettingList as jest.Mock).mockImplementation(async path =>
          (path === 'club-aircraft' ? ['HBKOF', 7] : ['HBABC', 'HBKOF']));

        expect(await fetch()).toEqual({
          club: {HBKOF: true},
          homeBase: {HBABC: true, HBKOF: true},
        });
        expect(loadSettingList).toHaveBeenCalledWith('club-aircraft', 'registrations', 'id-token');
        expect(loadSettingList).toHaveBeenCalledWith('home-base-aircraft', 'registrations', 'id-token');
      });

      it('returns empty sets when no aircraft', async () => {
        (loadSettingList as jest.Mock).mockResolvedValue([]);

        expect(await fetch()).toEqual({club: {}, homeBase: {}});
      });

      it('fails when a list cannot be loaded', async () => {
        (loadSettingList as jest.Mock).mockRejectedValue(new Error('offline'));

        await expect(fetch()).rejects.toThrow('offline');
      });
    });
  });
});
