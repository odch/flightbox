// What the Redux DevTools extension records of an action (src/app.tsx):
// the actions that carry a bearer as payload.token (a sign-in's custom
// token or session token, a guest or kiosk access token) are recorded
// with it redacted, so that it is in no action history, exported log or
// state dump. The store and the sagas get the action unchanged.
import {
  REQUEST_FIREBASE_AUTHENTICATION,
  REQUEST_GUEST_TOKEN_AUTHENTICATION,
  REQUEST_KIOSK_TOKEN_AUTHENTICATION,
} from '../modules/auth/actions';

const WITH_TOKEN: string[] = [
  REQUEST_FIREBASE_AUTHENTICATION,
  REQUEST_GUEST_TOKEN_AUTHENTICATION,
  REQUEST_KIOSK_TOKEN_AUTHENTICATION,
];

export const REDACTED = '[redacted]';

export function sanitizeAction<A extends { type: string; payload?: any }>(action: A): A {
  if (!WITH_TOKEN.includes(action.type) || !action.payload || typeof action.payload !== 'object'
    || !('token' in action.payload)) {
    return action;
  }
  return { ...action, payload: { ...action.payload, token: REDACTED } };
}
