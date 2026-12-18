import {call, cancel, fork, join, put, select, take} from 'redux-saga/effects';
import * as actions from './actions';
import * as sagas from './sagas';
import {loadCredentialsToken, loadGuestToken, loadKioskToken} from '../../util/auth';
import {scrubAuthParamsFromUrl} from '../../util/scrubAuthParams';
import {expectDoneWithoutReturn} from '../../../test/sagaUtils';
import {
  authenticate as fbAuth,
  requestSignInCode as fbRequestSignInCode,
  verifyOtpCode as fbVerifyOtpCode,
  unauth as fbUnauth,
  watchAuthState,
  getIdToken,
  currentUid,
} from '../../util/firebase';
import * as remote from './remote';
import {error as logError} from '../../util/log';
import {AppApiError} from '../../util/appApi';
import {
  registerPasskey as fbRegisterPasskey,
  authenticateWithPasskey as fbAuthenticateWithPasskey,
  removePasskey as fbRemovePasskey,
  isEmailNotVerifiedError,
} from '../../util/webauthn';
import {
  allowCentralSignIn,
  askCentralSignIn,
  exchangeCentralSignInCode,
  isRememberedAccount,
  redeemCentralSignInToken,
  rememberSignedInAccount,
  shouldStartCentralSignIn,
  linkTokenEmail,
  startCentralSignIn,
  takeCentralSignInCallback,
  takeCentralSignInToken,
  turnOffCentralSignIn,
  centralLoginOnly
} from '../../util/centralSignIn';
import {updateEmail} from '../ui/loginPage/actions';

jest.mock('../../util/firebase');
jest.mock('../../util/webauthn');
jest.mock('./remote');
jest.mock('../../util/log');
jest.mock('../../i18n', () => ({
  language: 'de',
}));
jest.mock('../../../theme/lszt', () => ({ colors: { main: '#003863' } }));
jest.mock('../../../theme/lspv', () => ({ colors: { main: '#003863' } }));
jest.mock('../../../theme/lszo', () => ({ colors: { main: '#003863' } }));
jest.mock('../../../theme/lsze', () => ({ colors: { main: '#003863' } }));
jest.mock('../../../theme/lszm', () => ({ colors: { main: '#003863' } }));

// The session flags of GET /users/me/session (functions/account)
const flagsOf = (overrides: Partial<remote.SessionFlags> = {}): remote.SessionFlags => ({
  admin: false,
  readAccess: false,
  links: true,
  hintsDismissable: true,
  movementDetectionVisible: false,
  ...overrides,
});

describe('modules', () => {
  describe('auth', () => {
    describe('sagas', () => {
      describe('doUsernamePasswordAuthentication', () => {
        it('should trigger Firebase authentication if successful', () => {
          const generator = sagas.doUsernamePasswordAuthentication(actions.authenticate('myuser', 'mypassword'));

          expect(generator.next().value).toEqual(put(actions.setSubmitting()));
          expect(generator.next().value).toEqual(call(loadCredentialsToken, {
            username: 'myuser',
            password: 'mypassword'
          }));
          expect(generator.next('validtoken').value)
            .toEqual(put(actions.requestFirebaseAuthentication(
              'validtoken',
              actions.usernamePasswordAuthenticationFailure()
            )));

          expectDoneWithoutReturn(generator);
        });

        it('should put failure action if username is empty', () => {
          const generator = sagas.doUsernamePasswordAuthentication(actions.authenticate('', 'mypassword'));

          expect(generator.next().value).toEqual(put(actions.setSubmitting()));
          expect(generator.next().value).toEqual(put(actions.usernamePasswordAuthenticationFailure()));

          expectDoneWithoutReturn(generator);
        });

        it('should put failure action if password is empty', () => {
          const generator = sagas.doUsernamePasswordAuthentication(actions.authenticate('username', ''));

          expect(generator.next().value).toEqual(put(actions.setSubmitting()));
          expect(generator.next().value).toEqual(put(actions.usernamePasswordAuthenticationFailure()));

          expectDoneWithoutReturn(generator);
        });

        it('should put failure action if authentication failed', () => {
          const generator = sagas.doUsernamePasswordAuthentication(actions.authenticate('myuser', 'mypassword'));

          expect(generator.next().value).toEqual(put(actions.setSubmitting()));
          expect(generator.next().value).toEqual(call(loadCredentialsToken, {
            username: 'myuser',
            password: 'mypassword'
          }));
          expect(generator.next(null).value).toEqual(put(actions.usernamePasswordAuthenticationFailure()));

          expectDoneWithoutReturn(generator);
        });
      });

      describe('doFirebaseAuthentication', () => {
        it('should call firebase authentication', () => {
          const generator = sagas.doFirebaseAuthentication(actions.requestFirebaseAuthentication(
            'token',
            actions.usernamePasswordAuthenticationFailure()
          ));

          expect(generator.next().value).toEqual(call(fbAuth, 'token', false));
          expect(generator.next().value).toEqual(call(allowCentralSignIn));

          expectDoneWithoutReturn(generator);
        });
      });

      describe('doLogout', () => {
        it('should call firebase authentication', () => {
          const generator = sagas.doLogout();

          expect(generator.next().value).toEqual(call(turnOffCentralSignIn));
          expect(generator.next().value).toEqual(call(fbUnauth));

          expectDoneWithoutReturn(generator);
        });
      });

      describe('doListenFirebaseAuthentication', () => {
        it('should mark authentication initialized if currently logged out', () => {
          const generator = sagas.doListenFirebaseAuthentication(actions.firebaseAuthentication(null));

          expect(generator.next().value).toEqual(put(actions.firebaseAuthenticationEvent(null)));
          expect(generator.next().value).toEqual(call(sagas.signInWithoutSession));

          expectDoneWithoutReturn(generator);
        });

        it('should put firebaseAuthenticationEvent with admin flag true if is admin user', () => {
          const generator = sagas.doListenFirebaseAuthentication(actions.firebaseAuthentication({
            uid: 'myadminuser',
            expires: 1,
            token: 'validtoken',
            email: 'admin@example.com'
          }));

          expect(generator.next().value).toEqual(call(sagas.loadSessionFlags, 'myadminuser'));
          expect(generator.next(flagsOf({
            admin: true,
            links: false
          })).value).toEqual(put(actions.firebaseAuthenticationEvent({
            admin: true,
            readAccess: false,
            links: false,
            hintsDismissable: true,
            movementDetectionVisible: false,
            expiration: 1000,
            token: 'validtoken',
            uid: 'myadminuser',
            email: 'admin@example.com',
            emailVerified: false,
            guest: false,
            kiosk: false,
            local: false
          })));

          expectDoneWithoutReturn(generator);
        });

        // Its strict check (only true counts) is the server's
        // (functions/account/domain/sessionFlags.js) and remote.loadSession's.
        it.each([
          [true, true],
          [false, false],
        ])('should put movementDetectionVisible from the session flags (%p -> %p)', (value, expected) => {
          const generator = sagas.doListenFirebaseAuthentication(actions.firebaseAuthentication({
            uid: 'myadminuser',
            expires: 1,
            token: 'validtoken',
            email: 'admin@example.com'
          }));

          expect(generator.next().value).toEqual(call(sagas.loadSessionFlags, 'myadminuser'));
          expect(generator.next(flagsOf({
            admin: true,
            movementDetectionVisible: value
          })).value).toEqual(put(actions.firebaseAuthenticationEvent({
            admin: true,
            readAccess: false,
            links: true,
            hintsDismissable: true,
            movementDetectionVisible: expected,
            expiration: 1000,
            token: 'validtoken',
            uid: 'myadminuser',
            email: 'admin@example.com',
            emailVerified: false,
            guest: false,
            kiosk: false,
            local: false
          })));
        });

        it('should put firebaseAuthenticationEvent with hintsDismissable false when login disables it', () => {
          const generator = sagas.doListenFirebaseAuthentication(actions.firebaseAuthentication({
            uid: 'terminaluser',
            expires: 1,
            token: 'validtoken',
            email: 'terminal@example.com'
          }));

          expect(generator.next().value).toEqual(call(sagas.loadSessionFlags, 'terminaluser'));
          expect(generator.next(flagsOf({
            links: false,
            hintsDismissable: false
          })).value).toEqual(put(actions.firebaseAuthenticationEvent({
            admin: false,
            readAccess: false,
            links: false,
            hintsDismissable: false,
            movementDetectionVisible: false,
            expiration: 1000,
            token: 'validtoken',
            uid: 'terminaluser',
            email: 'terminal@example.com',
            emailVerified: false,
            guest: false,
            kiosk: false,
            local: false
          })));

          expectDoneWithoutReturn(generator);
        });

        it('should put firebaseAuthenticationEvent with admin flag false if is admin user', () => {
          const generator = sagas.doListenFirebaseAuthentication(actions.firebaseAuthentication({
            uid: 'testuser',
            expires: 1,
            token: 'validtoken',
            email: 'testuser@example.com'
          }));

          expect(generator.next().value).toEqual(call(sagas.loadSessionFlags, 'testuser'));
          expect(generator.next(flagsOf({
            admin: false
          })).value).toEqual(put(actions.firebaseAuthenticationEvent({
            admin: false,
            readAccess: false,
            links: true,
            hintsDismissable: true,
            movementDetectionVisible: false,
            expiration: 1000,
            token: 'validtoken',
            uid: 'testuser',
            email: 'testuser@example.com',
            emailVerified: false,
            guest: false,
            kiosk: false,
            local: false
          })));

          expectDoneWithoutReturn(generator);
        });

        it('should put firebaseAuthenticationEvent with readAccess for a login with read access', () => {
          const generator = sagas.doListenFirebaseAuthentication(actions.firebaseAuthentication({
            uid: 'vieweruser',
            expires: 1,
            token: 'validtoken',
            email: 'viewer@example.com',
            emailVerified: true
          }));

          expect(generator.next().value).toEqual(call(sagas.loadSessionFlags, 'vieweruser'));
          expect(generator.next(flagsOf({
            readAccess: true
          })).value).toEqual(put(actions.firebaseAuthenticationEvent({
            admin: false,
            readAccess: true,
            links: true,
            hintsDismissable: true,
            movementDetectionVisible: false,
            expiration: 1000,
            token: 'validtoken',
            uid: 'vieweruser',
            email: 'viewer@example.com',
            emailVerified: true,
            guest: false,
            kiosk: false,
            local: false
          })));
          expect(generator.next().value).toEqual(call(rememberSignedInAccount, 'viewer@example.com'));

          expectDoneWithoutReturn(generator);
        });

        // Guest and kiosk keep their session flags from the server and
        // stay shared sessions: local, never remembered as an account
        it.each([
          ['guest', {guest: true, kiosk: false}],
          ['kiosk', {guest: false, kiosk: true}],
        ])('should put the flags of the %s session from the server', (uid, shared) => {
          const generator = sagas.doListenFirebaseAuthentication(actions.firebaseAuthentication({
            uid,
            expires: 1,
            token: 'sharedtoken',
            email: 'listed@example.com',
            emailVerified: true
          }));

          expect(generator.next().value).toEqual(call(sagas.loadSessionFlags, uid));
          expect(generator.next(flagsOf({
            links: false,
            hintsDismissable: false
          })).value).toEqual(put(actions.firebaseAuthenticationEvent({
            admin: false,
            readAccess: false,
            links: false,
            hintsDismissable: false,
            movementDetectionVisible: false,
            expiration: 1000,
            token: 'sharedtoken',
            uid,
            email: 'listed@example.com',
            emailVerified: true,
            ...shared,
            local: true
          })));

          expectDoneWithoutReturn(generator);
        });

        it('drops an event that a later sign-in or sign-out overtook', () => {
          const generator = sagas.doListenFirebaseAuthentication(actions.firebaseAuthentication({
            uid: 'vieweruser',
            expires: 1,
            token: 'validtoken',
            email: 'viewer@example.com',
            emailVerified: true
          }));

          expect(generator.next().value).toEqual(call(sagas.loadSessionFlags, 'vieweruser'));
          // no put of the event and no rememberSignedInAccount
          expectDoneWithoutReturn(generator, null);
        });
      });

      describe('the silent sign-in through the central login', () => {
        const CODE = {code: 'the-code', codeVerifier: 'the-verifier', nonce: 'the-nonce'};

        it('allows it again after a personal sign-in, not a shared (guest, kiosk) or failed one', () => {
          const personal = sagas.doFirebaseAuthentication(actions.requestFirebaseAuthentication('token'));
          expect(personal.next().value).toEqual(call(fbAuth, 'token', false));
          expect(personal.next().value).toEqual(call(allowCentralSignIn));
          expectDoneWithoutReturn(personal);

          const shared = sagas.doFirebaseAuthentication(actions.requestFirebaseAuthentication('token', undefined, true));
          expect(shared.next().value).toEqual(call(fbAuth, 'token', true));
          expectDoneWithoutReturn(shared);

          const failure = actions.usernamePasswordAuthenticationFailure();
          const failed = sagas.doFirebaseAuthentication(actions.requestFirebaseAuthentication('token', failure));
          failed.next();
          expect(failed.throw(new Error('auth/user-disabled')).value).toEqual(put(failure));
          expectDoneWithoutReturn(failed);
        });

        it('does not allow it again when a tab merely restores its session', () => {
          // Another tab may have signed out meanwhile (the reads below take
          // time): allowing it here would undo that sign-out.
          const generator = sagas.doListenFirebaseAuthentication(actions.firebaseAuthentication({
            uid: 'pilot', expires: 1, token: 'validtoken', email: 'pilot@example.com'
          }));
          generator.next();
          expect(generator.next(flagsOf()).value).toEqual(expect.objectContaining({type: 'PUT'}));
          expectDoneWithoutReturn(generator);
        });

        it('redeems the login\'s answer when the page is one', () => {
          const generator = sagas.signInWithoutSession();
          expect(generator.next().value).toEqual(call(takeCentralSignInCallback));
          expect(generator.next(CODE).value).toEqual(call(sagas.doCompleteCentralSignIn, CODE));
          expectDoneWithoutReturn(generator);
        });

        it('signs in with the pilot app\'s sign-in token when the page has one', () => {
          const generator = sagas.signInWithoutSession();
          generator.next();
          expect(generator.next(null).value).toEqual(call(takeCentralSignInToken));
          expect(generator.next('a.b.c').value).toEqual(call(sagas.signInWithCentralToken, 'a.b.c'));
          expectDoneWithoutReturn(generator, true);
        });

        describe('the account of the sign-in token', () => {
          const answers = (generator: Generator) => {
            expect(generator.next().value).toEqual(call(linkTokenEmail, 'a.b.c'));
            expect(generator.next('pilot@example.com').value).toEqual(call(isRememberedAccount, 'pilot@example.com'));
            expect(generator.next(false).value).toEqual(put(actions.askCentralSignInConfirmation('pilot@example.com')));
            const waiting = generator.next().value as any;
            expect(waiting.type).toBe('RACE');
            expect(Object.keys(waiting.payload).sort()).toEqual(['confirmed', 'declined', 'signedIn']);
            expect(waiting.payload.confirmed).toEqual(take(actions.CONFIRM_CENTRAL_SIGN_IN));
            expect(waiting.payload.declined).toEqual(take(actions.DECLINE_CENTRAL_SIGN_IN));
            const signedIn = waiting.payload.signedIn.payload.pattern;
            expect(signedIn(actions.firebaseAuthenticationEvent({uid: 'pilot'}))).toBe(true);
            expect(signedIn(actions.firebaseAuthenticationEvent(null))).toBe(false);
            expect(signedIn(actions.confirmCentralSignIn())).toBe(false);
          };

          it('signs in at once when this device last signed in with it', () => {
            const generator = sagas.signInWithCentralToken('a.b.c');
            generator.next();
            generator.next('pilot@example.com');
            expect(generator.next(true).value).toEqual(call(sagas.doSignInWithCentralToken, 'a.b.c'));
            expect(generator.next(true)).toEqual({done: true, value: true});
          });

          it('asks first otherwise, and signs in when the visitor continues', () => {
            const generator = sagas.signInWithCentralToken('a.b.c');
            answers(generator);
            expect(generator.next({confirmed: actions.confirmCentralSignIn()}).value)
              .toEqual(call(sagas.doSignInWithCentralToken, 'a.b.c'));
            expect(generator.next(false)).toEqual({done: true, value: false});
          });

          it('shows the login page when the visitor declines, without redeeming it', () => {
            const generator = sagas.signInWithCentralToken('a.b.c');
            answers(generator);
            expect(generator.next({declined: actions.declineCentralSignIn()}).value)
              .toEqual(put(actions.markAuthenticationInitialized()));
            expect(generator.next()).toEqual({done: true, value: true});
          });

          it('stops asking when a session comes up meanwhile', () => {
            const generator = sagas.signInWithCentralToken('a.b.c');
            answers(generator);
            expect(generator.next({signedIn: actions.firebaseAuthenticationEvent({uid: 'pilot'})}))
              .toEqual({done: true, value: true});
          });

          it('leaves a token without a usable address to the sign-in through the login', () => {
            const generator = sagas.signInWithCentralToken('a.b.c');
            generator.next();
            expect(generator.next(null)).toEqual({done: true, value: false});
          });
        });

        it('carries whether the session\'s address is verified (only true counts)', () => {
          const verifiedOf = (emailVerified: unknown) => {
            const generator = sagas.doListenFirebaseAuthentication(actions.firebaseAuthentication({
              uid: 'pilot', expires: 1, token: 'validtoken', email: 'pilot@example.com', emailVerified
            }));
            generator.next();
            return (generator.next(flagsOf()).value as any).payload.action.payload.authData.emailVerified;
          };
          expect(verifiedOf(true)).toBe(true);
          expect(verifiedOf(false)).toBe(false);
          expect(verifiedOf(undefined)).toBe(false);
          expect(verifiedOf('true')).toBe(false);
        });

        it('remembers a personal account with a verified address, not a shared or unverified one', () => {
          const listen = (authData: object) => {
            const generator = sagas.doListenFirebaseAuthentication(actions.firebaseAuthentication({
              expires: 1, token: 'validtoken', ...authData
            }));
            generator.next();
            generator.next(flagsOf());
            return generator;
          };
          const verified = listen({uid: 'pilot', email: 'Pilot@Example.com', emailVerified: true});
          expect(verified.next().value).toEqual(call(rememberSignedInAccount, 'Pilot@Example.com'));
          expectDoneWithoutReturn(verified);

          expectDoneWithoutReturn(listen({uid: 'pilot', email: 'pilot@example.com', emailVerified: false}));
          expectDoneWithoutReturn(listen({uid: 'guest', email: 'guest@example.com', emailVerified: true}));
          expectDoneWithoutReturn(listen({uid: 'kiosk', email: 'kiosk@example.com', emailVerified: true}));
        });

        it('falls back to the login when the sign-in token does not hold', () => {
          const generator = sagas.signInWithoutSession();
          generator.next();
          generator.next(null);
          generator.next('a.b.c');
          expect(generator.next(false).value).toEqual(call(shouldStartCentralSignIn));
          expect(generator.next(true).value).toEqual(call(startCentralSignIn));
          expectDoneWithoutReturn(generator);
        });

        it('redeems the sign-in token for a session, not on-site', () => {
          window.localStorage.setItem('isLocalSignIn', 'true');
          const generator = sagas.doSignInWithCentralToken('a.b.c');
          expect(generator.next().value).toEqual(call(redeemCentralSignInToken, 'a.b.c'));
          expect(generator.next('custom').value).toEqual(put(actions.requestFirebaseAuthentication(
            'custom', actions.markAuthenticationInitialized()
          )));
          expect(window.localStorage.getItem('isLocalSignIn')).toBe('false');
          expect(generator.next()).toEqual({done: true, value: true});

          const failing = sagas.doSignInWithCentralToken('a.b.c');
          failing.next();
          expect(failing.throw(new Error('Central sign-in answered 401'))).toEqual({done: true, value: false});
        });

        it('sends the visitor to the login where it applies', () => {
          const generator = sagas.signInWithoutSession();
          generator.next();
          generator.next(null);
          expect(generator.next(null).value).toEqual(call(shouldStartCentralSignIn));
          expect(generator.next(true).value).toEqual(call(startCentralSignIn));
          expectDoneWithoutReturn(generator);
        });

        it('shows the login page otherwise, or when it cannot start', () => {
          const plain = sagas.signInWithoutSession();
          plain.next();
          plain.next(null);
          plain.next(null);
          expect(plain.next(false).value).toEqual(put(actions.markAuthenticationInitialized()));
          expectDoneWithoutReturn(plain);

          const failing = sagas.signInWithoutSession();
          failing.next();
          failing.next(null);
          failing.next(null);
          failing.next(true);
          expect(failing.throw(new Error('no crypto')).value).toEqual(put(actions.markAuthenticationInitialized()));
          expectDoneWithoutReturn(failing);
        });

        it('signs in with the token the api function answers, not on-site', () => {
          window.localStorage.setItem('isLocalSignIn', 'true');
          const generator = sagas.doCompleteCentralSignIn(CODE);
          expect(generator.next().value).toEqual(call(exchangeCentralSignInCode, CODE));
          expect(window.localStorage.getItem('isLocalSignIn')).toBe('false');
          expect(generator.next('custom-token').value).toEqual(put(actions.requestFirebaseAuthentication(
            'custom-token', actions.centralSignInFailure()
          )));
          expectDoneWithoutReturn(generator);
        });

        it.each([
          'login_required', 'interaction_required', 'consent_required', 'account_selection_required', 'access_denied'
        ])('shows the login page when the login signed no one in (%s)', error => {
          const refused = sagas.doCompleteCentralSignIn({error});
          expect(refused.next().value).toEqual(put(actions.markAuthenticationInitialized()));
          expectDoneWithoutReturn(refused);
        });

        it('shows the login page with the failure when the answer or the exchange fails', () => {
          ['state_mismatch', 'issuer_mismatch', 'server_error', 'no_code'].forEach(error => {
            const mismatched = sagas.doCompleteCentralSignIn({error});
            expect(mismatched.next().value).toEqual(put(actions.centralSignInFailure()));
            expectDoneWithoutReturn(mismatched);
          });

          const failing = sagas.doCompleteCentralSignIn(CODE);
          failing.next();
          expect(failing.throw(new Error('500')).value).toEqual(put(actions.centralSignInFailure()));
          expectDoneWithoutReturn(failing);
        });

        it('sends the visitor to the login with the button of the login page', () => {
          const generator = sagas.doRequestCentralSignIn();
          expect(generator.next().value).toEqual(call(askCentralSignIn));
          expectDoneWithoutReturn(generator);
        });

        it('shows the failure when the button cannot send the visitor to the login', () => {
          const generator = sagas.doRequestCentralSignIn();
          generator.next();
          expect(generator.throw(new Error('storage blocked')).value).toEqual(put(actions.centralSignInFailure()));
          expectDoneWithoutReturn(generator);
        });
      });

      describe('doGuestTokenAuthentication', () => {
        it('should trigger Firebase authentication if guest token found', () => {
          const queryToken = 'guest-query-token';
          const guestToken = 'firebase-guest-token';
          const action = actions.authenticateAsGuest(queryToken);

          const generator = sagas.doGuestTokenAuthentication(action);

          expect(generator.next().value).toEqual(call(loadGuestToken, queryToken));
          expect(generator.next(guestToken).value).toEqual(
            put(actions.requestFirebaseAuthentication(
              guestToken,
              actions.guestTokenAuthenticationFailure(),
              true
            ))
          );
          expect(generator.next().value).toEqual(call(scrubAuthParamsFromUrl));

          expectDoneWithoutReturn(generator);
        });

        it('should put failure action if no guest token found', () => {
          const queryToken = 'guest-query-token';
          const action = actions.authenticateAsGuest(queryToken);

          const generator = sagas.doGuestTokenAuthentication(action);

          expect(generator.next().value).toEqual(call(loadGuestToken, queryToken));
          expect(generator.next(null).value).toEqual(put(actions.guestTokenAuthenticationFailure()));

          expectDoneWithoutReturn(generator);
        });

        it('should put failure action if an exception is thrown', () => {
          const queryToken = 'guest-query-token';
          const action = actions.authenticateAsGuest(queryToken);

          const generator = sagas.doGuestTokenAuthentication(action);

          expect(generator.next().value).toEqual(call(loadGuestToken, queryToken));

          const error = new Error('network error');
          expect(generator.throw(error).value).toEqual(put(actions.guestTokenAuthenticationFailure()));

          expectDoneWithoutReturn(generator);
        });
      });

      describe('doKioskTokenAuthentication', () => {
        it('should trigger Firebase authentication if kiosk token found', () => {
          const queryToken = 'kiosk-query-token';
          const kioskToken = 'firebase-kiosk-token';
          const action = actions.authenticateAsKiosk(queryToken);

          const generator = sagas.doKioskTokenAuthentication(action);

          expect(generator.next().value).toEqual(call(loadKioskToken, queryToken));
          expect(generator.next(kioskToken).value).toEqual(
            put(actions.requestFirebaseAuthentication(
              kioskToken,
              actions.kioskTokenAuthenticationFailure(),
              true
            ))
          );
          expect(generator.next().value).toEqual(call(scrubAuthParamsFromUrl));

          expectDoneWithoutReturn(generator);
        });

        it('should put failure action if no kiosk token found', () => {
          const queryToken = 'kiosk-query-token';
          const action = actions.authenticateAsKiosk(queryToken);

          const generator = sagas.doKioskTokenAuthentication(action);

          expect(generator.next().value).toEqual(call(loadKioskToken, queryToken));
          expect(generator.next(null).value).toEqual(put(actions.kioskTokenAuthenticationFailure()));

          expectDoneWithoutReturn(generator);
        });

        it('should put failure action if an exception is thrown', () => {
          const queryToken = 'kiosk-query-token';
          const action = actions.authenticateAsKiosk(queryToken);

          const generator = sagas.doKioskTokenAuthentication(action);

          expect(generator.next().value).toEqual(call(loadKioskToken, queryToken));

          const error = new Error('network error');
          expect(generator.throw(error).value).toEqual(put(actions.kioskTokenAuthenticationFailure()));

          expectDoneWithoutReturn(generator);
        });
      });

      describe('doFirebaseAuthentication', () => {
        it('should put failure action if firebase auth throws', () => {
          const failureAction = actions.usernamePasswordAuthenticationFailure();
          const generator = sagas.doFirebaseAuthentication(
            actions.requestFirebaseAuthentication('token', failureAction)
          );

          expect(generator.next().value).toEqual(call(fbAuth, 'token', false));

          const error = new Error('firebase error');
          expect(generator.throw(error).value).toEqual(put(failureAction));

          expectDoneWithoutReturn(generator);
        });
      });

      describe('doListenFirebaseAuthentication', () => {
        it('should mark authentication initialized when not authenticated and no kiosk token', () => {
          const generator = sagas.doListenFirebaseAuthentication(
            actions.firebaseAuthentication(null)
          );

          expect(generator.next().value).toEqual(put(actions.firebaseAuthenticationEvent(null)));
          expect(generator.next().value).toEqual(call(sagas.signInWithoutSession));

          expectDoneWithoutReturn(generator);
        });
      });

      // Replaces getLoginData and loadReadAccess: the cases of the read
      // access check (lower-cased key, unverified address, guest, kiosk,
      // shared access) are the server's now (functions/account
      // sessionFlags.spec.js and accountRoutes.spec.js).
      describe('loadSessionFlags', () => {
        const FLAGS = flagsOf({admin: true, readAccess: true, links: false, movementDetectionVisible: true});

        beforeEach(() => {
          jest.clearAllMocks();
          (getIdToken as jest.Mock).mockResolvedValue('id-token');
          (remote.loadSession as jest.Mock).mockResolvedValue(FLAGS);
        });

        it('has the defaults of a login without record, frozen', () => {
          expect(sagas.DEFAULT_SESSION_FLAGS).toEqual({
            admin: false,
            readAccess: false,
            links: true,
            hintsDismissable: true,
            movementDetectionVisible: false,
          });
          expect(Object.isFrozen(sagas.DEFAULT_SESSION_FLAGS)).toBe(true);
        });

        it('resolves the flags of the API while the uid stays the signed-in one', async () => {
          (currentUid as jest.Mock).mockReturnValue('u1');

          expect(await sagas.loadSessionFlags('u1')).toEqual(FLAGS);
          expect(getIdToken).toHaveBeenCalledTimes(1);
          expect(remote.loadSession).toHaveBeenCalledTimes(1);
          expect(remote.loadSession).toHaveBeenCalledWith('id-token');
          expect(logError).not.toHaveBeenCalled();
        });

        it.each([
          ['another user', 'u2'],
          ['nobody', null],
        ])('resolves null without a request when %s is signed in', async (_, signedIn) => {
          (currentUid as jest.Mock).mockReturnValue(signedIn);

          expect(await sagas.loadSessionFlags('u1')).toBeNull();
          expect(getIdToken).not.toHaveBeenCalled();
          expect(remote.loadSession).not.toHaveBeenCalled();
        });

        it.each([
          ['another user signs in', 'u2'],
          ['the user signs out', null],
        ])('resolves null when %s during the request', async (_, after) => {
          (currentUid as jest.Mock).mockReturnValueOnce('u1').mockReturnValue(after);

          expect(await sagas.loadSessionFlags('u1')).toBeNull();
          expect(remote.loadSession).toHaveBeenCalledTimes(1);
        });

        it('resolves the defaults and logs when the token cannot be taken', async () => {
          (currentUid as jest.Mock).mockReturnValue('u1');
          const error = new Error('auth/network-request-failed');
          (getIdToken as jest.Mock).mockRejectedValue(error);

          expect(await sagas.loadSessionFlags('u1')).toEqual(sagas.DEFAULT_SESSION_FLAGS);
          expect(remote.loadSession).not.toHaveBeenCalled();
          expect(logError).toHaveBeenCalledWith('Failed to load the session', error);
        });

        it.each([
          ['a network error', new Error('Failed to fetch')],
          ['the timeout', new DOMException('This operation was aborted', 'AbortError')],
          ['an error answer', new AppApiError('Failed to GET users/me/session: 500', 500, null)],
          ['a malformed answer', new Error('Malformed session answer')],
        ])('resolves the defaults and logs on %s', async (_, error) => {
          (currentUid as jest.Mock).mockReturnValue('u1');
          (remote.loadSession as jest.Mock).mockRejectedValue(error);

          expect(await sagas.loadSessionFlags('u1')).toEqual(sagas.DEFAULT_SESSION_FLAGS);
          expect(logError).toHaveBeenCalledWith('Failed to load the session', error);
        });

        // The kiosk's login record hides the menu with its sign-out
        // (links: false); without it any passer-by could sign the public
        // terminal out: fail closed there.
        it.each([
          ['a network error', new Error('Failed to fetch')],
          ['the timeout', new DOMException('This operation was aborted', 'AbortError')],
          ['an error answer', new AppApiError('Failed to GET users/me/session: 503', 503, null)],
        ])('resolves the defaults without links for the kiosk on %s', async (_, error) => {
          (currentUid as jest.Mock).mockReturnValue('kiosk');
          (remote.loadSession as jest.Mock).mockRejectedValue(error);

          expect(await sagas.loadSessionFlags('kiosk')).toEqual({...sagas.DEFAULT_SESSION_FLAGS, links: false});
          expect(logError).toHaveBeenCalledWith('Failed to load the session', error);
        });

        it('resolves the defaults without links for the kiosk when the token cannot be taken', async () => {
          (currentUid as jest.Mock).mockReturnValue('kiosk');
          (getIdToken as jest.Mock).mockRejectedValue(new Error('auth/network-request-failed'));

          expect(await sagas.loadSessionFlags('kiosk')).toEqual({...sagas.DEFAULT_SESSION_FLAGS, links: false});
        });

        it('keeps the defaults with links for the guest and other logins on a failure', async () => {
          (remote.loadSession as jest.Mock).mockRejectedValue(new Error('Failed to fetch'));

          for (const uid of ['guest', 'u1', 'kiosk-uid']) {
            (currentUid as jest.Mock).mockReturnValue(uid);
            expect(await sagas.loadSessionFlags(uid)).toEqual(sagas.DEFAULT_SESSION_FLAGS);
          }
        });

        it('takes the kiosk flags of the API as they are', async () => {
          (currentUid as jest.Mock).mockReturnValue('kiosk');
          (remote.loadSession as jest.Mock).mockResolvedValue(flagsOf({links: true}));

          expect(await sagas.loadSessionFlags('kiosk')).toEqual(flagsOf({links: true}));
        });

        it('resolves null when the request fails after the user changed', async () => {
          (currentUid as jest.Mock).mockReturnValueOnce('u1').mockReturnValue('u2');
          (remote.loadSession as jest.Mock).mockRejectedValue(new Error('Failed to fetch'));

          expect(await sagas.loadSessionFlags('u1')).toBeNull();
        });
      });

      describe('sendAuthenticationEmail', () => {
        beforeEach(() => {
          global.__CONF__ = {
            aerodrome: { name: 'Test Airport' },
            theme: 'lszt'
          };
          global.__FIREBASE_PROJECT_ID__ = 'test-project';
        });

        it('should call requestSignInCode with email, airportName and themeColor', () => {
          const action = actions.sendAuthenticationEmail('user@example.com', false);
          const generator = sagas.sendAuthenticationEmail(action);

          expect(generator.next().value).toEqual(put(actions.setSubmitting()));
          // next: sets isLocalSignIn in localStorage (synchronous)
          expect(generator.next().value).toEqual(
            call(fbRequestSignInCode, 'user@example.com', 'Test Airport', '#003863', 'de')
          );

          expect(generator.next().value).toEqual(
            put(actions.sendAuthenticationEmailSuccess())
          );

          expectDoneWithoutReturn(generator);
        });

        it('should put sendAuthenticationEmailFailure on exception', () => {
          const action = actions.sendAuthenticationEmail('user@example.com', false);
          const generator = sagas.sendAuthenticationEmail(action);

          expect(generator.next().value).toEqual(put(actions.setSubmitting()));
          // next: sets isLocalSignIn in localStorage (synchronous), then calls requestSignInCode
          expect(generator.next().value).toEqual(
            call(fbRequestSignInCode, 'user@example.com', 'Test Airport', '#003863', 'de')
          );

          const error = new Error('Network error');
          expect(generator.throw(error).value).toEqual(
            put(actions.sendAuthenticationEmailFailure())
          );

          expectDoneWithoutReturn(generator);
        });

        it('should do nothing if email is empty', () => {
          const action = actions.sendAuthenticationEmail('', false);
          const generator = sagas.sendAuthenticationEmail(action);

          expect(generator.next().value).toEqual(put(actions.setSubmitting()));
          expectDoneWithoutReturn(generator);
        });
      });

      describe('doVerifyOtpCode', () => {
        it('should put requestFirebaseAuthentication on success', () => {
          const action = actions.verifyOtpCode('user@example.com', '123456');
          const generator = sagas.doVerifyOtpCode(action);

          expect(generator.next().value).toEqual(put(actions.setSubmitting()));
          expect(generator.next().value).toEqual(
            call(fbVerifyOtpCode, 'user@example.com', '123456')
          );

          const token = 'custom-token-abc';
          expect(generator.next(token).value).toEqual(
            put(actions.requestFirebaseAuthentication(token, actions.otpVerificationFailure()))
          );

          expectDoneWithoutReturn(generator);
        });

        it('should put otpVerificationFailure on exception', () => {
          const action = actions.verifyOtpCode('user@example.com', '000000');
          const generator = sagas.doVerifyOtpCode(action);

          expect(generator.next().value).toEqual(put(actions.setSubmitting()));
          expect(generator.next().value).toEqual(
            call(fbVerifyOtpCode, 'user@example.com', '000000')
          );

          const error = new Error('Invalid or expired code');
          expect(generator.throw(error).value).toEqual(
            put(actions.otpVerificationFailure())
          );

          expectDoneWithoutReturn(generator);
        });
      });

      describe('createFbAuthenticationChannel', () => {
        it('should return a channel when watchAuthState succeeds', () => {
          (watchAuthState as jest.Mock).mockImplementation(() => {});
          const channel = sagas.createFbAuthenticationChannel();
          expect(channel).toBeDefined();
          expect(channel.take).toBeDefined();
          expect(channel.put).toBeDefined();
        });

        it('should return a fallback channel with null when watchAuthState throws', async () => {
          (watchAuthState as jest.Mock).mockImplementation(() => {
            throw new Error('Firebase not initialized');
          });
          const channel = sagas.createFbAuthenticationChannel();
          expect(channel).toBeDefined();
          const value = await channel.take();
          expect(value).toBeNull();
        });
      });

      describe('doUsernamePasswordAuthentication', () => {
        it('should put failure action if exception is thrown', () => {
          const generator = sagas.doUsernamePasswordAuthentication(
            actions.authenticate('myuser', 'mypassword')
          );

          expect(generator.next().value).toEqual(put(actions.setSubmitting()));
          expect(generator.next().value).toEqual(call(loadCredentialsToken, {
            username: 'myuser',
            password: 'mypassword'
          }));

          const error = new Error('network error');
          expect(generator.throw(error).value).toEqual(
            put(actions.usernamePasswordAuthenticationFailure())
          );

          expectDoneWithoutReturn(generator);
        });
      });

      describe('doLoginWithPasskey', () => {
        let setItemSpy: jest.SpyInstance;

        beforeEach(() => {
          setItemSpy = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {});
        });

        afterEach(() => {
          setItemSpy.mockRestore();
        });

        it('converges on requestFirebaseAuthentication like OTP flow', () => {
          const action = actions.loginWithPasskey('user@example.com');
          const generator = sagas.doLoginWithPasskey(action);

          expect(generator.next().value).toEqual(
            call(fbAuthenticateWithPasskey, 'user@example.com')
          );

          const token = 'ct-abc';
          expect(generator.next(token).value).toEqual(
            put(actions.requestFirebaseAuthentication(token, actions.loginWithPasskeyFailure()))
          );

          expectDoneWithoutReturn(generator);
          expect(setItemSpy).toHaveBeenCalledWith('isLocalSignIn', 'true');
        });

        it('supports usernameless (no email) path', () => {
          const action = actions.loginWithPasskey();
          const generator = sagas.doLoginWithPasskey(action);

          expect(generator.next().value).toEqual(
            call(fbAuthenticateWithPasskey, undefined)
          );
        });

        it('puts failure action on exception', () => {
          const action = actions.loginWithPasskey('user@example.com');
          const generator = sagas.doLoginWithPasskey(action);

          expect(generator.next().value).toEqual(
            call(fbAuthenticateWithPasskey, 'user@example.com')
          );

          const error = new Error('verification failed');
          expect(generator.throw(error).value).toEqual(put(actions.loginWithPasskeyFailure()));

          expectDoneWithoutReturn(generator);
        });
      });

      describe('doLoginWithPasskey of an account whose address was never verified', () => {
        let setItemSpy: jest.SpyInstance;

        beforeEach(() => {
          setItemSpy = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {});
        });

        afterEach(() => {
          setItemSpy.mockRestore();
        });

        it('puts the failure that sends the pilot to the e-mail code', () => {
          const generator = sagas.doLoginWithPasskey(actions.loginWithPasskey('user@example.com'));
          generator.next();
          const error = new Error('Email address not verified');
          (isEmailNotVerifiedError as jest.Mock).mockImplementation(e => e === error);
          expect(generator.throw(error).value).toEqual(put(actions.loginWithPasskeyFailure(true)));
          expect(isEmailNotVerifiedError).toHaveBeenCalledWith(error);
          expectDoneWithoutReturn(generator);
          (isEmailNotVerifiedError as jest.Mock).mockReset();
        });
      });

      describe('doConfirmEmailWithCode', () => {
        const PILOT = {uid: 'pilot', email: 'pilot@example.com', emailVerified: false, guest: false, kiosk: false, local: true};

        beforeEach(() => {
          (global as any).__CONF__ = {...(global as any).__CONF__, loginForm: 'email'};
        });

        it('signs out and sends a code to the session\'s own address', () => {
          const generator = sagas.doConfirmEmailWithCode();
          expect(generator.next().value).toEqual(select(sagas.authDataSelector));
          expect(generator.next(PILOT).value).toEqual(call(centralLoginOnly));
          expect(generator.next(false).value).toEqual(fork(sagas.waitForSignOut));
          const task: any = {id: 'sign-out-task'};
          // No silent sign-in through the central login meanwhile: the
          // login page waits for the code
          expect(generator.next(task).value).toEqual(call(turnOffCentralSignIn));
          expect(generator.next().value).toEqual(call(fbUnauth));
          expect(generator.next().value).toEqual(join(task));
          // After the sign-out, which resets the login page
          expect(generator.next().value).toEqual(put(updateEmail('pilot@example.com')));
          expect(generator.next().value).toEqual(
            call(sagas.sendAuthenticationEmail, actions.sendAuthenticationEmail('pilot@example.com', true))
          );
          expectDoneWithoutReturn(generator);
        });

        it('leaves the central login to verify the address where it is the only login', () => {
          const generator = sagas.doConfirmEmailWithCode();
          generator.next();
          generator.next(PILOT);
          expect(generator.next(true).value).toEqual(fork(sagas.waitForSignOut));
          const task: any = {id: 'sign-out-task'};
          expect(generator.next(task).value).toEqual(call(fbUnauth));
          expect(generator.next().value).toEqual(join(task));
          expectDoneWithoutReturn(generator);
        });

        it('stays signed in and logs when the sign-out fails', () => {
          const generator = sagas.doConfirmEmailWithCode();
          generator.next();
          generator.next(PILOT);
          generator.next(false);
          const task: any = {id: 'sign-out-task'};
          generator.next(task);
          generator.next();
          const error = new Error('offline');
          expect(generator.throw(error).value).toEqual(cancel(task));
          expectDoneWithoutReturn(generator);
          expect(logError).toHaveBeenCalledWith('Sign-out to confirm the address failed', error);
        });

        // Never signs out a shared session, a verified one or one where
        // logins are not personal
        it.each([
          ['the guest', {...PILOT, uid: 'guest', guest: true}],
          ['the kiosk', {...PILOT, uid: 'kiosk', kiosk: true}],
          ['a verified session', {...PILOT, emailVerified: true}],
          ['a session without address', {...PILOT, email: null}],
          ['no session', null],
        ])('does nothing for %s', (_name, authData) => {
          const generator = sagas.doConfirmEmailWithCode();
          generator.next();
          expectDoneWithoutReturn(generator, authData);
        });

        it('does nothing where logins are shared', () => {
          (global as any).__CONF__ = {...(global as any).__CONF__, loginForm: 'usernamePassword'};
          const generator = sagas.doConfirmEmailWithCode();
          generator.next();
          expectDoneWithoutReturn(generator, PILOT);
        });

        it('waits for the sign-out event, not a sign-in', () => {
          const generator = sagas.waitForSignOut();
          const effect: any = generator.next().value;
          const pattern = effect.payload.pattern;
          expect(pattern(actions.firebaseAuthenticationEvent(null))).toBe(true);
          expect(pattern(actions.firebaseAuthenticationEvent({uid: 'pilot'}))).toBe(false);
          expect(pattern(actions.logout())).toBe(false);
        });
      });

      describe('doRegisterPasskey', () => {
        it('registers and reloads passkeys on success', () => {
          const generator = sagas.doRegisterPasskey();

          expect(generator.next().value).toEqual(call(fbRegisterPasskey));
          expect(generator.next({ credentialId: 'c', deviceName: 'Mac', createdAt: 1 }).value)
            .toEqual(put(actions.registerPasskeySuccess()));
          expect(generator.next().value).toEqual(put(actions.loadPasskeys()));
          expectDoneWithoutReturn(generator);
        });

        it('puts failure action with message on exception', () => {
          const generator = sagas.doRegisterPasskey();

          expect(generator.next().value).toEqual(call(fbRegisterPasskey));

          const error = new Error('boom');
          expect(generator.throw(error).value).toEqual(
            put(actions.registerPasskeyFailure('boom'))
          );

          expectDoneWithoutReturn(generator);
        });
      });

      describe('doLoadPasskeys', () => {
        beforeEach(() => {
          jest.clearAllMocks();
        });

        it('loads the passkeys of the current user through the API', () => {
          const generator = sagas.doLoadPasskeys();

          expect(generator.next().value).toEqual(select(sagas.authDataSelector));
          expect(generator.next({uid: 'u1', guest: false, kiosk: false}).value).toEqual(call(getIdToken));
          expect(generator.next('id-token').value).toEqual(call(remote.loadPasskeys, 'id-token'));

          const passkeys = [
            {credentialId: 'cid-1', deviceName: 'Laptop', createdAt: 100, lastUsedAt: 200},
            {credentialId: 'cid-2', deviceName: 'Phone', createdAt: null, lastUsedAt: null},
          ];
          expect(generator.next(passkeys).value).toEqual(put(actions.loadPasskeysSuccess(passkeys)));

          expectDoneWithoutReturn(generator);
        });

        it('emits empty list when not authenticated', () => {
          const generator = sagas.doLoadPasskeys();

          expect(generator.next().value).toEqual(select(sagas.authDataSelector));
          expect(generator.next(null).value).toEqual(put(actions.loadPasskeysSuccess([])));

          expectDoneWithoutReturn(generator);
        });

        it('emits empty list without a uid', () => {
          const generator = sagas.doLoadPasskeys();

          expect(generator.next().value).toEqual(select(sagas.authDataSelector));
          expect(generator.next({guest: false}).value).toEqual(put(actions.loadPasskeysSuccess([])));

          expectDoneWithoutReturn(generator);
        });

        it.each([
          ['guest', {uid: 'guest', guest: true, kiosk: false}],
          ['kiosk', {uid: 'kiosk', guest: false, kiosk: true}],
        ])('emits empty list for the %s session without a request', (_, authData) => {
          const generator = sagas.doLoadPasskeys();

          expect(generator.next().value).toEqual(select(sagas.authDataSelector));
          expect(generator.next(authData).value).toEqual(put(actions.loadPasskeysSuccess([])));

          expectDoneWithoutReturn(generator);
          expect(getIdToken).not.toHaveBeenCalled();
          expect(remote.loadPasskeys).not.toHaveBeenCalled();
        });

        it('emits empty list and logs when the request fails', () => {
          const generator = sagas.doLoadPasskeys();

          generator.next();
          generator.next({uid: 'u1', guest: false, kiosk: false});
          expect(generator.next('id-token').value).toEqual(call(remote.loadPasskeys, 'id-token'));

          const error = new AppApiError('Failed to GET users/me/passkeys: 500', 500, null);
          expect(generator.throw(error).value).toEqual(put(actions.loadPasskeysSuccess([])));
          expect(logError).toHaveBeenCalledWith('Failed to load passkeys', error);

          expectDoneWithoutReturn(generator);
        });
      });

      describe('doRemovePasskey', () => {
        it('calls remove and dispatches success', () => {
          const action = actions.removePasskey('cid-1');
          const generator = sagas.doRemovePasskey(action);

          expect(generator.next().value).toEqual(call(fbRemovePasskey, 'cid-1'));
          expect(generator.next().value).toEqual(put(actions.removePasskeySuccess('cid-1')));

          expectDoneWithoutReturn(generator);
        });

        it('dispatches failure with message on exception', () => {
          const action = actions.removePasskey('cid-1');
          const generator = sagas.doRemovePasskey(action);

          expect(generator.next().value).toEqual(call(fbRemovePasskey, 'cid-1'));

          const error = new Error('boom');
          expect(generator.throw(error).value).toEqual(
            put(actions.removePasskeyFailure('cid-1', 'boom'))
          );

          expectDoneWithoutReturn(generator);
        });
      });
    });
  });
});
