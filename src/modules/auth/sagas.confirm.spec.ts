import {runSaga, stdChannel} from 'redux-saga';
import * as actions from './actions';
import * as sagas from './sagas';
import {requestSignInCode, unauth} from '../../util/firebase';
import {centralLoginOnly, turnOffCentralSignIn} from '../../util/centralSignIn';

jest.mock('../../util/firebase');
jest.mock('../../util/webauthn');
jest.mock('./remote');
jest.mock('../../util/log');
jest.mock('../../util/centralSignIn');
jest.mock('../../i18n', () => ({
  language: 'de',
}));
jest.mock('../../../theme/lszt', () => ({colors: {main: '#003863'}}));
jest.mock('../../../theme/lspv', () => ({colors: {main: '#003863'}}));
jest.mock('../../../theme/lszo', () => ({colors: {main: '#003863'}}));
jest.mock('../../../theme/lsze', () => ({colors: {main: '#003863'}}));
jest.mock('../../../theme/lszm', () => ({colors: {main: '#003863'}}));

/**
 * The confirmation of the address from the notice, run as the root saga
 * runs it: the notice stays clickable until the sign-out event arrives,
 * so a second click in that time must not start a second confirmation.
 * A second code request would hit the cooldown of the sign-in codes and
 * its failure would hide the form for the code the pilot already has.
 */

const PILOT = {uid: 'pilot', email: 'pilot@example.com', emailVerified: false, guest: false, kiosk: false, local: true};

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('modules', () => {
  describe('auth', () => {
    describe('sagas', () => {
      describe('watchConfirmEmailWithCode', () => {
        let savedConf: any;

        beforeEach(() => {
          savedConf = (global as any).__CONF__;
          (global as any).__CONF__ = {
            ...savedConf,
            loginForm: 'email',
            theme: 'lszt',
            aerodrome: {name: 'Lommis'},
          };
          (unauth as jest.Mock).mockReset().mockResolvedValue(undefined);
          (requestSignInCode as jest.Mock).mockReset().mockResolvedValue(undefined);
          (centralLoginOnly as jest.Mock).mockReset().mockReturnValue(false);
          (turnOffCentralSignIn as jest.Mock).mockReset();
        });

        afterEach(() => {
          (global as any).__CONF__ = savedConf;
        });

        const start = () => {
          const channel = stdChannel();
          const dispatched: any[] = [];
          const task = runSaga({
            channel,
            dispatch: (action: any) => {
              dispatched.push(action);
              channel.put(action);
            },
            getState: () => ({auth: {data: PILOT}}),
          }, sagas.watchConfirmEmailWithCode);
          return {channel, dispatched, task};
        };

        it('runs one confirmation for a double click before the sign-out event', async () => {
          const {channel, dispatched, task} = start();

          channel.put(actions.confirmEmailWithCode());
          channel.put(actions.confirmEmailWithCode());
          await flush();
          channel.put(actions.firebaseAuthenticationEvent(null));
          await flush();

          expect(unauth).toHaveBeenCalledTimes(1);
          expect(requestSignInCode).toHaveBeenCalledTimes(1);
          expect(requestSignInCode).toHaveBeenCalledWith('pilot@example.com', 'Lommis', '#003863', 'de');
          expect(dispatched.filter(a => a.type === actions.SEND_AUTHENTICATION_EMAIL_FAILURE)).toEqual([]);
          expect(dispatched.filter(a => a.type === actions.SEND_AUTHENTICATION_EMAIL_SUCCESS)).toHaveLength(1);
          task.cancel();
        });

        it('confirms again on a later click once the first confirmation is done', async () => {
          const {channel, task} = start();

          channel.put(actions.confirmEmailWithCode());
          await flush();
          channel.put(actions.firebaseAuthenticationEvent(null));
          await flush();
          channel.put(actions.confirmEmailWithCode());
          await flush();
          channel.put(actions.firebaseAuthenticationEvent(null));
          await flush();

          expect(unauth).toHaveBeenCalledTimes(2);
          expect(requestSignInCode).toHaveBeenCalledTimes(2);
          task.cancel();
        });
      });
    });
  });
});
