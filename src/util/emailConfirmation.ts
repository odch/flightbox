export interface EmailConfirmationSession {
  uid?: string;
  email?: string | null;
  emailVerified?: unknown;
  guest?: boolean;
  kiosk?: boolean;
}

/**
 * Whether the session must confirm its address with an e-mail code before
 * it may list, record or change its movements. Where logins are personal
 * (loginForm 'email') only a verified address owns movements (database
 * rules and API), and an account made by an earlier code sign-in may never
 * have been verified, e.g. one that signs in by passkey or keeps an old
 * session. Never for the shared guest and kiosk sessions, nor where logins
 * are shared (everybody reads every movement there).
 */
export function needsEmailConfirmation(authData: EmailConfirmationSession | null | undefined): boolean {
  if (typeof __CONF__ === 'undefined' || !__CONF__ || __CONF__.loginForm !== 'email') {
    return false;
  }
  return !!authData
    && authData.guest !== true
    && authData.kiosk !== true
    && typeof authData.email === 'string'
    && authData.email !== ''
    && authData.emailVerified !== true;
}
