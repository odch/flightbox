import {actionChannel, all, call, put, take, takeLatest} from 'redux-saga/effects';
import * as actions from './actions';
import * as sagas from './sagas';
import {getIdToken} from '../../../util/firebase';
import {changeSettingList, loadSettingList} from '../settingsApi';
import {error} from '../../../util/log';
import {reloadCustomsSyncStatus} from '../customsSyncStatus/actions';

jest.mock('../../../util/firebase');
jest.mock('../../../util/log', () => ({error: jest.fn()}));

const RECIPIENTS = [{name: 'Gruppe A', emails: ['a@x.ch']}];

describe('modules', () => {
  describe('settings', () => {
    describe('invoiceRecipients', () => {
      describe('sagas', () => {
        beforeEach(() => {
          jest.clearAllMocks();
        });

        it('should load on request and change in turn', () => {
          expect(sagas.default().next().value).toEqual(all([
            takeLatest(actions.LOAD_INVOICE_RECIPIENT_SETTINGS, sagas.loadRecipients),
            call(sagas.changeRecipientsInTurn),
          ]));
        });

        it('should select recipients from state', () => {
          const state = {settings: {invoiceRecipients: {recipients: RECIPIENTS}}};
          expect(sagas.invoiceRecipientsSelector(state)).toEqual(RECIPIENTS);
        });

        it('should take only recipients with a name from an answer', () => {
          expect(sagas.recipientsOf([{name: 'A', emails: ['a@x.ch', 7]}, {name: 'B'}, {emails: []}, 'C', null]))
            .toEqual([{name: 'A', emails: ['a@x.ch']}, {name: 'B', emails: []}]);
        });

        describe('loadRecipients', () => {
          it('should load the list through the API', () => {
            const generator: any = sagas.loadRecipients();

            expect(generator.next().value).toEqual(call(getIdToken));
            expect(generator.next('id-token').value).toEqual(call(loadSettingList, 'invoice-recipients', 'recipients', 'id-token'));
            expect(generator.next(RECIPIENTS).value).toEqual(put(actions.loadInvoiceRecipientSettingsSuccess(RECIPIENTS)));
            expect(generator.next().done).toBe(true);
          });

          it('should log a failure', () => {
            const generator: any = sagas.loadRecipients();
            generator.next();

            expect(generator.throw(new Error('offline')).done).toBe(true);
            expect(error).toHaveBeenCalledWith('Failed to load the invoice recipients', expect.any(Error));
          });
        });

        describe('requestOf', () => {
          it('should address each change by its entry', () => {
            expect(sagas.requestOf(actions.addInvoiceRecipient('Gruppe / A')))
              .toEqual({method: 'PUT', path: 'invoice-recipients/Gruppe%20%2F%20A'});
            expect(sagas.requestOf(actions.removeInvoiceRecipient('A')))
              .toEqual({method: 'DELETE', path: 'invoice-recipients/A'});
            expect(sagas.requestOf(actions.addInvoiceRecipientEmail('A', 'a@x.ch')))
              .toEqual({method: 'PUT', path: 'invoice-recipients/A/emails/a%40x.ch'});
            expect(sagas.requestOf(actions.removeInvoiceRecipientEmail('A', 'a@x.ch')))
              .toEqual({method: 'DELETE', path: 'invoice-recipients/A/emails/a%40x.ch'});
          });
        });

        describe('changeRecipients', () => {
          it('should change the entry and show the answered list', () => {
            const generator: any = sagas.changeRecipients(actions.addInvoiceRecipientEmail('Gruppe A', 'a@x.ch'));

            expect(generator.next().value).toEqual(call(getIdToken));
            expect(generator.next('id-token').value).toEqual(call(changeSettingList, 'PUT',
              'invoice-recipients/Gruppe%20A/emails/a%40x.ch', 'recipients', 'id-token'));
            expect(generator.next(RECIPIENTS).value).toEqual(put(actions.loadInvoiceRecipientSettingsSuccess(RECIPIENTS)));
            expect(generator.next().value).toEqual(put(reloadCustomsSyncStatus()));
            expect(generator.next().done).toBe(true);
          });

          it('should load the stored list again when a change fails', () => {
            const generator: any = sagas.changeRecipients(actions.addInvoiceRecipient('A'));
            generator.next();
            generator.next('id-token');

            expect(generator.throw(new Error('409')).value).toEqual(call(sagas.loadRecipients));
            expect(error).toHaveBeenCalledWith('Failed to change the invoice recipients', expect.any(Error));
          });
        });

        describe('changeRecipientsInTurn', () => {
          it('should handle one change after the other', () => {
            const generator: any = sagas.changeRecipientsInTurn();
            const channel: any = {};

            expect(generator.next().value).toEqual(actionChannel([
              actions.ADD_INVOICE_RECIPIENT,
              actions.ADD_INVOICE_RECIPIENT_EMAIL,
              actions.REMOVE_INVOICE_RECIPIENT,
              actions.REMOVE_INVOICE_RECIPIENT_EMAIL,
            ]));
            expect(generator.next(channel).value).toEqual(take(channel));
            const action = actions.removeInvoiceRecipient('A');
            expect(generator.next(action).value).toEqual(call(sagas.changeRecipients, action));
            expect(generator.next().value).toEqual(take(channel));
          });
        });
      });
    });
  });
});
