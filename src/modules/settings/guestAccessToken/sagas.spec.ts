import {all, fork} from 'redux-saga/effects';
import * as actions from './actions';
import sagas from './sagas';
import {loadSettingWhileAdmin} from '../loadSettingWhileAdmin';

describe('modules', () => {
  describe('settings', () => {
    describe('guestAccessToken', () => {
      describe('sagas', () => {
        it('should load the setting while an admin is signed in', () => {
          const generator = sagas();
          expect(generator.next().value).toEqual(all([
            fork(loadSettingWhileAdmin, 'guest-access-token', actions.guestAccessTokenLoaded),
          ]));
        });
      });
    });
  });
});
