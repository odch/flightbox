import {actionChannel, all, call, put, take, takeLatest} from 'redux-saga/effects';
import * as actions from './actions';
import {InvoiceRecipient} from './actions';
import {getIdToken} from '../../../util/firebase';
import {error} from '../../../util/log';
import {changeSettingList, entryPath, loadSettingList} from '../settingsApi';
import {reloadCustomsSyncStatus} from '../customsSyncStatus/actions';

// The invoice recipients through the settings API (admins only), changed
// entry by entry; each answer holds the whole list.
const LIST = 'invoice-recipients';
const FIELD = 'recipients';

export const invoiceRecipientsSelector = (state: any): InvoiceRecipient[] => state.settings.invoiceRecipients.recipients;

export function recipientsOf(list: unknown[]): InvoiceRecipient[] {
  return list
    .filter((entry: any) => entry && typeof entry === 'object' && typeof entry.name === 'string')
    .map((entry: any) => ({
      name: entry.name,
      emails: Array.isArray(entry.emails) ? entry.emails.filter((email: unknown) => typeof email === 'string') : [],
    }));
}

// Loaded each time the admin page opens
export function* loadRecipients() {
  try {
    const token: string = yield call(getIdToken);
    const list: unknown[] = yield call(loadSettingList, LIST, FIELD, token);
    yield put(actions.loadInvoiceRecipientSettingsSuccess(recipientsOf(list)));
  } catch (e) {
    error('Failed to load the invoice recipients', e);
  }
}

type ChangeAction =
  | ReturnType<typeof actions.addInvoiceRecipient>
  | ReturnType<typeof actions.removeInvoiceRecipient>
  | ReturnType<typeof actions.addInvoiceRecipientEmail>
  | ReturnType<typeof actions.removeInvoiceRecipientEmail>;

// The request of a change: the entry's path, PUT adds and DELETE removes
export function requestOf(action: ChangeAction): {method: 'PUT' | 'DELETE'; path: string} {
  switch (action.type) {
    case actions.ADD_INVOICE_RECIPIENT:
      return {method: 'PUT', path: entryPath(LIST, action.payload.name)};
    case actions.REMOVE_INVOICE_RECIPIENT:
      return {method: 'DELETE', path: entryPath(LIST, action.payload.name)};
    case actions.ADD_INVOICE_RECIPIENT_EMAIL:
      return {method: 'PUT', path: entryPath(LIST, action.payload.name, 'emails', action.payload.email)};
    default:
      return {method: 'DELETE', path: entryPath(LIST, action.payload.name, 'emails', (action as any).payload.email)};
  }
}

// A refused change (e.g. a full list) shows the stored list again. The
// list is pushed to the customs app (functions/invoiceRecipients), whose
// status is read again a moment later.
export function* changeRecipients(action: ChangeAction) {
  try {
    const token: string = yield call(getIdToken);
    const {method, path} = requestOf(action);
    const list: unknown[] = yield call(changeSettingList, method, path, FIELD, token);
    yield put(actions.loadInvoiceRecipientSettingsSuccess(recipientsOf(list)));
    yield put(reloadCustomsSyncStatus());
  } catch (e) {
    error('Failed to change the invoice recipients', e);
    yield call(loadRecipients);
  }
}

// One change after the other: each answer holds the whole list, so answers
// of changes sent at the same time could arrive in the wrong order.
export function* changeRecipientsInTurn() {
  const changes = yield actionChannel([
    actions.ADD_INVOICE_RECIPIENT,
    actions.ADD_INVOICE_RECIPIENT_EMAIL,
    actions.REMOVE_INVOICE_RECIPIENT,
    actions.REMOVE_INVOICE_RECIPIENT_EMAIL,
  ]);
  while (true) {
    const action: ChangeAction = yield take(changes);
    yield call(changeRecipients, action);
  }
}

export default function* sagas() {
  yield all([
    takeLatest(actions.LOAD_INVOICE_RECIPIENT_SETTINGS, loadRecipients),
    call(changeRecipientsInTurn),
  ])
}
