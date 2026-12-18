import {buffers, eventChannel} from 'redux-saga';

// Whether the tab is hidden (in the background, minimised): the movement
// list's polling sends no request then.
export function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

// Emits true whenever the tab becomes visible again, so a poll can run at
// once instead of waiting for its next tick; one pending wake is kept while
// a poll runs. Closing the channel removes the listener.
export function createVisibilityChannel() {
  return eventChannel<boolean>(emit => {
    const onChange = () => {
      if (!isDocumentHidden()) {
        emit(true);
      }
    };
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, buffers.sliding(1));
}
