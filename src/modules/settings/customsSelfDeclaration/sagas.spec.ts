import {actionChannel, all, call, fork, put, take} from 'redux-saga/effects';
import * as actions from './actions';
import * as sagas from './sagas';
import {loadWhileAdmin} from '../loadSettingWhileAdmin';
import {changeSettingList, loadSettingList} from '../settingsApi';
import {reloadCustomsSyncStatus} from '../customsSyncStatus/actions';
import {getIdToken} from '../../../util/firebase';
import {error} from '../../../util/log';

jest.mock('../../../util/firebase');
jest.mock('../../../util/log', () => ({error: jest.fn()}));
jest.mock('../settingsApi', () => ({
  ...jest.requireActual('../settingsApi'),
  loadSettingList: jest.fn(),
  changeSettingList: jest.fn(),
}));

describe('modules', () => {
  describe('settings', () => {
    describe('customsSelfDeclaration', () => {
      describe('sagas', () => {
        beforeEach(() => {
          jest.clearAllMocks();
        });

        it('should load the list while an admin is signed in and change it in turn', () => {
          expect(sagas.default().next().value).toEqual(all([
            fork(loadWhileAdmin, sagas.loadEmails, actions.customsSelfDeclarationEmailsLoaded, 'the customs self-declaration e-mails'),
            call(sagas.changeEmailsInTurn),
          ]));
        });

        it('should load the list through the API', async () => {
          (loadSettingList as jest.Mock).mockResolvedValue(['a@x.ch']);

          await expect(sagas.loadEmails('id-token')).resolves.toEqual(['a@x.ch']);
          expect(loadSettingList).toHaveBeenCalledWith('customs-self-declaration-emails', 'emails', 'id-token');
        });

        describe('changeEmail', () => {
          it('normalises the e-mail and adds it', () => {
            const generator: any = sagas.changeEmail(actions.addCustomsSelfDeclarationEmail('  Hans@Example.CH '));

            expect(generator.next().value).toEqual(call(sagas.changeEmailList, 'PUT', 'hans@example.ch'));
            expect(generator.next().done).toEqual(true);
          });

          it('ignores an invalid e-mail', () => {
            const generator: any = sagas.changeEmail(actions.addCustomsSelfDeclarationEmail('not an e-mail'));

            expect(generator.next().done).toEqual(true);
          });

          it('removes the e-mail', () => {
            const generator: any = sagas.changeEmail(actions.removeCustomsSelfDeclarationEmail('hans@example.ch'));

            expect(generator.next().value).toEqual(call(sagas.changeEmailList, 'DELETE', 'hans@example.ch'));
            expect(generator.next().done).toEqual(true);
          });
        });

        describe('changeEmailList', () => {
          it('should save the change, show the answered list and read the sync status again', () => {
            const generator: any = sagas.changeEmailList('PUT', 'hans@example.ch');

            expect(generator.next().value).toEqual(put(actions.saveCustomsSelfDeclarationEmailsSaving()));
            expect(generator.next().value).toEqual(call(getIdToken));
            expect(generator.next('id-token').value).toEqual(call(changeSettingList, 'PUT',
              'customs-self-declaration-emails/hans%40example.ch', 'emails', 'id-token'));
            expect(generator.next(['hans@example.ch']).value)
              .toEqual(put(actions.customsSelfDeclarationEmailsLoaded(['hans@example.ch'])));
            expect(generator.next().value).toEqual(put(actions.saveCustomsSelfDeclarationEmailsSuccess()));
            expect(generator.next().value).toEqual(put(reloadCustomsSyncStatus()));
            expect(generator.next().done).toEqual(true);
          });

          it('should log and dispatch failure when saving fails', () => {
            const generator: any = sagas.changeEmailList('DELETE', 'hans@example.ch');
            generator.next();
            generator.next();
            generator.next('id-token');

            const e = new Error('409');
            expect(generator.throw(e).value).toEqual(put(actions.saveCustomsSelfDeclarationEmailsFailure()));
            expect(error).toHaveBeenCalledWith('Failed to save the customs self-declaration e-mails', e);
            expect(generator.next().done).toEqual(true);
          });
        });

        describe('changeEmailsInTurn', () => {
          it('should handle one change after the other', () => {
            const generator: any = sagas.changeEmailsInTurn();
            const channel: any = {};

            expect(generator.next().value).toEqual(actionChannel([
              actions.ADD_CUSTOMS_SELF_DECLARATION_EMAIL,
              actions.REMOVE_CUSTOMS_SELF_DECLARATION_EMAIL,
            ]));
            expect(generator.next(channel).value).toEqual(take(channel));
            const action = actions.addCustomsSelfDeclarationEmail('a@x.ch');
            expect(generator.next(action).value).toEqual(call(sagas.changeEmail, action));
            expect(generator.next().value).toEqual(take(channel));
          });
        });
      });
    });
  });
});
