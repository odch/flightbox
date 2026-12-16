import {actionChannel, all, call, fork, put, take} from 'redux-saga/effects';
import * as actions from './actions';
import {loadWhileAdmin} from '../loadSettingWhileAdmin';
import {changeSettingList, entryPath, loadSettingList} from '../settingsApi';
import {reloadCustomsSyncStatus} from '../customsSyncStatus/actions';
import {getIdToken} from '../../../util/firebase';
import {error} from '../../../util/log';
import {isValidEmail, normalizeEmail} from '../../../util/emails';

// The addresses through the settings API (admins only), changed one by one;
// each answer holds the whole list, and the server applies each change to
// the stored list, so a change never overwrites another one.
const LIST = 'customs-self-declaration-emails';
const FIELD = 'emails';

export const loadEmails = (token: string) => loadSettingList(LIST, FIELD, token);

// The list is pushed to the customs app (functions/customs), whose status
// is read again a moment later
export function* changeEmailList(method: 'PUT' | 'DELETE', email: string) {
  yield put(actions.saveCustomsSelfDeclarationEmailsSaving());
  try {
    const token: string = yield call(getIdToken);
    const emails: unknown[] = yield call(changeSettingList, method, entryPath(LIST, email), FIELD, token);
    yield put(actions.customsSelfDeclarationEmailsLoaded(emails));
    yield put(actions.saveCustomsSelfDeclarationEmailsSuccess());
    yield put(reloadCustomsSyncStatus());
  } catch (e) {
    error('Failed to save the customs self-declaration e-mails', e);
    yield put(actions.saveCustomsSelfDeclarationEmailsFailure());
  }
}

type ChangeAction =
  | ReturnType<typeof actions.addCustomsSelfDeclarationEmail>
  | ReturnType<typeof actions.removeCustomsSelfDeclarationEmail>;

export function* changeEmail(action: ChangeAction) {
  const email = normalizeEmail(action.payload.email);
  if (action.type === actions.REMOVE_CUSTOMS_SELF_DECLARATION_EMAIL) {
    yield call(changeEmailList, 'DELETE', email);
  } else if (isValidEmail(email)) {
    // The form validates before dispatching; never send an invalid entry.
    yield call(changeEmailList, 'PUT', email);
  }
}

// One change after the other: answers of changes sent at the same time
// could arrive in the wrong order and show a list without the other change.
export function* changeEmailsInTurn() {
  const changes = yield actionChannel([
    actions.ADD_CUSTOMS_SELF_DECLARATION_EMAIL,
    actions.REMOVE_CUSTOMS_SELF_DECLARATION_EMAIL,
  ]);
  while (true) {
    const action: ChangeAction = yield take(changes);
    yield call(changeEmail, action);
  }
}

export default function* sagas() {
  yield all([
    fork(loadWhileAdmin, loadEmails, actions.customsSelfDeclarationEmailsLoaded, 'the customs self-declaration e-mails'),
    call(changeEmailsInTurn),
  ])
}
