// The own profile through the app API (functions/account): the database
// rules lock /profiles for clients. Every answer holds the profile after
// the request ({profile}), the aircraft as a list sorted by registration.
import { appApiRequest } from '../../util/appApi';
import type { Aircraft } from './migration';

const PROFILE = 'users/me/profile';

// A registration is one path segment (it may hold a slash)
const aircraftPath = (immatriculation: string) =>
  `${PROFILE}/aircrafts/${encodeURIComponent(immatriculation)}`;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function profileOf(answer: Record<string, unknown>): Record<string, unknown> {
  if (!isPlainObject(answer.profile)) {
    throw new Error('Malformed profile answer');
  }
  return answer.profile;
}

export async function load(token: string) {
  return profileOf(await appApiRequest('GET', PROFILE, token));
}

// Changes the given fields; null removes one
export async function save(token: string, fields: Record<string, string | null>) {
  return profileOf(await appApiRequest('PATCH', PROFILE, token, fields));
}

// The server sets the time of the acceptance, once
export async function acceptPrivacyPolicy(token: string) {
  return profileOf(await appApiRequest('POST', `${PROFILE}/privacy-policy-acceptance`, token));
}

// A registration listed already is left as it is
export async function addAircraft(token: string, aircraft: Aircraft) {
  return profileOf(await appApiRequest('POST', `${PROFILE}/aircrafts`, token, aircraft));
}

export async function updateAircraft(token: string, immatriculation: string, aircraft: Aircraft) {
  return profileOf(await appApiRequest('PUT', aircraftPath(immatriculation), token, aircraft));
}

export async function removeAircraft(token: string, immatriculation: string) {
  return profileOf(await appApiRequest('DELETE', aircraftPath(immatriculation), token));
}
