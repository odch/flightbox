// Requests to the app API of the Cloud Functions (functions/api) with the
// user's bearer token: the Firebase ID token, or in session mode
// (firebaseAuth: false) the session token (util/sessionAuthClient.ts).
// Errors come in the envelope of functions/api/http/errors.js:
// {error: {code, message, details: {reason}}}.
// Most routes answer JSON (appApiRequest); a file such as a CSV report is
// read as text (appApiText).

const apiUrl = (path: string) =>
  `https://europe-west1-${__FIREBASE_PROJECT_ID__}.cloudfunctions.net/api/${path}`;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export class AppApiError extends Error {
  readonly status: number;
  readonly reason: string | null;
  // The details of the error envelope as the API sent them (e.g. the
  // movements a report cannot render), or null
  readonly details: Record<string, unknown> | null;

  constructor(message: string, status: number, reason: string | null,
    details: Record<string, unknown> | null = null) {
    super(message);
    this.name = 'AppApiError';
    this.status = status;
    this.reason = reason;
    this.details = details;
  }
}

// The reason and the details of a refusal in the error envelope, if any
async function refusalOf(res: Response): Promise<{ reason: string | null; details: Record<string, unknown> | null }> {
  try {
    const { error } = await res.json();
    const details = isPlainObject(error) && isPlainObject(error.details) ? error.details : null;
    const reason = details && typeof details.reason === 'string' ? details.reason : null;
    return { reason, details };
  } catch (e) {
    return { reason: null, details: null };
  }
}

// The answer as an object ({} for none, e.g. 204)
async function answerOf(res: Response): Promise<Record<string, any>> {
  if (res.status === 204) {
    return {};
  }
  const answer = await res.json();
  return answer !== null && typeof answer === 'object' && !Array.isArray(answer) ? answer : {};
}

// Session mode: hears of every 401 with the token it was sent with, so
// that the session client forgets a session the server ended (expired,
// revoked). Set by util/sessionAuthClient.ts alone; none in Firebase mode,
// where Firebase refreshes its own tokens.
type UnauthorizedListener = (token: string) => void;
let unauthorizedListener: UnauthorizedListener | null = null;

export function setUnauthorizedListener(listener: UnauthorizedListener | null): void {
  unauthorizedListener = listener;
}

// The status of any request to the functions with the user's `token` as
// its bearer: a 401 is reported to the session client (session mode).
// Every module that sends the token with a fetch of its own calls it, so
// that every refusal of the session signs the app out, not only those of
// appApiRequest and appApiText. Nothing in Firebase mode.
export function noteRefusal(status: number, token: string | null | undefined): void {
  if (status !== 401 || typeof token !== 'string' || token === '' || !unauthorizedListener) {
    return;
  }
  try {
    unauthorizedListener(token);
  } catch (e) {
    // The request rejects with its own error either way
  }
}

export type AppApiMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface AppApiOptions {
  // Aborts the request, reading its answer included, after this many ms:
  // it then rejects with the AbortError of the fetch. Without it the
  // request waits as long as the browser does.
  timeoutMs?: number;
}

// Sends the request and hands the successful response to `read`, within the
// timeout; an error status rejects with an AppApiError.
async function send<T>(
  method: AppApiMethod,
  path: string,
  token: string,
  body: unknown,
  options: AppApiOptions,
  read: (res: Response) => Promise<T>
): Promise<T> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const { timeoutMs } = options;
  const controller = timeoutMs !== undefined ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(apiUrl(path), {
      ...(method === 'GET' ? {} : { method }),
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!res.ok) {
      noteRefusal(res.status, token);
      const { reason, details } = await refusalOf(res);
      throw new AppApiError(`Failed to ${method} ${path}: ${res.status}`, res.status, reason, details);
    }
    return await read(res);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

export function appApiRequest(
  method: AppApiMethod,
  path: string,
  token: string,
  body?: unknown,
  options: AppApiOptions = {}
): Promise<Record<string, any>> {
  return send(method, path, token, body, options, answerOf);
}

// The answer as text, as it came (a file such as a CSV report)
export function appApiText(
  method: AppApiMethod,
  path: string,
  token: string,
  options: AppApiOptions = {}
): Promise<string> {
  return send(method, path, token, undefined, options, res => res.text());
}
