// Requests to the app API of the Cloud Functions (functions/api) with the
// user's Firebase ID token. Errors come in the envelope of
// functions/api/http/errors.js: {error: {code, message, details: {reason}}}.

const apiUrl = (path: string) =>
  `https://europe-west1-${__FIREBASE_PROJECT_ID__}.cloudfunctions.net/api/${path}`;

export class AppApiError extends Error {
  readonly status: number;
  readonly reason: string | null;

  constructor(message: string, status: number, reason: string | null) {
    super(message);
    this.name = 'AppApiError';
    this.status = status;
    this.reason = reason;
  }
}

// The reason of a refusal in the error envelope, if any
async function reasonOf(res: Response): Promise<string | null> {
  try {
    const { error } = await res.json();
    const reason = error && error.details && error.details.reason;
    return typeof reason === 'string' ? reason : null;
  } catch (e) {
    return null;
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

export type AppApiMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface AppApiOptions {
  // Aborts the request, reading its answer included, after this many ms:
  // it then rejects with the AbortError of the fetch. Without it the
  // request waits as long as the browser does.
  timeoutMs?: number;
}

export async function appApiRequest(
  method: AppApiMethod,
  path: string,
  token: string,
  body?: unknown,
  options: AppApiOptions = {}
): Promise<Record<string, any>> {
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
      throw new AppApiError(`Failed to ${method} ${path}: ${res.status}`, res.status, await reasonOf(res));
    }
    return await answerOf(res);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}
