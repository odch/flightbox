// The logins with read access through the app API of the Cloud Functions,
// for admins only. Server side see functions/settings/http/readAccessRoutes.js.
import { noteRefusal } from '../../../util/appApi';
import {functionsUrl} from '../../../util/functionsUrl';

const readAccessUrl = (email?: string) => {
  const url = functionsUrl('api/settings/read-access');
  return email === undefined ? url : `${url}/${encodeURIComponent(email)}`;
};

// Why the server refused a change: 'too-many-entries', 'invalid' (the
// address), or 'failed' for anything else
export type ReadAccessFailure = 'too-many-entries' | 'invalid' | 'failed';

export class ReadAccessError extends Error {
  readonly reason: ReadAccessFailure;

  constructor(message: string, reason: ReadAccessFailure) {
    super(message);
    this.name = 'ReadAccessError';
    this.reason = reason;
  }
}

// The answer {emails: string[]}; anything else counts as an empty list
function emailsOf(body: unknown): string[] {
  const emails = body !== null && typeof body === 'object' ? (body as { emails?: unknown }).emails : null;
  return Array.isArray(emails) ? emails.filter((email): email is string => typeof email === 'string') : [];
}

// The reason of a refusal in the error envelope of the API
async function failureOf(res: Response): Promise<ReadAccessFailure> {
  try {
    const { error } = await res.json();
    if (error && error.details && error.details.reason === 'too-many-entries') {
      return 'too-many-entries';
    }
    if (error && error.code === 'invalid-argument') {
      return 'invalid';
    }
  } catch (e) {
    // No envelope
  }
  return 'failed';
}

async function request(method: string, token: string, email?: string): Promise<string[]> {
  const res = await fetch(readAccessUrl(email), {
    ...(method === 'GET' ? {} : { method }),
    headers: {
      'Authorization': `Bearer ${token}`,
    },
  });
  noteRefusal(res.status, token);
  if (!res.ok) {
    throw new ReadAccessError(`Failed to ${method} the read access list: ${res.status}`, await failureOf(res));
  }
  return emailsOf(await res.json());
}

// The addresses with read access, sorted
export function loadReadAccess(token: string): Promise<string[]> {
  return request('GET', token);
}

// Both answer the list after the change
export function grantReadAccess(email: string, token: string): Promise<string[]> {
  return request('PUT', token, email);
}

export function revokeReadAccess(email: string, token: string): Promise<string[]> {
  return request('DELETE', token, email);
}
