import {actionChannel, call, put, take} from 'redux-saga/effects';
import {getIdToken} from '../../../util/firebase';
import * as actions from './actions';
import * as remote from './remote';
import {changeReadAccess, changeReadAccessInTurn, loadReadAccess} from './sagas';
import {expectDoneWithoutReturn} from '../../../../test/sagaUtils';

jest.mock('../../../util/firebase');

describe('modules', () => {
  describe('settings', () => {
    describe('readAccess', () => {
      describe('sagas', () => {
        beforeEach(() => {
          jest.spyOn(console, 'error').mockImplementation(() => undefined);
        });

        afterEach(() => {
          (console.error as jest.Mock).mockRestore();
        });

        describe('loadReadAccess', () => {
          it('loads the list with the ID token', () => {
            const generator = loadReadAccess();

            expect(generator.next().value).toEqual(call(getIdToken));
            expect(generator.next('id-token').value).toEqual(call(remote.loadReadAccess, 'id-token'));
            expect(generator.next(['a@x.ch']).value).toEqual(put(actions.readAccessLoaded(['a@x.ch'])));
            expectDoneWithoutReturn(generator);
          });

          it('reports a failed load', () => {
            const generator = loadReadAccess();

            generator.next();
            expect(generator.throw(new Error('offline')).value).toEqual(put(actions.readAccessLoadFailed()));
            expectDoneWithoutReturn(generator);
          });
        });

        describe('changeReadAccess', () => {
          it('grants read access and takes the answered list', () => {
            const generator = changeReadAccess(actions.grantReadAccess('a@x.ch'));

            expect(generator.next().value).toEqual(call(getIdToken));
            expect(generator.next('id-token').value).toEqual(call(remote.grantReadAccess, 'a@x.ch', 'id-token'));
            expect(generator.next(['a@x.ch']).value).toEqual(put(actions.readAccessChanged(['a@x.ch'])));
            expectDoneWithoutReturn(generator);
          });

          it('revokes read access and takes the answered list', () => {
            const generator = changeReadAccess(actions.revokeReadAccess('a@x.ch'));

            generator.next();
            expect(generator.next('id-token').value).toEqual(call(remote.revokeReadAccess, 'a@x.ch', 'id-token'));
            expect(generator.next([]).value).toEqual(put(actions.readAccessChanged([])));
            expectDoneWithoutReturn(generator);
          });

          it('reports the reason of a refusal', () => {
            const generator = changeReadAccess(actions.grantReadAccess('a@x.ch'));

            generator.next();
            generator.next('id-token');
            expect(generator.throw(new remote.ReadAccessError('full', 'too-many-entries')).value)
              .toEqual(put(actions.readAccessChangeFailed('too-many-entries')));
            expectDoneWithoutReturn(generator);
          });

          it('reports any other failure as failed', () => {
            const generator = changeReadAccess(actions.revokeReadAccess('a@x.ch'));

            generator.next();
            expect(generator.throw(new Error('offline')).value).toEqual(put(actions.readAccessChangeFailed('failed')));
            expectDoneWithoutReturn(generator);
          });
        });

        describe('changeReadAccessInTurn', () => {
          it('handles one change after the other, in the order they came', () => {
            const generator = changeReadAccessInTurn();
            const channel = {} as any;
            const grant = actions.grantReadAccess('a@x.ch');
            const revoke = actions.revokeReadAccess('b@x.ch');

            expect(generator.next().value)
              .toEqual(actionChannel([actions.GRANT_READ_ACCESS, actions.REVOKE_READ_ACCESS]));
            expect(generator.next(channel).value).toEqual(take(channel));
            expect(generator.next(grant).value).toEqual(call(changeReadAccess, grant));
            expect(generator.next().value).toEqual(take(channel));
            expect(generator.next(revoke).value).toEqual(call(changeReadAccess, revoke));
          });
        });
      });
    });
  });
});
