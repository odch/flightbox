import { ReadAccessFailure } from './remote';

export const LOAD_READ_ACCESS = 'LOAD_READ_ACCESS' as const;
export const READ_ACCESS_LOADED = 'READ_ACCESS_LOADED' as const;
export const READ_ACCESS_LOAD_FAILED = 'READ_ACCESS_LOAD_FAILED' as const;
export const GRANT_READ_ACCESS = 'GRANT_READ_ACCESS' as const;
export const REVOKE_READ_ACCESS = 'REVOKE_READ_ACCESS' as const;
export const READ_ACCESS_CHANGED = 'READ_ACCESS_CHANGED' as const;
export const READ_ACCESS_CHANGE_FAILED = 'READ_ACCESS_CHANGE_FAILED' as const;

export type ReadAccessAction =
  | { type: typeof LOAD_READ_ACCESS }
  | { type: typeof READ_ACCESS_LOADED; payload: { emails: string[] } }
  | { type: typeof READ_ACCESS_LOAD_FAILED }
  | { type: typeof GRANT_READ_ACCESS; payload: { email: string } }
  | { type: typeof REVOKE_READ_ACCESS; payload: { email: string } }
  | { type: typeof READ_ACCESS_CHANGED; payload: { emails: string[] } }
  | { type: typeof READ_ACCESS_CHANGE_FAILED; payload: { reason: ReadAccessFailure } };

export function loadReadAccess() {
  return { type: LOAD_READ_ACCESS };
}

export function readAccessLoaded(emails: string[]) {
  return { type: READ_ACCESS_LOADED, payload: { emails } };
}

export function readAccessLoadFailed() {
  return { type: READ_ACCESS_LOAD_FAILED };
}

// `email` normalized (trimmed, lower-cased)
export function grantReadAccess(email: string) {
  return { type: GRANT_READ_ACCESS, payload: { email } };
}

export function revokeReadAccess(email: string) {
  return { type: REVOKE_READ_ACCESS, payload: { email } };
}

// With the list as the server answered it after the change
export function readAccessChanged(emails: string[]) {
  return { type: READ_ACCESS_CHANGED, payload: { emails } };
}

export function readAccessChangeFailed(reason: ReadAccessFailure) {
  return { type: READ_ACCESS_CHANGE_FAILED, payload: { reason } };
}
