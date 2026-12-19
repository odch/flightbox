import {call, put, select} from 'redux-saga/effects';
import * as actions from './actions';
import * as sagas from './sagas';
import * as remote from './remote';
import * as movementsRemote from '../movements/remote';
import {authSelector} from '../movements/sagas';

jest.mock('./remote');
jest.mock('../movements/remote');

const admin = {email: 'admin@example.com', admin: true, guest: false, kiosk: false};

describe('modules', () => {
  describe('frequentAerodromes', () => {
    describe('sagas', () => {
      describe('loadFrequentAerodromes', () => {
        let consoleError: jest.SpyInstance;

        beforeEach(() => {
          (global as any).__CONF__ = {aerodrome: {ICAO: 'LSZO'}, profileEnabled: true};
          consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        });

        afterEach(() => {
          delete (global as any).__CONF__;
          consoleError.mockRestore();
        });

        it('does nothing for a regular (non-admin) user', () => {
          const generator = sagas.loadFrequentAerodromes();
          expect(generator.next().value).toEqual(select(authSelector));
          expect(generator.next({email: 'pilot@example.com', admin: false}).done).toEqual(true);
        });

        it.each([
          ['without an e-mail', {admin: true}],
          ['for the guest', {...admin, guest: true}],
          ['for the kiosk', {...admin, kiosk: true}],
        ])('does nothing %s', (label, auth) => {
          const generator = sagas.loadFrequentAerodromes();
          expect(generator.next().value).toEqual(select(authSelector));
          expect(generator.next(auth).done).toEqual(true);
        });

        it('does nothing where the profile is off', () => {
          (global as any).__CONF__ = {aerodrome: {ICAO: 'LSZO'}, profileEnabled: false};
          const generator = sagas.loadFrequentAerodromes();
          expect(generator.next().done).toEqual(true);
        });

        it('does nothing when already loaded', () => {
          const generator = sagas.loadFrequentAerodromes();
          expect(generator.next().value).toEqual(select(authSelector));
          expect(generator.next(admin).value).toEqual(select(sagas.stateSelector));
          expect(generator.next({loaded: true}).done).toEqual(true);
        });

        // The server counts the caller's own newest movements (owner from
        // the token only) and leaves the home aerodrome out.
        it('asks the API for the caller\'s frequent aerodromes and dispatches them', () => {
          const generator = sagas.loadFrequentAerodromes();

          expect(generator.next().value).toEqual(select(authSelector));
          expect(generator.next(admin).value).toEqual(select(sagas.stateSelector));
          expect(generator.next({loaded: false}).value).toEqual(call(remote.loadFrequentAerodromes));
          expect(generator.next(['LSGG', 'LSZR']).value)
            .toEqual(put(actions.frequentAerodromesLoaded(['LSGG', 'LSZR'])));
          expect(generator.next().done).toEqual(true);
          Object.values(movementsRemote).filter(jest.isMockFunction)
            .forEach(fn => expect(fn).not.toHaveBeenCalled());
        });

        it('swallows a failed request (the forms work without the list)', () => {
          const generator = sagas.loadFrequentAerodromes();

          generator.next();
          generator.next(admin);
          expect(generator.next({loaded: false}).value).toEqual(call(remote.loadFrequentAerodromes));
          expect(generator.throw(new Error('Failed to fetch')).done).toEqual(true);
        });
      });
    });
  });
});
