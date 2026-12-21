import {
  startRegistration,
  startAuthentication,
} from '@simplewebauthn/browser';
import { getIdToken } from './firebase';
import { isSessionAuth } from './authMode';

export interface PasskeySummary {
  credentialId: string;
  deviceName: string;
  createdAt: number;
}

class PasskeyRequestError extends Error {
  code?: string;

  constructor(message: string, code?: string) {
    super(message);
    this.name = 'PasskeyRequestError';
    this.code = code;
  }
}

/**
 * Whether a passkey sign-in was refused because the account's address was
 * never verified (verifyWebauthnAuthentication): a sign-in with an e-mail
 * code verifies it, after which the passkey works again.
 */
export function isEmailNotVerifiedError(error: unknown): boolean {
  return error instanceof PasskeyRequestError && error.code === 'email-not-verified';
}

// Passkeys sign in to Firebase Authentication (custom tokens): not
// available in session mode (firebaseAuth: false), where centralLoginOnly
// hides them; there they reject before any request.
function refuseInSessionMode(): void {
  if (isSessionAuth()) {
    throw new Error('Passkeys are not available where the instance signs in with its own sessions');
  }
}

function endpoint(name: string): string {
  return `https://europe-west1-${__FIREBASE_PROJECT_ID__}.cloudfunctions.net/${name}`;
}

async function post(
  name: string,
  body: unknown,
  authHeader?: string,
): Promise<any> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (authHeader) {
    headers.Authorization = authHeader;
  }
  const response = await fetch(endpoint(name), {
    method: 'POST',
    headers,
    body: JSON.stringify(body || {}),
  });
  if (!response.ok) {
    let message = `Request to ${name} failed`;
    let code: string | undefined;
    try {
      const errorData = await response.json();
      if (errorData && errorData.error) {
        message = errorData.error;
      }
      if (errorData && typeof errorData.code === 'string') {
        code = errorData.code;
      }
    } catch {
      // ignore JSON parse errors
    }
    throw new PasskeyRequestError(message, code);
  }
  return response.json();
}

export async function registerPasskey(): Promise<PasskeySummary> {
  refuseInSessionMode();
  const idToken = await getIdToken();
  const authHeader = `Bearer ${idToken}`;

  const { options, challengeKey } = await post(
    'generateWebauthnRegistrationOptions',
    {},
    authHeader,
  );

  const attestationResponse = await startRegistration({ optionsJSON: options });

  const userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const result = await post(
    'verifyWebauthnRegistration',
    { challengeKey, attestationResponse, userAgent },
    authHeader,
  );

  return {
    credentialId: result.credentialId,
    deviceName: result.deviceName,
    createdAt: result.createdAt,
  };
}

export async function authenticateWithPasskey(email?: string): Promise<string> {
  refuseInSessionMode();
  const requestBody = email ? { email } : {};

  const { options, challengeKey } = await post(
    'generateWebauthnAuthenticationOptions',
    requestBody,
  );

  const assertionResponse = await startAuthentication({ optionsJSON: options });

  const result = await post(
    'verifyWebauthnAuthentication',
    { challengeKey, assertionResponse },
  );

  if (!result || typeof result.token !== 'string') {
    throw new Error('Passkey verification did not return a token');
  }
  return result.token;
}

export async function removePasskey(credentialId: string): Promise<void> {
  refuseInSessionMode();
  const idToken = await getIdToken();
  const authHeader = `Bearer ${idToken}`;
  await post('removeWebauthnCredential', { credentialId }, authHeader);
}

export function isPasskeySupported(): boolean {
  return typeof window !== 'undefined'
    && typeof (window as any).PublicKeyCredential !== 'undefined';
}
