import {all, call, put, select, takeEvery} from 'redux-saga/effects'
import {history} from '../../history'
import * as actions from './actions';
import * as remote from './remote';
import {getIdToken} from '../../util/firebase';
import {error} from '../../util/log';

export const messagesSelector = (state: any) => state.messages;

// The messages through the API (functions/messages), admins only
export function* loadMessages() {
  const messages = yield select(messagesSelector);
  if (messages.loading !== true) {
    yield put(actions.setMessagesLoading());
    try {
      const token: string = yield call(getIdToken);
      const loaded: remote.Message[] = yield call(remote.loadAll, token);
      yield put(actions.messagesLoaded(loaded));
    } catch (e) {
      error('Failed to load messages', e);
      yield put(actions.loadMessagesFailed());
    }
  }
}

export function* saveMessage(action: any) {
  const values = action.payload.values
  try {
    const token: string = yield call(getIdToken);
    yield call(remote.save, values, token);
    yield put(actions.saveMessageSuccess())
  } catch(e) {
    error('Failed to save message', e);
    yield put(actions.saveMessageFailure())
  }
}

export function* confirmSaveMessageSuccess() {
  history.push('/');
  yield put(actions.resetMessageForm())
}

export default function* sagas() {
  yield all([
    takeEvery(actions.LOAD_MESSAGES, loadMessages),
    takeEvery(actions.SAVE_MESSAGE, saveMessage),
    takeEvery(actions.CONFIRM_SAVE_MESSAGE_SUCCESS, confirmSaveMessageSuccess),
  ])
}
