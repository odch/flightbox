import {getIdToken} from '../../util/firebase';
import {noteRefusal} from '../../util/appApi';
import {functionsUrl} from '../../util/functionsUrl';

// Movement writes through the app API of the Cloud Functions, on every
// project: POST /api/app/movements/<type> creates, PATCH
// /api/app/movements/<type>/<key> updates (merged like RTDB update()).
// Server side see functions/movements/http/movementRoutes.js.

export interface ValidationError {
  field: string;
  reason: string;
}

interface MovementApiErrorDetails {
  status: number;
  code: string;
  reason?: string | null;
  validationErrors?: ValidationError[];
  // Whether the request may have left the browser (default true).
  sent?: boolean;
}

// What the sagas' saveMovementFailed path receives. `message` is shown in
// the commit failure dialog; it never contains movement values (PII).
// `status` is 0 when no HTTP response arrived (network failure, no token).
// `sent` is false when nothing left the browser (offline, no sign-in
// token), so the movement was certainly not saved.
export class MovementApiError extends Error {
  status: number;
  code: string;
  reason: string | null;
  validationErrors: ValidationError[];
  sent: boolean;

  constructor(message: string, {status, code, reason = null, validationErrors = [], sent = true}: MovementApiErrorDetails) {
    super(message);
    this.name = 'MovementApiError';
    this.status = status;
    this.code = code;
    this.reason = reason;
    this.validationErrors = validationErrors;
    this.sent = sent;
  }
}

// One deadline for a whole save: the sign-in token, the request and its
// answer. The api function times out after 60 s, so when the deadline
// passes during the request the function has ended and only its answer was
// lost; a token refresh that hangs counts against the same deadline, so
// a save never waits longer than 70 s. functions/api/index.spec.js checks
// that the function keeps its timeout of at most 60 s.
export const SAVE_TIMEOUT_MS = 70000;

const MOVEMENT_TYPES = ['departures', 'arrivals'];

// At most this many fields are named in the message, to keep the dialog short.
const MAX_FIELDS_IN_MESSAGE = 5;

// The api function is called on its own host, like the app's other API calls:
// the webpack dev server has no proxy for /api, so a same-origin /api URL
// only works behind Firebase Hosting. The function answers CORS requests
// from any origin (functions/api/index.js).
export const movementsApiUrl = (type: string, key?: string | null) => {
  const base = functionsUrl(`api/app/movements/${type}`);
  return key ? `${base}/${encodeURIComponent(key)}` : base;
};

// remote.saveMovement gets the database path ('/departures', '/arrivals').
function movementTypeOf(path: string): string {
  const type = path.replace(/^\/+/, '');
  if (!MOVEMENT_TYPES.includes(type)) {
    throw new Error(`Unknown movement path: ${path}`);
  }
  return type;
}

const isObject = (value: unknown): value is Record<string, any> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function toValidationErrors(value: unknown): ValidationError[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter(isObject)
    .map(entry => ({field: String(entry.field), reason: String(entry.reason)}));
}

function messageOf(message: string, validationErrors: ValidationError[]): string {
  if (validationErrors.length === 0) {
    return message;
  }
  const fields = Array.from(new Set(validationErrors.map(error => error.field)));
  const shown = fields.slice(0, MAX_FIELDS_IN_MESSAGE).join(', ');
  const more = fields.length > MAX_FIELDS_IN_MESSAGE ? ', ...' : '';
  return `${message}: ${shown}${more}`;
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch (e) {
    return null;
  }
}

// The envelope of functions/api/http/errors.js:
// {error: {code, message, details?: {reason?, validationErrors?}}}. Anything
// else (an HTML page of a proxy, a route that does not exist) is reported
// with its HTTP status only.
function errorFromResponse(status: number, body: unknown): MovementApiError {
  const error = isObject(body) && isObject(body.error) ? body.error : null;
  if (!error || typeof error.code !== 'string') {
    return new MovementApiError(`Request failed (HTTP ${status})`, {status, code: 'unknown'});
  }
  const details = isObject(error.details) ? error.details : {};
  const validationErrors = toValidationErrors(details.validationErrors);
  const message = typeof error.message === 'string' && error.message
    ? error.message
    : `Request failed (HTTP ${status})`;
  return new MovementApiError(messageOf(message, validationErrors), {
    status,
    code: error.code,
    reason: typeof details.reason === 'string' ? details.reason : null,
    validationErrors,
  });
}

// fetch also rejects when the connection drops after the request reached
// the function, so the movement may have been saved; the message must not
// claim otherwise (a create is not idempotent, saving again duplicates it).
// The message states only what happened: the failure dialog shows it under
// a hint that says what to do, and that advice depends on the user (a guest
// or the kiosk cannot open the movement list to check it).
const networkError = () => new MovementApiError(
  'Network error: no answer from the server',
  {status: 0, code: 'unavailable', reason: 'network-error'}
);

// The deadline passed while the request was out: as with a network error,
// the movement may have been saved.
const timeoutAfterSending = () => new MovementApiError(
  `Timeout: no answer within ${SAVE_TIMEOUT_MS / 1000} s`,
  {status: 0, code: 'unavailable', reason: 'timeout'}
);

// The deadline passed before the sign-in token arrived: nothing was sent.
const timeoutBeforeSending = () => new MovementApiError(
  'Timeout: the movement could not be sent',
  {status: 0, code: 'unavailable', reason: 'timeout', sent: false}
);

const offlineError = () => new MovementApiError(
  'Offline: the movement was not sent',
  {status: 0, code: 'unavailable', reason: 'offline', sent: false}
);

// getIdToken() throws a TypeError when nobody is signed in (no currentUser)
// and refreshes an expired token over the network, which fails offline with
// auth/network-request-failed. Nothing has been sent in either case.
function idTokenError(e: unknown): MovementApiError {
  const code = isObject(e) && typeof e.code === 'string' ? e.code : null;
  if (code === 'auth/network-request-failed') {
    return new MovementApiError('Network error: the movement could not be sent', {
      status: 0,
      code: 'unavailable',
      reason: 'network-error',
      sent: false,
    });
  }
  if (code) {
    return new MovementApiError('Could not verify the sign-in', {
      status: 0, code: 'unauthenticated', reason: 'id-token-failed', sent: false,
    });
  }
  return new MovementApiError('Not signed in', {status: 0, code: 'unauthenticated', reason: 'no-id-token', sent: false});
}

async function idToken(): Promise<string> {
  try {
    return await getIdToken();
  } catch (e) {
    throw idTokenError(e);
  }
}

// The sign-in token, unless the deadline passes first. The token request
// itself cannot be cancelled; its late result is ignored.
function idTokenBefore(signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(timeoutBeforeSending());
    signal.addEventListener('abort', onAbort, {once: true});
    idToken().then(
      token => {
        signal.removeEventListener('abort', onAbort);
        resolve(token);
      },
      error => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

async function send(url: string, init: RequestInit & {signal: AbortSignal}): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (e) {
    throw init.signal.aborted ? timeoutAfterSending() : networkError();
  }
}

/**
 * Creates (no key) or updates (key) a movement through the app API and
 * resolves to its key, like remote.saveMovement does with the database.
 * Rejects with a MovementApiError. Unlike a database write, nothing is
 * queued while offline and nothing is retried: offline, nothing is sent,
 * and after SAVE_TIMEOUT_MS the save gives up.
 */
export function saveMovementViaApi(
  path: string,
  key: string | null | undefined,
  movement: Record<string, unknown>
): Promise<string> {
  return sendMovement(path, key, movement);
}

async function sendMovement(
  path: string,
  key: string | null | undefined,
  movement: Record<string, unknown>
): Promise<string> {
  const type = movementTypeOf(path);
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw offlineError();
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SAVE_TIMEOUT_MS);
  try {
    return await sendWithin(controller.signal, type, key, movement);
  } finally {
    clearTimeout(timer);
  }
}

async function sendWithin(
  signal: AbortSignal,
  type: string,
  key: string | null | undefined,
  movement: Record<string, unknown>
): Promise<string> {
  const token = await idTokenBefore(signal);
  const response = await send(movementsApiUrl(type, key), {
    method: key ? 'PATCH' : 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
      'Accept': 'application/json',
    },
    body: JSON.stringify(movement),
    signal,
  });
  noteRefusal(response.status, token);

  const body = await readJson(response);
  if (signal.aborted) {
    // The answer's body did not arrive in time.
    throw timeoutAfterSending();
  }
  if (!response.ok) {
    throw errorFromResponse(response.status, body);
  }
  if (!isObject(body) || typeof body.key !== 'string' || body.key === '') {
    throw new MovementApiError(`Unexpected response (HTTP ${response.status})`, {
      status: response.status,
      code: 'internal',
      reason: 'invalid-response',
    });
  }
  return body.key;
}
