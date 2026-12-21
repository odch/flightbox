// The aircraft register and the aerodromes through the app API of the Cloud
// Functions, whose database nodes are locked for the app. Server side see
// functions/referenceData: every signed-in user (guest and kiosk sessions
// included) reads them; the answers are compressed and may be cached by
// the browser for an hour.
import { noteRefusal } from './appApi';

const apiUrl = (path: string) =>
  `https://europe-west1-${__FIREBASE_PROJECT_ID__}.cloudfunctions.net/api/${path}`;

export interface RegisteredAircraft {
  registration: string;
  type?: string;
  category?: string;
  mtow?: number;
}

export interface Aerodrome {
  icao: string;
  name?: string;
  country?: string;
  timezone?: string;
}

export class ReferenceDataApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ReferenceDataApiError';
    this.status = status;
  }
}

async function getJson(path: string, token: string): Promise<any> {
  const res = await fetch(apiUrl(path), {
    headers: { Authorization: `Bearer ${token}` },
  });
  noteRefusal(res.status, token);
  if (!res.ok) {
    throw new ReferenceDataApiError(`Failed to load ${path}: ${res.status}`, res.status);
  }
  const answer = await res.json();
  return answer !== null && typeof answer === 'object' ? answer : {};
}

const listOf = (value: unknown): any[] => (Array.isArray(value) ? value : []);

// Entries without their key are left out
export async function loadAircraftRegister(token: string): Promise<RegisteredAircraft[]> {
  const { aircraft } = await getJson('aircraft-register', token);
  return listOf(aircraft).filter(entry => entry && typeof entry.registration === 'string');
}

export async function loadAerodromes(token: string): Promise<Aerodrome[]> {
  const { aerodromes } = await getJson('aerodromes', token);
  return listOf(aerodromes).filter(entry => entry && typeof entry.icao === 'string');
}

// The aerodrome of `icao`, or null if there is none of that code
export async function findAerodrome(icao: string, token: string): Promise<Aerodrome | null> {
  try {
    const { aerodrome } = await getJson(`aerodromes/${encodeURIComponent(icao)}`, token);
    return aerodrome && typeof aerodrome.icao === 'string' ? aerodrome : null;
  } catch (e) {
    if (e instanceof ReferenceDataApiError && (e.status === 404 || e.status === 400)) {
      return null;
    }
    throw e;
  }
}
