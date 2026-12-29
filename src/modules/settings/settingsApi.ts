// The settings through the app API of the Cloud Functions, whose database
// nodes are locked for the app. Server side see functions/settings: the
// settings with one value (GET and PUT /settings/<name>, {value}) and the
// lists, which change entry by entry and answer the whole list.
import { noteRefusal } from '../../util/appApi';
import {functionsUrl} from '../../util/functionsUrl';
import type {PolicyDetailsAnswer, VisiblePrivacyPolicy} from './privacyPolicy/actions';
import type {PrivacyPolicyDetails} from './privacyPolicy/types';

const settingsUrl = (path: string) =>
  functionsUrl(`api/settings/${path}`);

// The path of a list entry: each segment URL-encoded
export const entryPath = (...segments: string[]) => segments.map(encodeURIComponent).join('/');

export class SettingsApiError extends Error {
  readonly status: number;
  readonly reason: string | null;

  constructor(message: string, status: number, reason: string | null) {
    super(message);
    this.name = 'SettingsApiError';
    this.status = status;
    this.reason = reason;
  }
}

// The reason of a refusal in the error envelope of the API, if any
async function reasonOf(res: Response): Promise<string | null> {
  try {
    const { error } = await res.json();
    const reason = error && error.details && error.details.reason;
    return typeof reason === 'string' ? reason : null;
  } catch (e) {
    return null;
  }
}

async function request(method: string, path: string, token: string | null, body?: unknown): Promise<any> {
  const headers: Record<string, string> = {};
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(settingsUrl(path), {
    ...(method === 'GET' ? {} : { method }),
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  noteRefusal(res.status, token);
  if (!res.ok) {
    throw new SettingsApiError(`Failed to ${method} the setting ${path}: ${res.status}`, res.status, await reasonOf(res));
  }
  const answer = await res.json();
  return answer !== null && typeof answer === 'object' ? answer : {};
}

// The value of a setting (null when unset). Public ones need no token.
export async function loadSettingValue(name: string, token: string | null): Promise<unknown> {
  const { value } = await request('GET', name, token);
  return value === undefined ? null : value;
}

// Admins only; answers the stored value
export async function saveSettingValue(name: string, value: unknown, token: string): Promise<unknown> {
  const answer = await request('PUT', name, token, { value });
  return answer.value === undefined ? null : answer.value;
}

// A list (`field` of the answer, [] if missing), admins only
export async function loadSettingList(path: string, field: string, token: string): Promise<unknown[]> {
  const list = (await request('GET', path, token))[field];
  return Array.isArray(list) ? list : [];
}

// Adds (PUT) or removes (DELETE) the entry at `path`; answers the list after
// the change
export async function changeSettingList(method: 'PUT' | 'DELETE', path: string, field: string, token: string): Promise<unknown[]> {
  const list = (await request(method, path, token))[field];
  return Array.isArray(list) ? list : [];
}

const PRIVACY_POLICY = 'privacy-policy';

// The privacy policy Flightbox builds, as visitors get it: null unless it is
// published and the aerodrome's link leads to it
export async function loadVisiblePolicy(): Promise<VisiblePrivacyPolicy | null> {
  return (await request('GET', PRIVACY_POLICY, null)).policy || null;
}

// The entries last published and the address of the page, admins only
export async function loadPolicyDetails(token: string): Promise<PolicyDetailsAnswer> {
  const { policy, url } = await request('GET', `${PRIVACY_POLICY}/details`, token);
  return { policy: policy || null, url };
}

export async function publishPolicy(details: PrivacyPolicyDetails, token: string): Promise<PolicyDetailsAnswer> {
  const { policy, url } = await request('PUT', PRIVACY_POLICY, token, details);
  return { policy, url };
}
