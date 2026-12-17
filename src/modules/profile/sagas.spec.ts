import {all, call, put, select, take, takeEvery} from 'redux-saga/effects';
import {channel} from 'redux-saga';
import * as actions from './actions';
import * as sagas from './sagas';
import * as remote from './remote';
import {migrateProfile} from './migration';
import {FIREBASE_AUTHENTICATION_EVENT} from '../auth';
import {isLinkTokenFor, takeCentralProfileToken, takeOverCentralProfile} from '../../util/centralSignIn';
import {currentUid, getIdToken} from '../../util/firebase';
import {error as logError} from '../../util/log';

jest.mock('./remote');
jest.mock('../../util/firebase', () => ({getIdToken: jest.fn(), currentUid: jest.fn()}));
jest.mock('../../util/log', () => ({error: jest.fn()}));

const mockChangeLanguage = jest.fn();
jest.mock('../../i18n', () => ({
  language: 'de',
  changeLanguage: (...args: any[]) => mockChangeLanguage(...args),
}));

// Each profile the sagas put is labelled with the account of the session
// it was loaded for (the reducer ignores one of another account), so the
// PROFILE_LOADED expectations below carry PILOT_AUTH.uid.
const PILOT_AUTH = {uid: 'user-123', guest: false, kiosk: false};
const GUEST_AUTH = {uid: 'guest', guest: true, kiosk: false};
const KIOSK_AUTH = {uid: 'kiosk', guest: false, kiosk: true};

const C172 = {immatriculation: 'HBABC', aircraftType: 'C172', mtow: 1100, aircraftCategory: 'Flugzeug'};
const PA28 = {immatriculation: 'HBNEW', aircraftType: 'PA28', mtow: 1100, aircraftCategory: 'Flugzeug'};

// Runs a saga to its end: SELECT effects get `selected(effect)`, every other
// effect undefined. Answers the effects it yielded.
const effectsOf = (generator: Generator<any, any, any>, selected: (effect: any) => unknown) => {
  const effects: any[] = [];
  let next = generator.next();
  for (let step = 0; !next.done && step < 50; step++) {
    effects.push(next.value);
    next = generator.next(next.value && next.value.type === 'SELECT' ? selected(next.value) : undefined);
  }
  expect(next.done).toBe(true);
  return effects;
};

// Whether the effects hold a request: a token or a call of the remote
const requestsOf = (effects: any[]) => effects.filter(effect => effect && effect.type === 'CALL'
  && (effect.payload.fn === getIdToken || Object.values(remote).includes(effect.payload.fn)));
const putsOf = (effects: any[]) => effects.filter(effect => effect && effect.type === 'PUT');

describe('modules', () => {
  describe('profile', () => {
    describe('sagas', () => {
      beforeEach(() => {
        jest.clearAllMocks();
      });

      describe('loadProfile', () => {
        it('should load the profile through the API and put profileLoaded', () => {
          const generator = sagas.loadProfile();

          expect(generator.next().value).toEqual(select(sagas.authSelector));
          expect(generator.next(PILOT_AUTH).value).toEqual(call(getIdToken));
          expect(generator.next('id-token').value).toEqual(call(remote.load, 'id-token'));

          const answer = {firstname: 'Hans', lastname: 'Meier'};
          const migratedProfile = {...answer, aircrafts: []};
          expect(generator.next(answer).value).toEqual(put(actions.profileLoaded(migratedProfile, PILOT_AUTH.uid)));

          expect(generator.next().value)
            .toEqual(call(sagas.recordPrivacyPolicyAcceptance, PILOT_AUTH, migratedProfile));

          expect(generator.next().done).toEqual(true);
        });

        it('should apply language from profile when it differs from current', () => {
          const generator = sagas.loadProfile();

          expect(generator.next().value).toEqual(select(sagas.authSelector));
          expect(generator.next(PILOT_AUTH).value).toEqual(call(getIdToken));
          expect(generator.next('id-token').value).toEqual(call(remote.load, 'id-token'));

          const answer = {firstname: 'Hans', language: 'en'};
          const migratedProfile = {...answer, aircrafts: []};
          expect(generator.next(answer).value).toEqual(put(actions.profileLoaded(migratedProfile, PILOT_AUTH.uid)));

          // Next step should call recordPrivacyPolicyAcceptance (changeLanguage is called inline)
          expect(generator.next().value)
            .toEqual(call(sagas.recordPrivacyPolicyAcceptance, PILOT_AUTH, migratedProfile));

          expect(generator.next().done).toEqual(true);
          expect(mockChangeLanguage).toHaveBeenCalledWith('en');
        });

        it('should put profileLoaded with an empty list for an empty profile', () => {
          const generator = sagas.loadProfile();

          generator.next();
          generator.next(PILOT_AUTH);
          expect(generator.next('id-token').value).toEqual(call(remote.load, 'id-token'));

          const emptyProfile = {aircrafts: []};
          expect(generator.next({}).value).toEqual(put(actions.profileLoaded(emptyProfile, PILOT_AUTH.uid)));
          expect(generator.next().value)
            .toEqual(call(sagas.recordPrivacyPolicyAcceptance, PILOT_AUTH, emptyProfile));
          expect(generator.next().done).toEqual(true);
        });

        it.each([
          ['guest', GUEST_AUTH],
          ['kiosk', KIOSK_AUTH],
          ['no session', null],
        ])('should neither request nor put for %s', (_, auth) => {
          const generator = sagas.loadProfile();

          expect(generator.next().value).toEqual(select(sagas.authSelector));
          expect(generator.next(auth).done).toEqual(true);
        });

        it('should handle error silently', () => {
          const generator = sagas.loadProfile();

          expect(generator.next().value).toEqual(select(sagas.authSelector));

          const error = new Error('Load error');
          expect(generator.throw(error).done).toEqual(true);
        });

        it('should handle a failed request silently, without a put', () => {
          const generator = sagas.loadProfile();

          generator.next();
          generator.next(PILOT_AUTH);
          expect(generator.next('id-token').value).toEqual(call(remote.load, 'id-token'));

          expect(generator.throw(new Error('Failed to GET users/me/profile: 500')).done).toEqual(true);
        });

        // The server migrates on write; the client shows a legacy
        // answer as a list and writes nothing.
        it('should show a legacy answer as a list without a write', () => {
          const generator = sagas.loadProfile();

          generator.next();
          generator.next(PILOT_AUTH);
          generator.next('id-token');

          const answer = {
            firstname: 'Hans',
            immatriculation: 'HBABC',
            aircraftType: 'C172',
            mtow: 1100,
            aircraftCategory: 'Flugzeug',
          };
          const migratedProfile = {firstname: 'Hans', aircrafts: [C172]};
          expect(generator.next(answer).value).toEqual(put(actions.profileLoaded(migratedProfile, PILOT_AUTH.uid)));
          expect(generator.next().value)
            .toEqual(call(sagas.recordPrivacyPolicyAcceptance, PILOT_AUTH, migratedProfile));
          expect(generator.next().done).toEqual(true);
        });

        it('should put a list as it is', () => {
          const generator = sagas.loadProfile();

          generator.next();
          generator.next(PILOT_AUTH);
          generator.next('id-token');

          const answer = {firstname: 'Hans', aircrafts: [C172]};
          expect(generator.next(answer).value).toEqual(put(actions.profileLoaded(answer, PILOT_AUTH.uid)));
        });
      });

      describe('recordPrivacyPolicyAcceptance', () => {
        it('should record the acceptance when not already set and URL is configured', () => {
          const profile = {firstname: 'Hans'};
          const generator = sagas.recordPrivacyPolicyAcceptance(PILOT_AUTH, profile);

          expect(generator.next().value).toEqual(select(sagas.privacyPolicyUrlSelector));
          expect(generator.next('https://example.com/privacy').value).toEqual(call(getIdToken));
          expect(generator.next('id-token').value).toEqual(call(remote.acceptPrivacyPolicy, 'id-token'));

          expect(generator.next({firstname: 'Hans', privacyPolicyAcceptedAt: '2026-12-16T09:30:00.000Z'}).done)
            .toEqual(true);
        });

        it('should not record when privacyPolicyUrl is not configured', () => {
          const generator = sagas.recordPrivacyPolicyAcceptance(PILOT_AUTH, {firstname: 'Hans'});

          expect(generator.next().value).toEqual(select(sagas.privacyPolicyUrlSelector));

          expect(generator.next(null).done).toEqual(true);
        });

        it('should not record when privacyPolicyAcceptedAt already exists', () => {
          const profile = {firstname: 'Hans', privacyPolicyAcceptedAt: '2026-01-01T00:00:00.000Z'};
          const generator = sagas.recordPrivacyPolicyAcceptance(PILOT_AUTH, profile);

          expect(generator.next().value).toEqual(select(sagas.privacyPolicyUrlSelector));

          expect(generator.next('https://example.com/privacy').done).toEqual(true);
        });

        it('should not record for guest users', () => {
          const generator = sagas.recordPrivacyPolicyAcceptance(GUEST_AUTH, {});

          expect(generator.next().done).toEqual(true);
        });

        it('should not record for kiosk users', () => {
          const generator = sagas.recordPrivacyPolicyAcceptance(KIOSK_AUTH, {});

          expect(generator.next().done).toEqual(true);
        });

        // Its login page asks nothing: the pilot accepts the login's policy there.
        it('should not record where the central login is the only one', () => {
          (global as any).__CONF__ = { centralLoginOnly: true };
          (global as any).__CENTRAL_SIGN_IN__ = {
            issuer: 'https://login.example.ch',
            jwksUri: 'https://login.example.ch/oidc/jwks',
            clientId: 'flightbox-web-lsxy-test',
            redirectUri: 'https://lsxy-test.web.app/central-sign-in',
          };
          try {
            const generator = sagas.recordPrivacyPolicyAcceptance(PILOT_AUTH, { firstname: 'Hans' });

            expect(generator.next().done).toEqual(true);
          } finally {
            delete (global as any).__CONF__;
            delete (global as any).__CENTRAL_SIGN_IN__;
          }
        });

        it('should let a failure through to loadProfile', () => {
          const generator = sagas.recordPrivacyPolicyAcceptance(PILOT_AUTH, {firstname: 'Hans'});

          generator.next();
          generator.next('https://example.com/privacy');
          generator.next('id-token');
          expect(() => generator.throw(new Error('Failed to POST: 500'))).toThrow('Failed to POST: 500');
        });
      });

      describe('saveLanguage', () => {
        it('should save the language through the API for regular users, without a put', () => {
          const generator = sagas.saveLanguage(actions.saveLanguage('en'));

          expect(generator.next().value).toEqual(select(sagas.authSelector));
          expect(generator.next(PILOT_AUTH).value).toEqual(call(getIdToken));
          expect(generator.next('id-token').value).toEqual(call(remote.save, 'id-token', {language: 'en'}));

          expect(generator.next({language: 'en', aircrafts: []}).done).toEqual(true);
        });

        it.each([
          ['guest', GUEST_AUTH],
          ['kiosk', KIOSK_AUTH],
          ['no session', null],
        ])('should not save for %s', (_, auth) => {
          const generator = sagas.saveLanguage(actions.saveLanguage('en'));

          expect(generator.next().value).toEqual(select(sagas.authSelector));
          expect(generator.next(auth).done).toEqual(true);
        });

        it('should handle a failure silently', () => {
          const generator = sagas.saveLanguage(actions.saveLanguage('en'));

          generator.next();
          generator.next(PILOT_AUTH);
          generator.next('id-token');
          expect(generator.throw(new Error('Failed to PATCH: 500')).done).toEqual(true);
        });
      });

      describe('takeOverLinkedProfile', () => {
        const PILOT = {uid: 'user-123', email: 'pilot@example.com', guest: false, kiosk: false};
        // A profile token for the pilot (payload {email, email_verified}).
        const tokenFor = (email: string) =>
          `e30.${Buffer.from(JSON.stringify({email, email_verified: true})).toString('base64url')}.c2ln`;

        it('takes the pilot app\'s profile over with the link\'s token', () => {
          const token = tokenFor('Pilot@Example.com');
          expect(isLinkTokenFor(token, PILOT.email)).toBe(true);
          const generator = sagas.takeOverLinkedProfile(PILOT);
          expect(generator.next().value).toEqual(call(takeCentralProfileToken));
          expect(generator.next(token).value).toEqual(call(getIdToken));
          expect(generator.next('id-token').value).toEqual(call(takeOverCentralProfile, 'id-token', token));
          expect(generator.next(true).done).toBe(true);
        });

        it('does nothing without a token, or with one for another account', () => {
          const none = sagas.takeOverLinkedProfile(PILOT);
          none.next();
          expect(none.next(null).done).toBe(true);

          const other = sagas.takeOverLinkedProfile(PILOT);
          other.next();
          expect(other.next(tokenFor('other@example.com')).done).toBe(true);
        });

        it('only logs a failure', () => {
          const generator = sagas.takeOverLinkedProfile(PILOT);
          generator.next();
          generator.next(tokenFor('pilot@example.com'));
          generator.next('id-token');
          expect(generator.throw(new Error('Profile take-over answered 403')).done).toBe(true);
        });
      });

      describe('onAuthentication', () => {
        it('loads the profile for a personal login once the link\'s profile is taken over', () => {
          const action = {
            payload: { authData: { uid: 'user-123', guest: false, kiosk: false } }
          };
          const generator = sagas.onAuthentication(action);

          expect(generator.next().value).toEqual(call(sagas.takeOverLinkedProfile, action.payload.authData));
          expect(generator.next().value).toEqual(call(sagas.loadProfile));
          expect(generator.next().done).toEqual(true);
        });

        it('should not call loadProfile for guest users', () => {
          const action = {
            payload: { authData: { uid: 'guest', guest: true, kiosk: false } }
          };
          const generator = sagas.onAuthentication(action);

          expect(generator.next().done).toEqual(true);
        });

        it('should not call loadProfile for kiosk users', () => {
          const action = {
            payload: { authData: { uid: 'kiosk', guest: false, kiosk: true } }
          };
          const generator = sagas.onAuthentication(action);

          expect(generator.next().done).toEqual(true);
        });

        it('should not call loadProfile when authData is null (logout)', () => {
          const action = {
            payload: { authData: null }
          };
          const generator = sagas.onAuthentication(action);

          expect(generator.next().done).toEqual(true);
        });
      });

      describe('saveProfile', () => {
        it('should save the profile through the API and put the answer', () => {
          const values = {
            memberNr: 'M123',
            email: 'hans@example.com',
            firstname: 'Hans',
            lastname: 'Meier',
            phone: '+41791234567',
          };
          const generator = sagas.saveProfile(actions.saveProfile(values));

          expect(generator.next().value).toEqual(select(sagas.authSelector));
          expect(generator.next(PILOT_AUTH).value).toEqual(call(getIdToken));
          expect(generator.next('id-token').value).toEqual(call(remote.save, 'id-token', values));

          const answer = {...values, language: 'de'};
          expect(generator.next(answer).value).toEqual(put(actions.profileLoaded({...answer, aircrafts: []}, PILOT_AUTH.uid)));
          expect(generator.next().value).toEqual(put(actions.saveProfileSuccess()));

          expect(generator.next().done).toEqual(true);
        });

        it('should send empty values as null using str()', () => {
          const values = {
            memberNr: '',
            email: null,
            firstname: 'Hans',
            lastname: 'Meier',
            phone: '   ',
            language: 'en',
          };
          const generator = sagas.saveProfile(actions.saveProfile(values));

          generator.next();
          expect(generator.next(PILOT_AUTH).value).toEqual(call(getIdToken));
          expect(generator.next('id-token').value).toEqual(call(remote.save, 'id-token', {
            memberNr: null,
            email: null,
            firstname: 'Hans',
            lastname: 'Meier',
            phone: null,
          }));

          const answer = {firstname: 'Hans', lastname: 'Meier', aircrafts: [C172]};
          expect(generator.next(answer).value).toEqual(put(actions.profileLoaded(answer, PILOT_AUTH.uid)));
          expect(generator.next().value).toEqual(put(actions.saveProfileSuccess()));
          expect(generator.next().done).toEqual(true);
        });

        it.each([
          ['a guest', GUEST_AUTH],
          ['a kiosk user', KIOSK_AUTH],
          ['nobody signed in', null],
        ])('should put saveProfileFailure without a request for %s', (_, auth) => {
          const generator = sagas.saveProfile(actions.saveProfile({memberNr: 'M123'}));

          expect(generator.next().value).toEqual(select(sagas.authSelector));
          expect(generator.next(auth).value).toEqual(put(actions.saveProfileFailure()));

          expect(generator.next().done).toEqual(true);
        });

        it('should put saveProfileFailure on error', () => {
          const generator = sagas.saveProfile(actions.saveProfile({memberNr: 'M123'}));

          expect(generator.next().value).toEqual(select(sagas.authSelector));

          const error = new Error('Save error');
          expect(generator.throw(error).value).toEqual(put(actions.saveProfileFailure()));

          expect(generator.next().done).toEqual(true);
        });

        it('should put saveProfileFailure when the API refuses', () => {
          const generator = sagas.saveProfile(actions.saveProfile({email: 'a@b'}));

          generator.next();
          generator.next(PILOT_AUTH);
          generator.next('id-token');
          expect(generator.throw(new Error('Failed to PATCH users/me/profile: 400')).value)
            .toEqual(put(actions.saveProfileFailure()));
          expect(generator.next().done).toEqual(true);
        });
      });
    });

    describe('addAircraftSaga', () => {
      it('should add the aircraft through the API and put the answer', () => {
        const generator = sagas.addAircraftSaga(actions.addAircraft(PA28));

        expect(generator.next().value).toEqual(select(sagas.authSelector));
        expect(generator.next(PILOT_AUTH).value).toEqual(call(getIdToken));
        expect(generator.next('id-token').value).toEqual(call(remote.addAircraft, 'id-token', PA28));

        const answer = {firstname: 'Hans', aircrafts: [C172, PA28]};
        expect(generator.next(answer).value).toEqual(put(actions.profileLoaded(answer, PILOT_AUTH.uid)));
        expect(generator.next().done).toEqual(true);
      });

      // The server skips a registration that is listed already (and
      // sorts); the client sends it and shows the answer.
      it('should send a listed registration too and put the answer', () => {
        const duplicate = {...C172, aircraftType: 'PA28'};
        const generator = sagas.addAircraftSaga(actions.addAircraft(duplicate));

        generator.next();
        generator.next(PILOT_AUTH);
        expect(generator.next('id-token').value).toEqual(call(remote.addAircraft, 'id-token', duplicate));

        const answer = {aircrafts: [C172]};
        expect(generator.next(answer).value).toEqual(put(actions.profileLoaded(answer, PILOT_AUTH.uid)));
        expect(generator.next().done).toEqual(true);
      });

      it.each([
        ['guest', GUEST_AUTH],
        ['kiosk', KIOSK_AUTH],
        ['no session', null],
      ])('should not send for %s', (_, auth) => {
        const effects = effectsOf(sagas.addAircraftSaga(actions.addAircraft(PA28)), () => auth);

        expect(requestsOf(effects)).toEqual([]);
        expect(putsOf(effects)).toEqual([]);
      });

      it('should handle a failure silently', () => {
        const generator = sagas.addAircraftSaga(actions.addAircraft(PA28));

        generator.next();
        generator.next(PILOT_AUTH);
        generator.next('id-token');
        expect(generator.throw(new Error('Failed to POST: 409')).done).toEqual(true);
      });
    });

    describe('updateAircraftSaga', () => {
      const updated = {immatriculation: 'HBABC', aircraftType: 'C182', mtow: 1400, aircraftCategory: 'Flugzeug'};

      it('should send the registration it is given and put the answer', () => {
        const action = actions.updateAircraft(0, updated);
        const generator = sagas.updateAircraftSaga(action, 'HBABC');

        expect(generator.next().value).toEqual(select(sagas.authSelector));
        expect(generator.next(PILOT_AUTH).value).toEqual(call(getIdToken));
        expect(generator.next('id-token').value)
          .toEqual(call(remote.updateAircraft, 'id-token', 'HBABC', updated));

        const answer = {aircrafts: [updated, PA28]};
        expect(generator.next(answer).value).toEqual(put(actions.profileLoaded(answer, PILOT_AUTH.uid)));
        expect(generator.next().done).toEqual(true);
      });

      it('should send nothing for an index without a registration', () => {
        const effects = effectsOf(sagas.updateAircraftSaga(actions.updateAircraft(7, updated), null), () => PILOT_AUTH);

        expect(requestsOf(effects)).toEqual([]);
        expect(putsOf(effects)).toEqual([]);
      });

      it.each([
        ['guest', GUEST_AUTH],
        ['kiosk', KIOSK_AUTH],
      ])('should not send for %s', (_, auth) => {
        const effects = effectsOf(sagas.updateAircraftSaga(actions.updateAircraft(0, updated), 'HBABC'), () => auth);

        expect(requestsOf(effects)).toEqual([]);
        expect(putsOf(effects)).toEqual([]);
      });

      it('should handle a failure silently', () => {
        const generator = sagas.updateAircraftSaga(actions.updateAircraft(0, updated), 'HBABC');

        generator.next();
        generator.next(PILOT_AUTH);
        generator.next('id-token');
        expect(generator.throw(new Error('Failed to PUT: 404')).done).toEqual(true);
      });
    });

    describe('removeAircraftSaga', () => {
      it('should send the registration it is given and put the answer', () => {
        const generator = sagas.removeAircraftSaga(actions.removeAircraft(1), 'HBNEW');

        expect(generator.next().value).toEqual(select(sagas.authSelector));
        expect(generator.next(PILOT_AUTH).value).toEqual(call(getIdToken));
        expect(generator.next('id-token').value).toEqual(call(remote.removeAircraft, 'id-token', 'HBNEW'));

        const answer = {firstname: 'Hans', aircrafts: [C172]};
        expect(generator.next(answer).value).toEqual(put(actions.profileLoaded(answer, PILOT_AUTH.uid)));
        expect(generator.next().done).toEqual(true);
      });

      it('should put an empty list when the last aircraft is gone', () => {
        const generator = sagas.removeAircraftSaga(actions.removeAircraft(0), 'HBABC');

        generator.next();
        generator.next(PILOT_AUTH);
        generator.next('id-token');
        const answer = {firstname: 'Hans'};
        expect(generator.next(answer).value).toEqual(put(actions.profileLoaded(migrateProfile(answer).profile, PILOT_AUTH.uid)));
        expect(migrateProfile(answer).profile).toEqual({firstname: 'Hans', aircrafts: []});
      });

      it('should send nothing for an index without a registration', () => {
        const effects = effectsOf(sagas.removeAircraftSaga(actions.removeAircraft(5), null), () => PILOT_AUTH);

        expect(requestsOf(effects)).toEqual([]);
        expect(putsOf(effects)).toEqual([]);
      });

      it.each([
        ['guest', GUEST_AUTH],
        ['kiosk', KIOSK_AUTH],
      ])('should not send for %s', (_, auth) => {
        const effects = effectsOf(sagas.removeAircraftSaga(actions.removeAircraft(0), 'HBABC'), () => auth);

        expect(requestsOf(effects)).toEqual([]);
        expect(putsOf(effects)).toEqual([]);
      });
    });

    describe('profileSelector', () => {
      it('selects the profile the page shows', () => {
        const profile = {firstname: 'Hans', aircrafts: [C172]};

        expect(sagas.profileSelector({profile: {profile, saving: false}})).toBe(profile);
      });
    });

    describe('registrationAt', () => {
      const registrationAt = (index: number, profile: unknown) => {
        const generator = sagas.registrationAt(index);
        expect(generator.next().value).toEqual(select(sagas.profileSelector));
        const next = generator.next(profile);
        expect(next.done).toBe(true);
        return next.value;
      };

      it('answers the registration of an index of the list that is shown', () => {
        const profile = {aircrafts: [C172, PA28]};

        expect(registrationAt(0, profile)).toBe('HBABC');
        expect(registrationAt(1, profile)).toBe('HBNEW');
      });

      it('takes a list with gaps in its order', () => {
        expect(registrationAt(1, {aircrafts: {0: C172, 3: PA28}})).toBe('HBNEW');
      });

      it.each([
        ['an index out of range', 2, {aircrafts: [C172, PA28]}],
        ['no profile', 0, undefined],
        ['a profile of null', 0, null],
        ['a profile without aircraft', 0, {firstname: 'Hans'}],
        ['an entry without registration', 0, {aircrafts: [{aircraftType: 'C172'}]}],
        ['an empty registration', 0, {aircrafts: [{immatriculation: ''}]}],
        ['a registration that is no string', 0, {aircrafts: [{immatriculation: 42}]}],
      ])('answers null for %s', (_, index, profile) => {
        expect(registrationAt(index, profile)).toBeNull();
      });
    });

    describe('request queue', () => {
      beforeEach(() => {
        jest.clearAllMocks();
      });

      it('queues a write with the registration of its index, resolved at dispatch', () => {
        const queue = channel<any>();
        const action = actions.removeAircraft(2);
        const generator = sagas.queueProfileRequest(queue, action);

        expect(generator.next().value).toEqual(select(sagas.authSelector));
        expect(generator.next(PILOT_AUTH).value).toEqual(call(sagas.registrationAt, 2));
        expect(generator.next('HBC').value)
          .toEqual(put(queue, {action, immatriculation: 'HBC', uid: 'user-123'}));
        expect(generator.next().done).toBe(true);
      });

      it('resolves the index of an update too', () => {
        const queue = channel<any>();
        const action = actions.updateAircraft(0, C172);
        const generator = sagas.queueProfileRequest(queue, action);

        expect(generator.next().value).toEqual(select(sagas.authSelector));
        expect(generator.next(PILOT_AUTH).value).toEqual(call(sagas.registrationAt, 0));
        expect(generator.next('HBABC').value)
          .toEqual(put(queue, {action, immatriculation: 'HBABC', uid: 'user-123'}));
      });

      // The account whose data the page shows goes with the request, not
      // the Firebase user of the moment (it can be another one already
      // while the new session's flags load)
      it.each([
        ['no session', null, null],
        ['a session without uid', {guest: false, kiosk: false}, null],
        ['the guest', GUEST_AUTH, 'guest'],
      ])('queues a request of %s with the uid of the page', (_, auth, uid) => {
        const queue = channel<any>();
        const action = actions.saveLanguage('en');
        const generator = sagas.queueProfileRequest(queue, action);

        expect(generator.next().value).toEqual(select(sagas.authSelector));
        expect(generator.next(auth).value).toEqual(put(queue, {action, immatriculation: null, uid}));
        expect(currentUid).not.toHaveBeenCalled();
      });

      it.each([
        ['load', actions.loadProfile()],
        ['save', actions.saveProfile({firstname: 'Hans'})],
        ['language', actions.saveLanguage('en')],
        ['add', actions.addAircraft(PA28)],
      ])('queues a %s request without a registration', (_, action) => {
        const queue = channel<any>();
        const generator = sagas.queueProfileRequest(queue, action);

        expect(generator.next().value).toEqual(select(sagas.authSelector));
        expect(generator.next(PILOT_AUTH).value)
          .toEqual(put(queue, {action, immatriculation: null, uid: 'user-123'}));
        expect(generator.next().done).toBe(true);
      });

      it.each([
        [actions.loadProfile(), null, sagas.loadProfile],
        [actions.saveProfile({firstname: 'Hans'}), null, sagas.saveProfile],
        [actions.saveLanguage('en'), null, sagas.saveLanguage],
        [actions.addAircraft(PA28), null, sagas.addAircraftSaga],
        [actions.updateAircraft(0, C172), 'HBABC', sagas.updateAircraftSaga],
        [actions.removeAircraft(1), 'HBNEW', sagas.removeAircraftSaga],
      ])('runs %p one at a time with its handler', (action, immatriculation, handler) => {
        const queue = channel<any>();
        const generator = sagas.runProfileRequests(queue);

        expect(generator.next().value).toEqual(take(queue));
        const run = handler as (...args: any[]) => any;
        expect(generator.next({action, immatriculation, uid: 'user-123'}).value).toEqual(call(currentUid));
        expect(generator.next('user-123').value).toEqual(select(sagas.authSelector));
        expect(generator.next(PILOT_AUTH).value).toEqual(call(run, action, immatriculation));
        expect(generator.next().value).toEqual(take(queue));
      });

      // Firebase shares the sign-in across the tabs, so another account
      // can be signed in when a queued request runs; its token would carry
      // the request (e.g. one's name and phone) into the other's profile.
      it.each([
        ['another account', 'user-B'],
        ['nobody', null],
      ])('drops a request when %s is signed in when it runs, logged by its type only', (_, signedIn) => {
        const queue = channel<any>();
        const generator = sagas.runProfileRequests(queue);
        const action = actions.saveProfile({firstname: 'Hans', phone: '079 123 45 67'});

        generator.next();
        expect(generator.next({action, immatriculation: null, uid: 'user-123'}).value).toEqual(call(currentUid));
        expect(generator.next(signedIn).value).toEqual(select(sagas.authSelector));
        // The page that saved still shows the account (the new session's
        // flags are loading): its save ends, so the form is not stuck in
        // 'saving'
        expect(generator.next(PILOT_AUTH).value).toEqual(put(actions.saveProfileFailure()));
        expect(generator.next().value).toEqual(take(queue));
        expect(logError).toHaveBeenCalledWith(
          'Profile request dropped: the signed-in account changed', actions.SAVE_PROFILE);
        expect(JSON.stringify((logError as jest.Mock).mock.calls)).not.toMatch(/Hans|079|user-/);
      });

      it.each([
        ['load', actions.loadProfile()],
        ['language', actions.saveLanguage('en')],
        ['add', actions.addAircraft(PA28)],
        ['remove', actions.removeAircraft(0)],
      ])('drops a %s request without a put', (_, action) => {
        const queue = channel<any>();
        const generator = sagas.runProfileRequests(queue);

        generator.next();
        generator.next({action, immatriculation: null, uid: 'user-123'});
        expect(generator.next('user-B').value).toEqual(select(sagas.authSelector));
        expect(generator.next(PILOT_AUTH).value).toEqual(take(queue));
        expect(logError).toHaveBeenCalledWith('Profile request dropped: the signed-in account changed', action.type);
      });

      // Once the page shows another account (or none), the reducer has
      // dropped the profile and the saving state of the one that made the
      // request; that page is gone. A put of saveProfileFailure would end
      // the saving state of a save of the account shown now.
      it.each([
        ['another account', 'user-B', {uid: 'user-B', guest: false, kiosk: false}],
        ['no session', null, null],
        // Firebase is back at the request's account, the page not yet
        ['another account while the request\'s is signed in again', 'user-123', {uid: 'user-B', guest: false, kiosk: false}],
      ])('drops a save without a put once the page shows %s', (_, signedIn, shown) => {
        const queue = channel<any>();
        const generator = sagas.runProfileRequests(queue);
        const action = actions.saveProfile({firstname: 'Hans'});

        generator.next();
        generator.next({action, immatriculation: null, uid: 'user-123'});
        expect(generator.next(signedIn).value).toEqual(select(sagas.authSelector));
        expect(generator.next(shown).value).toEqual(take(queue));
        expect(logError).toHaveBeenCalledWith(
          'Profile request dropped: the signed-in account changed', actions.SAVE_PROFILE);
      });

      it('drops a request of a page without session once somebody is signed in', () => {
        const queue = channel<any>();
        const generator = sagas.runProfileRequests(queue);
        const action = actions.removeAircraft(0);

        generator.next();
        generator.next({action, immatriculation: 'HBABC', uid: null});
        expect(generator.next('user-B').value).toEqual(select(sagas.authSelector));
        expect(generator.next(null).value).toEqual(take(queue));
        expect(logError).toHaveBeenCalledWith(
          'Profile request dropped: the signed-in account changed', actions.REMOVE_PROFILE_AIRCRAFT);
      });

      it('runs a request of no session while there is none (the handler skips it)', () => {
        const queue = channel<any>();
        const generator = sagas.runProfileRequests(queue);
        const action = actions.saveLanguage('en');

        generator.next();
        generator.next({action, immatriculation: null, uid: null});
        expect(generator.next(null).value).toEqual(select(sagas.authSelector));
        const run = sagas.saveLanguage as (...args: any[]) => any;
        expect(generator.next(null).value).toEqual(call(run, action, null));
      });

      it('logs a failed request and takes the next one', () => {
        const queue = channel<any>();
        const generator = sagas.runProfileRequests(queue);

        generator.next();
        generator.next({action: actions.addAircraft(PA28), immatriculation: null, uid: 'user-123'});
        generator.next('user-123');
        generator.next(PILOT_AUTH);
        const error = new Error('boom');
        expect(generator.throw(error).value).toEqual(take(queue));
        expect(logError).toHaveBeenCalledWith('Profile request failed', error);
      });

      it('queues the profile requests and keeps the sign-in load outside the queue', () => {
        const generator = sagas.default();

        expect(generator.next().value).toEqual(call(channel));
        const queue = channel<any>();
        expect(generator.next(queue).value).toEqual(all([
          takeEvery([
            actions.LOAD_PROFILE,
            actions.SAVE_PROFILE,
            actions.SAVE_LANGUAGE,
            actions.ADD_PROFILE_AIRCRAFT,
            actions.UPDATE_PROFILE_AIRCRAFT,
            actions.REMOVE_PROFILE_AIRCRAFT,
          ], sagas.queueProfileRequest, queue),
          call(sagas.runProfileRequests, queue),
          takeEvery(FIREBASE_AUTHENTICATION_EVENT, sagas.onAuthentication),
        ]));
      });
    });
  });
});
