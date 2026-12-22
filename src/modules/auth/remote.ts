// The session flags and the own passkeys through the app API, whose database
// nodes (/logins, /settings/readAccess, /webauthnCredentials) are locked for
// the app. Server side see functions/account.
import {appApiRequest} from '../../util/appApi';
import {takeSessionAnswer} from '../../util/sessionAnswer';
import {Passkey} from './actions';

export interface SessionFlags {
  admin: boolean;
  readAccess: boolean;
  links: boolean;
  hintsDismissable: boolean;
  movementDetectionVisible: boolean;
  // Set only when true: the profile here is empty, and this instance takes
  // the pilot app's over (sagas.ts bringCentralProfile)
  centralProfileWanted?: boolean;
}

// The first render waits for the flags: a cold start of the function and
// the revocation check of the token may take a few seconds, but not this
// long
export const SESSION_TIMEOUT_MS = 15000;

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const timeOf = (value: unknown): number | null => (typeof value === 'number' ? value : null);

// The flags of the signed-in user, each true only when the server says
// true. Rejects on a malformed answer, a refusal or the timeout
// (AbortError).
//
// In session mode the answer also names the session's identity, which
// util/sessionAuthClient.ts asked for just before: its answer for the
// same token is taken (util/sessionAnswer.ts) instead of a second request.
export async function loadSession(token: string): Promise<SessionFlags> {
  const {session} = await (takeSessionAnswer(token) || appApiRequest('GET', 'users/me/session', token, undefined, {
    timeoutMs: SESSION_TIMEOUT_MS,
  }));
  if (!isObject(session)) {
    throw new Error('Malformed session answer');
  }
  return {
    admin: session.admin === true,
    readAccess: session.readAccess === true,
    links: session.links === true,
    hintsDismissable: session.hintsDismissable === true,
    movementDetectionVisible: session.movementDetectionVisible === true,
    ...(session.centralProfileWanted === true ? {centralProfileWanted: true} : {}),
  };
}

// The passkeys of the signed-in user (never a key); entries without their
// credential id are left out. Rejects on a malformed answer or a refusal.
export async function loadPasskeys(token: string): Promise<Passkey[]> {
  const {passkeys} = await appApiRequest('GET', 'users/me/passkeys', token);
  if (!Array.isArray(passkeys)) {
    throw new Error('Malformed passkeys answer');
  }
  return passkeys
    .filter(passkey => isObject(passkey) && typeof passkey.credentialId === 'string' && passkey.credentialId !== '')
    .map(passkey => ({
      credentialId: passkey.credentialId,
      deviceName: typeof passkey.deviceName === 'string' ? passkey.deviceName : '',
      createdAt: timeOf(passkey.createdAt),
      lastUsedAt: timeOf(passkey.lastUsedAt),
    }));
}
