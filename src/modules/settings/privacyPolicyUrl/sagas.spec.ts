import {all, call, fork, put, takeEvery} from 'redux-saga/effects';
import * as actions from './actions';
import * as sagas from './sagas';
import {loadSettingValue} from '../settingsApi';
import {saveSetting} from '../saveSetting';
import {reloadCustomsSyncStatus} from '../customsSyncStatus/actions';
import {error} from '../../../util/log';

jest.mock('../../../util/firebase');
jest.mock('../../../util/log', () => ({error: jest.fn()}));

const URL = 'https://example.ch/datenschutz';

describe('modules', () => {
  describe('settings', () => {
    describe('privacyPolicyUrl', () => {
      describe('sagas', () => {
        beforeEach(() => {
          jest.clearAllMocks();
        });

        it('should load the URL at the start and save changes', () => {
          expect(sagas.default().next().value).toEqual(all([
            fork(sagas.loadPrivacyPolicyUrl),
            takeEvery(actions.SET_PRIVACY_POLICY_URL, sagas.setPrivacyPolicyUrl),
          ]));
        });

        describe('loadPrivacyPolicyUrl', () => {
          it('should load the public URL without a token', () => {
            const generator: any = sagas.loadPrivacyPolicyUrl();

            expect(generator.next().value).toEqual(call(loadSettingValue, 'privacy-policy-url', null));
            expect(generator.next(URL).value).toEqual(put(actions.privacyPolicyUrlLoaded(URL)));
            expect(generator.next().done).toEqual(true);
          });

          it('should take anything but a string as no URL', () => {
            const generator: any = sagas.loadPrivacyPolicyUrl();
            generator.next();

            expect(generator.next(42).value).toEqual(put(actions.privacyPolicyUrlLoaded(null)));
          });

          it('should log a failure', () => {
            const generator: any = sagas.loadPrivacyPolicyUrl();
            generator.next();

            expect(generator.throw(new Error('offline')).done).toEqual(true);
            expect(error).toHaveBeenCalledWith('Failed to load the privacy policy URL', expect.any(Error));
          });
        });

        describe('setPrivacyPolicyUrl', () => {
          it('should save the URL through the API', () => {
            const generator: any = sagas.setPrivacyPolicyUrl(actions.setPrivacyPolicyUrl(URL));
            const effect: any = generator.next().value;

            expect(effect.payload.fn).toBe(saveSetting);
            const [name, url, {saving, loaded, saved}] = effect.payload.args;
            expect([name, url]).toEqual(['privacy-policy-url', URL]);
            expect(saving).toBe(actions.setPrivacyPolicyUrlSaving);
            expect(saved).toBe(actions.setPrivacyPolicyUrlSuccess);
            expect(loaded(URL)).toEqual(actions.privacyPolicyUrlLoaded(URL));
            expect(loaded(undefined)).toEqual(actions.privacyPolicyUrlLoaded(null));
            expect(generator.next().value).toEqual(put(reloadCustomsSyncStatus()));
            expect(generator.next().done).toEqual(true);
          });
        });
      });
    });
  });
});
