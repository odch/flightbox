import {all, call, put, select, take} from 'redux-saga/effects';
import * as actions from './actions';
import * as sagas from './sagas';
import {loadCredentialsToken, loadGuestToken, loadKioskToken} from '../../util/auth';
import {scrubAuthParamsFromUrl} from '../../util/scrubAuthParams';
import {expectDoneWithoutReturn} from '../../../test/sagaUtils';
import firebase, {authenticate as fbAuth, requestSignInCode as fbRequestSignInCode, verifyOtpCode as fbVerifyOtpCode, unauth as fbUnauth, watchAuthState} from '../../util/firebase';
import {
  registerPasskey as fbRegisterPasskey,
  authenticateWithPasskey as fbAuthenticateWithPasskey,
  removePasskey as fbRemovePasskey,
} from '../../util/webauthn';
import {get} from 'firebase/database';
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
  turnOffCentralSignIn
} from '../../util/centralSignIn';

jest.mock('../../util/firebase');
jest.mock('../../util/webauthn');
jest.mock('../../i18n', () => ({
  language: 'de',
}));
jest.mock('firebase/database', () => ({
  get: jest.fn(),
  query: jest.fn(r => r),
  orderByChild: jest.fn(),
  equalTo: jest.fn(),
  limitToFirst: jest.fn(),
}));
jest.mock('../../../theme/lszt', () => ({ colors: { main: '#003863' } }));
jest.mock('../../../theme/lspv', () => ({ colors: { main: '#003863' } }));
jest.mock('../../../theme/lszo', () => ({ colors: { main: '#003863' } }));
jest.mock('../../../theme/lsze', () => ({ colors: { main: '#003863' } }));
jest.mock('../../../theme/lszm', () => ({ colors: { main: '#003863' } }));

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

          expect(generator.next().value).toEqual(all([
            call(sagas.getLoginData, 'myadminuser'),
            call(sagas.loadReadAccess, 'myadminuser', 'admin@example.com', undefined),
          ]));
          expect(generator.next([{
            admin: true,
            links: false
          }, false]).value).toEqual(put(actions.firebaseAuthenticationEvent({
            admin: true,
            readAccess: false,
            links: false,
            hintsDismissable: true,
            movementDetectionVisible: false,
            expiration: 1000,
            token: 'validtoken',
            uid: 'myadminuser',
            email: 'admin@example.com',
            guest: false,
            kiosk: false,
            local: false
          })));

          expectDoneWithoutReturn(generator);
        });

        it.each([
          [true, true],
          ['true', false],
          [undefined, false],
        ])('should put movementDetectionVisible from the login (%p -> %p)', (value, expected) => {
          const generator = sagas.doListenFirebaseAuthentication(actions.firebaseAuthentication({
            uid: 'myadminuser',
            expires: 1,
            token: 'validtoken',
            email: 'admin@example.com'
          }));

          generator.next();
          expect(generator.next([{
            admin: true,
            movementDetectionVisible: value
          }, false]).value).toEqual(put(actions.firebaseAuthenticationEvent({
            admin: true,
            readAccess: false,
            links: true,
            hintsDismissable: true,
            movementDetectionVisible: expected,
            expiration: 1000,
            token: 'validtoken',
            uid: 'myadminuser',
            email: 'admin@example.com',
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

          expect(generator.next().value).toEqual(all([
            call(sagas.getLoginData, 'terminaluser'),
            call(sagas.loadReadAccess, 'terminaluser', 'terminal@example.com', undefined),
          ]));
          expect(generator.next([{
            links: false,
            hintsDismissable: false
          }, false]).value).toEqual(put(actions.firebaseAuthenticationEvent({
            admin: false,
            readAccess: false,
            links: false,
            hintsDismissable: false,
            movementDetectionVisible: false,
            expiration: 1000,
            token: 'validtoken',
            uid: 'terminaluser',
            email: 'terminal@example.com',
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

          expect(generator.next().value).toEqual(all([
            call(sagas.getLoginData, 'testuser'),
            call(sagas.loadReadAccess, 'testuser', 'testuser@example.com', undefined),
          ]));
          expect(generator.next([{
            admin: false
          }, false]).value).toEqual(put(actions.firebaseAuthenticationEvent({
            admin: false,
            readAccess: false,
            links: true,
            hintsDismissable: true,
            movementDetectionVisible: false,
            expiration: 1000,
            token: 'validtoken',
            uid: 'testuser',
            email: 'testuser@example.com',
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

          expect(generator.next().value).toEqual(all([
            call(sagas.getLoginData, 'vieweruser'),
            call(sagas.loadReadAccess, 'vieweruser', 'viewer@example.com', true),
          ]));
          // The former flag under /logins counts no more
          expect(generator.next([{
            admin: false,
            allMovements: true
          }, true]).value).toEqual(put(actions.firebaseAuthenticationEvent({
            admin: false,
            readAccess: true,
            links: true,
            hintsDismissable: true,
            movementDetectionVisible: false,
            expiration: 1000,
            token: 'validtoken',
            uid: 'vieweruser',
            email: 'viewer@example.com',
            guest: false,
            kiosk: false,
            local: false
          })));
          expect(generator.next().value).toEqual(call(rememberSignedInAccount, 'viewer@example.com'));

          expectDoneWithoutReturn(generator);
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
          expect(generator.next([null, false]).value).toEqual(expect.objectContaining({type: 'PUT'}));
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

        it('remembers a personal account with a verified address, not a shared or unverified one', () => {
          const listen = (authData: object) => {
            const generator = sagas.doListenFirebaseAuthentication(actions.firebaseAuthentication({
              expires: 1, token: 'validtoken', ...authData
            }));
            generator.next();
            generator.next([null, false]);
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

      describe('getLoginData', () => {
        it('should resolve with snapshot value if snapshot exists', async () => {
          const mockSnapshot = {
            exists: () => true,
            val: () => ({ admin: true })
          };
          const mockRef = {};
          (firebase as jest.Mock).mockReturnValue(mockRef);
          (get as jest.Mock).mockResolvedValue(mockSnapshot);

          const result = await sagas.getLoginData('uid123');
          expect(result).toEqual({ admin: true });
          expect(firebase).toHaveBeenCalledWith('/logins/uid123');
          expect(get).toHaveBeenCalledWith(mockRef);
        });

        it('should resolve with null if snapshot does not exist', async () => {
          const mockSnapshot = { exists: () => false };
          const mockRef = {};
          (firebase as jest.Mock).mockReturnValue(mockRef);
          (get as jest.Mock).mockResolvedValue(mockSnapshot);

          const result = await sagas.getLoginData('uid123');
          expect(result).toBeNull();
        });

        it('should resolve with null if get rejects', async () => {
          const mockRef = {};
          (firebase as jest.Mock).mockReturnValue(mockRef);
          (get as jest.Mock).mockRejectedValue(new Error('permission denied'));

          const result = await sagas.getLoginData('uid123');
          expect(result).toBeNull();
        });
      });

      describe('loadReadAccess', () => {
        const entry = (value: unknown) => ({ val: () => value });

        beforeEach(() => {
          jest.clearAllMocks();
          global.__CONF__ = { loginForm: 'email' };
          (firebase as jest.Mock).mockImplementation(path => ({ path }));
        });

        it('resolves true for the entry of the verified address, keyed lower-cased', async () => {
          (get as jest.Mock).mockResolvedValue(entry(true));

          expect(await sagas.loadReadAccess('u1', 'Max.Muster@LSPL.ch', true)).toBe(true);
          expect(firebase).toHaveBeenCalledWith('/settings/readAccess/max%2Emuster@lspl%2Ech');
          expect(get).toHaveBeenCalledWith({ path: '/settings/readAccess/max%2Emuster@lspl%2Ech' });
        });

        it('resolves false without an entry, or one that is not true', async () => {
          (get as jest.Mock).mockResolvedValueOnce(entry(null)).mockResolvedValueOnce(entry('true'));

          expect(await sagas.loadReadAccess('u1', 'pilot@example.com', true)).toBe(false);
          expect(await sagas.loadReadAccess('u1', 'pilot@example.com', true)).toBe(false);
        });

        it('resolves false when the rules deny the read', async () => {
          (get as jest.Mock).mockRejectedValue(new Error('permission denied'));

          expect(await sagas.loadReadAccess('u1', 'pilot@example.com', true)).toBe(false);
        });

        it.each([
          ['an address that is not verified', 'u1', 'pilot@example.com', false],
          ['an unknown verification', 'u1', 'pilot@example.com', undefined],
          ['no address', 'u1', null, true],
          ['an empty address', 'u1', '', true],
          ['the guest session', 'guest', 'pilot@example.com', true],
          ['the kiosk session', 'kiosk', 'pilot@example.com', true],
        ])('resolves false without reading for %s', async (_, uid, email, emailVerified) => {
          expect(await sagas.loadReadAccess(uid, email, emailVerified)).toBe(false);
          expect(get).not.toHaveBeenCalled();
        });

        it('resolves false without reading where logins are shared', async () => {
          global.__CONF__ = { loginForm: 'username' };

          expect(await sagas.loadReadAccess('u1', 'pilot@example.com', true)).toBe(false);
          expect(get).not.toHaveBeenCalled();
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
        it('loads credentials for current user', () => {
          const generator = sagas.doLoadPasskeys();

          expect(generator.next().value).toEqual(select(sagas.authDataSelector));

          const authData = { uid: 'u1' };
          const mockRef = {};
          (firebase as jest.Mock).mockReturnValue(mockRef);

          expect(generator.next(authData).value).toEqual(call(get as any, mockRef));
          expect(firebase).toHaveBeenCalledWith('/webauthnCredentials/u1');

          const snapshot = {
            exists: () => true,
            val: () => ({
              'cid-1': { deviceName: 'Laptop', createdAt: 100, lastUsedAt: 200 },
              'cid-2': { deviceName: 'Phone', createdAt: 300, lastUsedAt: null },
            }),
          };
          expect(generator.next(snapshot).value).toEqual(put(actions.loadPasskeysSuccess([
            { credentialId: 'cid-1', deviceName: 'Laptop', createdAt: 100, lastUsedAt: 200 },
            { credentialId: 'cid-2', deviceName: 'Phone', createdAt: 300, lastUsedAt: null },
          ])));

          expectDoneWithoutReturn(generator);
        });

        it('emits empty list when not authenticated', () => {
          const generator = sagas.doLoadPasskeys();

          expect(generator.next().value).toEqual(select(sagas.authDataSelector));
          expect(generator.next(null).value).toEqual(put(actions.loadPasskeysSuccess([])));

          expectDoneWithoutReturn(generator);
        });

        it('emits empty list when snapshot has no children', () => {
          const generator = sagas.doLoadPasskeys();

          expect(generator.next().value).toEqual(select(sagas.authDataSelector));

          const authData = { uid: 'u1' };
          const mockRef = {};
          (firebase as jest.Mock).mockReturnValue(mockRef);

          expect(generator.next(authData).value).toEqual(call(get as any, mockRef));

          const snapshot = { exists: () => false, val: () => null };
          expect(generator.next(snapshot).value).toEqual(put(actions.loadPasskeysSuccess([])));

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
