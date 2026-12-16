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

export async function appApiRequest(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  token: string,
  body?: unknown
): Promise<Record<string, any>> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(apiUrl(path), {
    ...(method === 'GET' ? {} : { method }),
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) {
    throw new AppApiError(`Failed to ${method} ${path}: ${res.status}`, res.status, await reasonOf(res));
  }
  return answerOf(res);
}
