import {all, call, fork, put, takeEvery} from 'redux-saga/effects';
import * as actions from './actions';
import * as sagas from './sagas';
import {loadSettingValue} from '../settingsApi';
import {saveSetting} from '../saveSetting';
import {error} from '../../../util/log';

jest.mock('../../../util/firebase');
jest.mock('../../../util/log', () => ({error: jest.fn()}));

describe('modules', () => {
  describe('settings', () => {
    describe('aerodromeStatusBannerEnabled', () => {
      describe('sagas', () => {
        beforeEach(() => {
          jest.clearAllMocks();
        });

        it('should load the flag at the start and save changes', () => {
          expect(sagas.default().next().value).toEqual(all([
            fork(sagas.loadAerodromeStatusBannerEnabled),
            takeEvery(actions.SET_AERODROME_STATUS_BANNER_ENABLED, sagas.setAerodromeStatusBannerEnabled),
          ]));
        });

        describe('loadAerodromeStatusBannerEnabled', () => {
          it.each([[true, true], [false, false], [null, false]])('should load %p without a token as %p', (value, enabled) => {
            const generator: any = sagas.loadAerodromeStatusBannerEnabled();

            expect(generator.next().value).toEqual(call(loadSettingValue, 'aerodrome-status-banner', null));
            expect(generator.next(value).value).toEqual(put(actions.aerodromeStatusBannerEnabledLoaded(enabled)));
            expect(generator.next().done).toEqual(true);
          });

          it('should log a failure', () => {
            const generator: any = sagas.loadAerodromeStatusBannerEnabled();
            generator.next();

            expect(generator.throw(new Error('offline')).done).toEqual(true);
            expect(error).toHaveBeenCalled();
          });
        });

        describe('setAerodromeStatusBannerEnabled', () => {
          it('should save the flag through the API', () => {
            const generator: any = sagas.setAerodromeStatusBannerEnabled(actions.setAerodromeStatusBannerEnabled(true));
            const effect: any = generator.next().value;

            expect(effect.payload.fn).toBe(saveSetting);
            const [name, enabled, {saving, loaded, saved}] = effect.payload.args;
            expect([name, enabled]).toEqual(['aerodrome-status-banner', true]);
            expect(saving).toBe(actions.setAerodromeStatusBannerEnabledSaving);
            expect(saved).toBe(actions.setAerodromeStatusBannerEnabledSuccess);
            expect(loaded(true)).toEqual(actions.aerodromeStatusBannerEnabledLoaded(true));
            expect(loaded(null)).toEqual(actions.aerodromeStatusBannerEnabledLoaded(false));
            expect(generator.next().done).toEqual(true);
          });
        });
      });
    });
  });
});
