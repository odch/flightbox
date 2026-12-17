import {runSaga, stdChannel} from 'redux-saga';
import rootSaga from './sagas';
import * as actions from './actions';
import * as remote from './remote';
import reducer from './reducer';
import {firebaseAuthenticationEvent, FIREBASE_AUTHENTICATION_EVENT} from '../auth/actions';
import {currentUid, getIdToken} from '../../util/firebase';
import {error as logError} from '../../util/log';

jest.mock('./remote');
jest.mock('../../util/firebase', () => ({getIdToken: jest.fn(), currentUid: jest.fn()}));
jest.mock('../../util/log', () => ({error: jest.fn()}));
jest.mock('../../i18n', () => ({language: 'de', changeLanguage: jest.fn()}));

/**
 * The profile requests under the real root saga and the real profile
 * reducer: the API answers concurrent requests in any order, so they go out
 * one at a time in dispatch order, and an index is resolved against the list
 * the user clicked in.
 */

const PILOT_AUTH = {uid: 'user-123', guest: false, kiosk: false};

const aircraft = (immatriculation: string) =>
  ({immatriculation, aircraftType: 'C172', mtow: 1100, aircraftCategory: 'Flugzeug'});

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {promise, resolve, reject};
}

// Lets the sagas run up to their next pending request
const flush = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
};

// The root saga with a store of the real profile reducer: each action
// goes through the reducer first, then to the sagas, as in the app.
// The profile the page shows was loaded before the sagas start; its
// PROFILE_LOADED goes only through the reducer, so it is recorded here as
// the first of `loaded()` (the tests expect it there). `auth`: the
// session the page shows (state.auth.data), which an auth event replaces
// as the auth reducer does. (The session's own auth event goes through the
// reducer only, too, and the initial PROFILE_LOADED carries its uid, as
// the reducer takes a profile only for the session shown.)
function start(profile: Record<string, unknown>, auth: Record<string, unknown> = PILOT_AUTH) {
  const channel = stdChannel();
  const initial = actions.profileLoaded(profile, auth.uid as string);
  const dispatched: any[] = [initial];
  let state: any = {
    auth: {data: auth},
    profile: reducer(reducer(undefined as any, firebaseAuthenticationEvent(auth) as any), initial as any),
    settings: {privacyPolicyUrl: {url: null}},
  };
  const dispatch = (action: any) => {
    dispatched.push(action);
    if (action.type === FIREBASE_AUTHENTICATION_EVENT) {
      state = {...state, auth: {data: action.payload.authData}};
    }
    state = {...state, profile: reducer(state.profile, action)};
    channel.put(action);
  };
  const task = runSaga({channel, dispatch, getState: () => state}, rootSaga);
  return {
    dispatch,
    task,
    getState: () => state,
    loaded: () => dispatched
      .filter(action => action.type === actions.PROFILE_LOADED)
      .map(action => action.payload.profile),
  };
}

describe('modules', () => {
  describe('profile', () => {
    describe('request queue (integration)', () => {
      let running: ReturnType<typeof start> | null = null;

      beforeEach(() => {
        jest.clearAllMocks();
        (getIdToken as jest.Mock).mockResolvedValue('id-token');
        (currentUid as jest.Mock).mockReturnValue(PILOT_AUTH.uid);
      });

      afterEach(() => {
        if (running) {
          running.task.cancel();
          running = null;
        }
      });

      it('answers two writes in flight in order', async () => {
        const save = deferred<any>();
        const add = deferred<any>();
        (remote.save as jest.Mock).mockReturnValueOnce(save.promise);
        (remote.addAircraft as jest.Mock).mockReturnValueOnce(add.promise);
        running = start({aircrafts: []});

        // as SaveProfilePrompt does in one click
        running.dispatch(actions.saveProfile({firstname: 'Hans', lastname: 'Meier'}));
        running.dispatch(actions.addAircraft(aircraft('HBKOF')));
        await flush();

        expect(remote.save).toHaveBeenCalledTimes(1);
        expect(remote.addAircraft).not.toHaveBeenCalled();

        const p1 = {firstname: 'Hans', lastname: 'Meier', aircrafts: []};
        save.resolve(p1);
        await flush();

        expect(remote.addAircraft).toHaveBeenCalledTimes(1);
        expect(remote.addAircraft).toHaveBeenCalledWith('id-token', aircraft('HBKOF'));

        const p2 = {firstname: 'Hans', lastname: 'Meier', aircrafts: [aircraft('HBKOF')]};
        add.resolve(p2);
        await flush();

        expect(running.loaded()).toEqual([{aircrafts: []}, p1, p2]);
        expect(running.getState().profile.profile).toEqual(p2);
      });

      it('resolves indexes against the list that was shown', async () => {
        const first = deferred<any>();
        const second = deferred<any>();
        (remote.removeAircraft as jest.Mock)
          .mockReturnValueOnce(first.promise)
          .mockReturnValueOnce(second.promise);
        const shown = ['HBA', 'HBB', 'HBC', 'HBD', 'HBE'].map(aircraft);
        running = start({aircrafts: shown});

        running.dispatch(actions.removeAircraft(2));
        running.dispatch(actions.removeAircraft(3));
        await flush();

        expect((remote.removeAircraft as jest.Mock).mock.calls).toEqual([['id-token', 'HBC']]);

        first.resolve({aircrafts: ['HBA', 'HBB', 'HBD', 'HBE'].map(aircraft)});
        await flush();

        // D of the list that was shown, not E (index 3 after the removal)
        expect((remote.removeAircraft as jest.Mock).mock.calls).toEqual([
          ['id-token', 'HBC'],
          ['id-token', 'HBD'],
        ]);

        second.resolve({aircrafts: ['HBA', 'HBB', 'HBE'].map(aircraft)});
        await flush();

        expect(running.getState().profile.profile).toEqual({aircrafts: ['HBA', 'HBB', 'HBE'].map(aircraft)});
      });

      it('keeps going after a failed request', async () => {
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
          const failure = new Error('Failed to DELETE users/me/profile/aircrafts/HBA: 500');
          (remote.removeAircraft as jest.Mock).mockRejectedValueOnce(failure);
          (remote.save as jest.Mock).mockResolvedValueOnce({language: 'en', aircrafts: []});
          running = start({aircrafts: [aircraft('HBA')]});

          running.dispatch(actions.removeAircraft(0));
          running.dispatch(actions.saveLanguage('en'));
          await flush();

          expect(remote.removeAircraft).toHaveBeenCalledWith('id-token', 'HBA');
          const logged = [...consoleError.mock.calls, ...(logError as jest.Mock).mock.calls]
            .some(args => args.includes(failure));
          expect(logged).toBe(true);
          expect(remote.save).toHaveBeenCalledTimes(1);
          expect(remote.save).toHaveBeenCalledWith('id-token', {language: 'en'});
          expect(running.task.isRunning()).toBe(true);
        } finally {
          consoleError.mockRestore();
        }
      });

      // Firebase shares the sign-in across the tabs. A signs out in
      // another tab and B signs in while A's requests wait; run then, they
      // would go out with B's token and write A's data into B's profile
      // (or remove B's aircraft of that registration).
      it.each([
        ['another account signs in', 'user-B'],
        ['the account signs out', null],
      ])('drops the waiting requests of the account when %s', async (_, signedIn) => {
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
          const load = deferred<any>();
          (remote.load as jest.Mock).mockReturnValueOnce(load.promise);
          running = start({aircrafts: [aircraft('HBA')]});

          running.dispatch(actions.loadProfile());
          running.dispatch(actions.saveProfile({firstname: 'Hans', lastname: 'Meier', email: 'hans@example.com'}));
          running.dispatch(actions.addAircraft(aircraft('HBKOF')));
          running.dispatch(actions.removeAircraft(0));
          running.dispatch(actions.saveLanguage('en'));
          await flush();
          expect(remote.load).toHaveBeenCalledTimes(1);

          (currentUid as jest.Mock).mockReturnValue(signedIn);
          load.reject(new Error('Failed to GET users/me/profile: 503'));
          await flush();

          expect(getIdToken).toHaveBeenCalledTimes(1);
          expect(remote.save).not.toHaveBeenCalled();
          expect(remote.addAircraft).not.toHaveBeenCalled();
          expect(remote.removeAircraft).not.toHaveBeenCalled();
          expect(running.loaded()).toEqual([{aircrafts: [aircraft('HBA')]}]);
          expect(running.getState().profile.profile).toEqual({aircrafts: [aircraft('HBA')]});

          // each dropped request logged by its type only
          const dropped = (logError as jest.Mock).mock.calls
            .filter(([message]) => message === 'Profile request dropped: the signed-in account changed');
          expect(dropped.map(([, type]) => type)).toEqual([
            actions.SAVE_PROFILE,
            actions.ADD_PROFILE_AIRCRAFT,
            actions.REMOVE_PROFILE_AIRCRAFT,
            actions.SAVE_LANGUAGE,
          ]);
          expect(JSON.stringify((logError as jest.Mock).mock.calls)).not.toMatch(/Hans|hans@|HBA|HBKOF/);
          expect(running.task.isRunning()).toBe(true);
        } finally {
          consoleError.mockRestore();
        }
      });

      // Firebase switches the user at once, the page only once the new
      // session's flags are loaded (auth/sagas.ts loadSessionFlags): a
      // request made in between carries the data of the account shown.
      it('drops a request made while the page still shows the account that signed out', async () => {
        (currentUid as jest.Mock).mockReturnValue('user-B');
        running = start({aircrafts: [aircraft('HBA')]});

        running.dispatch(actions.saveProfile({firstname: 'Hans', phone: '079 123 45 67'}));
        running.dispatch(actions.removeAircraft(0));
        await flush();

        expect(getIdToken).not.toHaveBeenCalled();
        expect(remote.save).not.toHaveBeenCalled();
        expect(remote.removeAircraft).not.toHaveBeenCalled();
        expect(running.task.isRunning()).toBe(true);
      });

      // A save dropped while the page still shows its account (the new
      // session's flags load) ends like a failed one: the save button is
      // not left disabled with its spinner.
      it('ends the saving state of a dropped save', async () => {
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
          const load = deferred<any>();
          (remote.load as jest.Mock).mockReturnValueOnce(load.promise);
          running = start({firstname: 'Hans', aircrafts: []});

          running.dispatch(actions.loadProfile());
          running.dispatch(actions.saveProfile({firstname: 'Hans', lastname: 'Meier'}));
          await flush();
          expect(running.getState().profile.saving).toBe(true);

          (currentUid as jest.Mock).mockReturnValue('user-B');
          load.reject(new Error('Failed to GET users/me/profile: 503'));
          await flush();

          expect(remote.save).not.toHaveBeenCalled();
          expect(running.getState().profile.saving).toBe(false);
          expect(running.task.isRunning()).toBe(true);
        } finally {
          consoleError.mockRestore();
        }
      });

      // Once B's session is shown, the page must not show or write from
      // A's profile until B's is loaded: an edit or a remove would resolve
      // its index against A's list, and A's form values would go to B's
      // profile with B's token.
      it('shows and writes nothing of the previous account once another one is shown', async () => {
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
          const loadB = deferred<any>();
          (remote.load as jest.Mock).mockReturnValueOnce(loadB.promise);
          (remote.removeAircraft as jest.Mock).mockResolvedValueOnce({aircrafts: []});
          running = start({firstname: 'Hans', phone: '079 111 11 11', aircrafts: [aircraft('HBA')]});

          // B signs in (another tab); its session is put
          (currentUid as jest.Mock).mockReturnValue('user-B');
          running.dispatch(firebaseAuthenticationEvent({uid: 'user-B', guest: false, kiosk: false}));
          await flush();

          // the sign-in load of B is pending; the page has no profile
          // (ProfilePage shows its spinner, no form)
          expect(remote.load).toHaveBeenCalledTimes(1);
          expect(running.getState().profile).toEqual({profile: undefined, saving: false, uid: 'user-B', savedCount: 0});

          // clicks on the list that was shown
          running.dispatch(actions.updateAircraft(0, aircraft('HBA')));
          running.dispatch(actions.removeAircraft(0));
          await flush();

          expect(remote.updateAircraft).not.toHaveBeenCalled();
          expect(remote.removeAircraft).not.toHaveBeenCalled();

          // B's profile arrives; a click now goes to B's aircraft
          const profileB = {firstname: 'Bea', aircrafts: [aircraft('HBB')]};
          loadB.resolve(profileB);
          await flush();
          expect(running.getState().profile.profile).toEqual(profileB);

          running.dispatch(actions.removeAircraft(0));
          await flush();

          expect((remote.removeAircraft as jest.Mock).mock.calls).toEqual([['id-token', 'HBB']]);
          expect(remote.updateAircraft).not.toHaveBeenCalled();
          expect(remote.save).not.toHaveBeenCalled();
        } finally {
          consoleError.mockRestore();
        }
      });

      // The queue checks the account before a request; its answer can
      // come after another account's session is shown
      it('does not show the answer of a request of the previous account', async () => {
        const save = deferred<any>();
        const loadB = deferred<any>();
        (remote.save as jest.Mock).mockReturnValueOnce(save.promise);
        (remote.load as jest.Mock).mockReturnValueOnce(loadB.promise);
        running = start({aircrafts: [aircraft('HBA')]});

        running.dispatch(actions.saveProfile({firstname: 'Hans', phone: '079 111 11 11'}));
        await flush();
        expect(remote.save).toHaveBeenCalledTimes(1);

        (currentUid as jest.Mock).mockReturnValue('user-B');
        running.dispatch(firebaseAuthenticationEvent({uid: 'user-B', guest: false, kiosk: false}));
        await flush();

        save.resolve({firstname: 'Hans', phone: '079 111 11 11', aircrafts: [aircraft('HBA')]});
        await flush();

        expect(running.getState().profile.profile).toBeUndefined();

        const profileB = {firstname: 'Bea', aircrafts: []};
        loadB.resolve(profileB);
        await flush();

        // nor does the late success count as a save of B's (savedCount),
        // which would re-initialize B's form
        expect(running.getState().profile).toEqual({profile: profileB, saving: false, uid: 'user-B', savedCount: 0});
      });

      it('runs the requests of the account the page shows once it is signed in', async () => {
        (remote.save as jest.Mock).mockResolvedValueOnce({language: 'en', aircrafts: []});
        (currentUid as jest.Mock).mockReturnValue('user-B');
        running = start({aircrafts: []}, {uid: 'user-B', guest: false, kiosk: false});

        running.dispatch(actions.saveLanguage('en'));
        await flush();

        expect(remote.save).toHaveBeenCalledWith('id-token', {language: 'en'});
      });

      it('queues the profile load behind a write', async () => {
        const save = deferred<any>();
        const load = deferred<any>();
        (remote.save as jest.Mock).mockReturnValueOnce(save.promise);
        (remote.load as jest.Mock).mockReturnValueOnce(load.promise);
        running = start({aircrafts: []});

        running.dispatch(actions.saveProfile({firstname: 'Hans'}));
        running.dispatch(actions.loadProfile());
        await flush();

        expect(remote.save).toHaveBeenCalledTimes(1);
        expect(remote.load).not.toHaveBeenCalled();

        const p1 = {firstname: 'Hans', aircrafts: []};
        save.resolve(p1);
        await flush();

        expect(remote.load).toHaveBeenCalledTimes(1);
        expect(remote.load).toHaveBeenCalledWith('id-token');

        const p3 = {firstname: 'Hans', phone: '079', aircrafts: []};
        load.resolve(p3);
        await flush();

        expect(running.loaded()).toEqual([{aircrafts: []}, p1, p3]);
        expect(running.getState().profile.profile).toEqual(p3);
      });
    });
  });
});
