// What a failed save means for the user, so the wizard can name the cause.
// The errors come from remoteApi.ts (MovementApiError) or as plain objects
// from redux state, so they are read by their fields only.

export type SaveFailureKind = 'not-sent' | 'unknown-outcome' | 'retry' | 'sign-in'
  | 'not-allowed' | 'not-found' | 'locked' | 'invalid' | 'failed';

export interface SaveFailure {
  kind: SaveFailureKind;
  // The refused fields of a validation error, each once, in order.
  fields: string[];
}

const SIGN_IN_REASONS = ['no-id-token', 'id-token-failed'];

const isObject = (value: unknown): value is Record<string, any> =>
  value !== null && typeof value === 'object';

const failureOf = (kind: SaveFailureKind, fields: string[] = []): SaveFailure => ({kind, fields});

function refusedFields(validationErrors: unknown): string[] {
  if (!Array.isArray(validationErrors)) {
    return [];
  }
  const fields = validationErrors
    .filter(entry => isObject(entry) && typeof entry.field === 'string')
    .map(entry => entry.field as string);
  return Array.from(new Set(fields));
}

/**
 * The kind of a failed save. A request that may have reached the functions
 * without an answer (network error, timeout, server error) leaves a new
 * movement's outcome unknown (saving again may record it twice), while an
 * edit can safely be saved again: the same values give the same result.
 */
export function saveFailureOf(error: unknown, {isUpdate}: {isUpdate: boolean}): SaveFailure {
  if (!isObject(error) || typeof error.status !== 'number') {
    return failureOf('failed');
  }
  const {status, reason, code} = error;
  const afterSending = failureOf(isUpdate ? 'retry' : 'unknown-outcome');
  if (SIGN_IN_REASONS.includes(reason)) {
    return failureOf('sign-in');
  }
  if (error.sent === false) {
    return failureOf('not-sent');
  }
  if (status === 0) {
    return afterSending;
  }
  if (status === 400) {
    const fields = refusedFields(error.validationErrors);
    return fields.length > 0 ? failureOf('invalid', fields) : failureOf('failed');
  }
  if (status === 401) {
    return failureOf('sign-in');
  }
  if (status === 403) {
    return failureOf('not-allowed');
  }
  if (status === 409) {
    return failureOf('locked');
  }
  if (status === 404) {
    return isUpdate && code === 'not-found' ? failureOf('not-found') : failureOf('failed');
  }
  if (status >= 500) {
    // The database rules refused the write after the API accepted it; a
    // refused write changes nothing, so the movement was not saved.
    return reason === 'rules-rejected' ? failureOf('failed') : afterSending;
  }
  return failureOf('failed');
}
