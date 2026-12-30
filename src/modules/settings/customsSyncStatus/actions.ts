export const CUSTOMS_SYNC_STATUS_LOADED = 'CUSTOMS_SYNC_STATUS_LOADED' as const;
export const RELOAD_CUSTOMS_SYNC_STATUS = 'RELOAD_CUSTOMS_SYNC_STATUS' as const;

// Written by the Cloud Functions that push data to the customs declaration
// app (see functions/customs/syncToCustoms.js), one entry per pushed list or value.
export type CustomsSyncStatusKey = 'selfDeclarationEmails' | 'invoiceRecipients' | 'privacyPolicyUrl';

export interface CustomsSyncStatus {
  status: 'ok' | 'error';
  timestamp: string;
  rejected?: string[];
  httpStatus?: number;
}

export type CustomsSyncStatusAction =
  | { type: typeof CUSTOMS_SYNC_STATUS_LOADED; payload: { statuses: unknown } }
  | { type: typeof RELOAD_CUSTOMS_SYNC_STATUS };

export function customsSyncStatusLoaded(statuses: unknown) {
  return {
    type: CUSTOMS_SYNC_STATUS_LOADED,
    payload: {
      statuses,
    },
  };
}

// After a change of a list pushed to the customs app: the push runs in a
// trigger, so its status is read again a moment later
export function reloadCustomsSyncStatus() {
  return {
    type: RELOAD_CUSTOMS_SYNC_STATUS,
  };
}
