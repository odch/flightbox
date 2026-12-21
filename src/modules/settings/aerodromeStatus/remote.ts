import {appApiRequest} from '../../../util/appApi';
import {functionsUrl} from '../../../util/functionsUrl';

// A change of the aerodrome status as the admin page shows it
export interface StatusEntry {
  key: string;
  status: string;
  details?: string;
  timestamp: number;
  by?: string;
  uid?: string;
  firstname?: string;
  lastname?: string;
  email?: string;
}

// The last ten changes, newest first, through the app API (admins only,
// functions/aerodromeStatus); the database node is locked for the app.
// Entries without their key or time are left out.
export async function loadHistory(token: string): Promise<StatusEntry[]> {
  const {history} = await appApiRequest('GET', 'aerodrome/status/history', token);
  return Array.isArray(history)
    ? history.filter(entry => entry && typeof entry.key === 'string' && typeof entry.timestamp === 'number')
    : [];
}

// A new change, which becomes the current status (admins only). The server
// adds the time and who made it.
export async function save(change: {status: string | null; details: string}, token: string): Promise<void> {
  await appApiRequest('POST', 'aerodrome/status/history', token, {
    status: change.status,
    details: change.details,
  });
}

// Public, unauthenticated status endpoint (Cloud Function over the Admin SDK).
// Used instead of a direct RTDB read so the raw /status node can be locked down
// and the read path stays behind a backend-agnostic HTTP contract.
export function fetchCurrentStatus() {
  const url = functionsUrl('api/aerodrome/status');
  return fetch(url).then(response => response.json());
}
