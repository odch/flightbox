import reducer from './reducer';
import * as actions from './actions';
import { firebaseAuthenticationEvent } from '../auth/actions';

// The state carries the account of the session the page shows (uid, null
// for none), set by the auth events; the existing cases below gained it
// with the profile's PROFILE_LOADED label (no expectation dropped). It also
// counts the successful saves (savedCount), which a new account's session
// starts at 0; the cases of the auth event gained it the same way.
const INITIAL_STATE = {
  profile: undefined,
  saving: false,
  uid: null,
  savedCount: 0,
};

describe('modules', () => {
  describe('profile', () => {
    describe('reducer', () => {
      it('should handle initial state', () => {
        expect(
          reducer(undefined, {} as any)
        ).toEqual(INITIAL_STATE);
      });

      describe('PROFILE_LOADED', () => {
        it('should set the profile', () => {
          const profile = {
            firstname: 'Hans',
            lastname: 'Meier',
            email: 'hans@example.com',
          };
          expect(
            reducer({
              profile: undefined,
              saving: false,
              uid: 'user-A',
              savedCount: 0,
            }, actions.profileLoaded(profile, 'user-A'))
          ).toEqual({
            profile,
            saving: false,
            uid: 'user-A',
            savedCount: 0,
          });
        });

        it('should override existing profile', () => {
          const oldProfile = { firstname: 'Old', lastname: 'User' };
          const newProfile = { firstname: 'New', lastname: 'User' };
          expect(
            reducer({
              profile: oldProfile,
              saving: false,
              uid: 'user-A',
              savedCount: 0,
            }, actions.profileLoaded(newProfile, 'user-A'))
          ).toEqual({
            profile: newProfile,
            saving: false,
            uid: 'user-A',
            savedCount: 0,
          });
        });

        // An answer of a request of the previous account that arrives once
        // another one signed in (the queue checks the account before a
        // request, not after)
        it.each([
          ['another account', { profile: undefined, saving: false, uid: 'user-B', savedCount: 0 }],
          ['another account with its profile', { profile: { firstname: 'Bea' }, saving: true, uid: 'user-B', savedCount: 0 }],
          ['no session', { profile: undefined, saving: false, uid: null, savedCount: 0 }],
        ])('should ignore the profile of an account when the page shows %s', (_, state) => {
          expect(reducer(state, actions.profileLoaded({ firstname: 'Hans' }, 'user-A'))).toBe(state);
        });
      });

      describe('FIREBASE_AUTHENTICATION_EVENT', () => {
        const A_STATE = {
          profile: { firstname: 'Hans', aircrafts: [{ immatriculation: 'HBA' }] },
          saving: true,
          uid: 'user-A',
          savedCount: 2,
        };

        it('should start without a profile for the first session', () => {
          expect(reducer(INITIAL_STATE, firebaseAuthenticationEvent({ uid: 'user-A', guest: false })))
            .toEqual({ profile: undefined, saving: false, uid: 'user-A', savedCount: 0 });
        });

        // The page must not show (or write from) the previous account's
        // profile until the new one's is loaded
        it('should drop the profile and the saving state when another account signs in', () => {
          expect(reducer(A_STATE, firebaseAuthenticationEvent({ uid: 'user-B', guest: false })))
            .toEqual({ profile: undefined, saving: false, uid: 'user-B', savedCount: 0 });
        });

        it.each([
          ['a sign-out', null],
          ['a session without uid', { guest: false }],
        ])('should drop the profile on %s', (_, authData) => {
          expect(reducer(A_STATE, firebaseAuthenticationEvent(authData)))
            .toEqual(INITIAL_STATE);
        });

        it('should drop the profile for the shared guest session', () => {
          expect(reducer(A_STATE, firebaseAuthenticationEvent({ uid: 'guest', guest: true })))
            .toEqual({ profile: undefined, saving: false, uid: 'guest', savedCount: 0 });
        });

        it('should keep the state for another event of the same account', () => {
          expect(reducer(A_STATE, firebaseAuthenticationEvent({ uid: 'user-A', guest: false }))).toBe(A_STATE);
        });
      });

      describe('SAVE_PROFILE', () => {
        it('should set saving to true', () => {
          expect(
            reducer({
              profile: { firstname: 'Hans' },
              saving: false,
              uid: 'user-A',
              savedCount: 0,
            }, actions.saveProfile({ firstname: 'Hans' }))
          ).toEqual({
            profile: { firstname: 'Hans' },
            saving: true,
            uid: 'user-A',
            savedCount: 0,
          });
        });
      });

      describe('SAVE_PROFILE_SUCCESS', () => {
        it('should set saving to false', () => {
          expect(
            reducer({
              profile: { firstname: 'Hans' },
              saving: true,
              uid: 'user-A',
              savedCount: 0,
            }, actions.saveProfileSuccess())
          ).toEqual({
            profile: { firstname: 'Hans' },
            saving: false,
            uid: 'user-A',
            savedCount: 1,
          });
        });

        // ProfileForm re-initializes with the stored profile on each count,
        // also when it equals the loaded one (the server trims the texts)
        it('should count the successful saves', () => {
          const once = reducer({ profile: { firstname: 'Hans' }, saving: true, uid: 'user-A', savedCount: 0 },
            actions.saveProfileSuccess());
          const twice = reducer({ ...once, saving: true }, actions.saveProfileSuccess());

          expect(once.savedCount).toBe(1);
          expect(twice.savedCount).toBe(2);
        });

        // Only a save the page shows as running: the auth event of another
        // account reset saving, so a late success of the previous account's
        // save re-initializes nothing the new account typed
        it('should not count a success while no save is running', () => {
          const state = { profile: { firstname: 'Bea' }, saving: false, uid: 'user-B', savedCount: 0 };

          expect(reducer(state, actions.saveProfileSuccess())).toEqual(state);
        });
      });

      describe('SAVE_PROFILE_FAILURE', () => {
        it('should set saving to false', () => {
          expect(
            reducer({
              profile: { firstname: 'Hans' },
              saving: true,
              uid: 'user-A',
              savedCount: 1,
            }, actions.saveProfileFailure())
          ).toEqual({
            profile: { firstname: 'Hans' },
            saving: false,
            uid: 'user-A',
            savedCount: 1,
          });
        });
      });
    });
  });
});
