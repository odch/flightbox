import {runSaga, stdChannel} from 'redux-saga';
import {getIdToken} from '../../util/firebase';
import {error} from '../../util/log';
import {FIREBASE_AUTHENTICATION_EVENT} from '../auth/actions';
import {loadSettingWhileAdmin, loadWhileAdmin} from './loadSettingWhileAdmin';
import {loadSettingValue} from './settingsApi';

jest.mock('../../util/firebase');
jest.mock('../../util/log', () => ({error: jest.fn()}));
jest.mock('./settingsApi', () => ({loadSettingValue: jest.fn()}));

const loaded = (value: any) => ({type: 'LOADED', payload: {value}});

const authEvent = (authData: any) => ({type: FIREBASE_AUTHENTICATION_EVENT, payload: {authData}});
const adminLogin = () => authEvent({uid: 'admin-uid', admin: true});
const userLogin = () => authEvent({uid: 'user-uid', admin: false});
const logout = () => authEvent(null);

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('modules', () => {
  describe('settings', () => {
    describe('loadSettingWhileAdmin', () => {
      let channel: ReturnType<typeof stdChannel>;
      let dispatched: any[];
      let task: any;

      const start = (saga: any, ...args: any[]) => {
        channel = stdChannel();
        dispatched = [];
        task = runSaga({
          channel,
          dispatch: (action: any) => {
            dispatched.push(action);
            channel.put(action);
          },
        }, saga, ...args);
      };

      beforeEach(() => {
        jest.clearAllMocks();
        (getIdToken as jest.Mock).mockResolvedValue('id-token');
        (loadSettingValue as jest.Mock).mockResolvedValue('secret');
      });

      afterEach(() => {
        task.cancel();
      });

      it('loads nothing before anyone is signed in', async () => {
        start(loadSettingWhileAdmin, 'guest-access-token', loaded);
        await flush();

        expect(loadSettingValue).not.toHaveBeenCalled();
        expect(dispatched).toEqual([]);
      });

      it('loads the setting with the token of an admin who signs in', async () => {
        start(loadSettingWhileAdmin, 'guest-access-token', loaded);

        channel.put(adminLogin());
        await flush();

        expect(loadSettingValue).toHaveBeenCalledWith('guest-access-token', 'id-token');
        expect(dispatched).toEqual([loaded('secret')]);
      });

      it('resets the setting for anybody else and on sign-out', async () => {
        start(loadSettingWhileAdmin, 'guest-access-token', loaded);

        channel.put(userLogin());
        channel.put(logout());
        await flush();

        expect(loadSettingValue).not.toHaveBeenCalled();
        expect(dispatched).toEqual([loaded(null), loaded(null)]);
      });

      it('logs a failure and keeps the state', async () => {
        const failure = new Error('offline');
        start(loadWhileAdmin, () => Promise.reject(failure), loaded, 'the list');

        channel.put(adminLogin());
        await flush();

        expect(error).toHaveBeenCalledWith('Failed to load the list', failure);
        expect(dispatched).toEqual([]);
      });
    });
  });
});
