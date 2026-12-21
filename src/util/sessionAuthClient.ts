// Session mode (firebaseAuth: false): the web app signs in with the
// instance's own sessions (functions/sessions) instead of Firebase
// Authentication. Only the facade (./firebase.ts) loads this module, and
// only in a build of session mode.
//
// - The sign-ins (the `auth` function for guest and kiosk, the central
//   sign-in of the api function, Cypress' test e-mail) answer an opaque
//   sessionToken; authenticate(token, shared) asks the server who it is
//   (GET /users/me/session, functions/account) and keeps it with that
//   identity (no secret: uid, address, kind): a personal session in
//   localStorage, a shared one (guest, kiosk) in sessionStorage, which
//   does not outlive the browser session. A sign-in replaces the session
//   kept before and ends that one at the server (best effort). Never in
//   the URL, never logged.
// - watchAuthState: at the start the kept identity at once (as Firebase
//   tells its persisted user), verified with the server in the background,
//   then every change; a sign-in or sign-out of a personal session in
//   another tab is followed (the storage event of localStorage).
// - A 401, to that request or to any request of the app API with the
//   kept token (util/appApi.ts noteRefusal), means the session is over:
//   it is forgotten and the watchers are told null, once. A 5xx, a
//   timeout or a network error is an outage, no sign-out: the token stays
//   (the app's requests go on with it) and the identity is asked again
//   until the server answers.
// - unauth: POST /auth/session/sign-out with the token, then forgets it,
//   also when the request fails.
// - The e-mail code and passkeys are not available (centralLoginOnly and
//   passkeysEnabled: false, which firebaseAuth: false requires).
import { AppApiError, appApiRequest, setUnauthorizedListener } from './appApi';
import type { AuthStateCallback, AuthUser } from './authClient';
import { shareSessionAnswer } from './sessionAnswer';

const STORAGE_KEY = 'flightbox_session';

// The first answer waits for a cold start of the function, not longer
const IDENTITY_TIMEOUT_MS = 15000;
// After an outage the identity is asked again after these delays, then
// every last one
const RETRY_DELAYS_MS = [5000, 10000, 20000, 30000];

export interface SessionUser extends AuthUser {
  // 'personal', 'guest' or 'kiosk'
  kind: string;
}

// What is kept in storage, as JSON: the token and the identity the server
// answered for it (null while not known)
interface Stored {
  token: string;
  user: SessionUser | null;
}

interface Kept extends Stored {
  shared: boolean;
}

class NotAvailableError extends Error {
  constructor(what: string) {
    super(`${what} not available where the instance signs in with its own sessions`);
    this.name = 'NotAvailableError';
  }
}

// The kept session in memory: the token (also while its identity is not
// known, e.g. during an outage) and the identity the server answered
let token: string | null = null;
let shared = false;
let user: SessionUser | null = null;
let loaded = false;

const watchers: AuthStateCallback[] = [];
// What the watchers were told last; undefined before the first
let told: SessionUser | null | undefined;
let toldToken: string | null = null;
let restoring = false;

let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retries = 0;

const storageOf = (sharedSession: boolean): Storage | null => {
  try {
    return sharedSession ? window.sessionStorage : window.localStorage;
  } catch (e) {
    return null;
  }
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

// The user of an identity (of GET /users/me/session, or kept), or null for
// a malformed one; never the token
function userOf(identity: unknown): SessionUser | null {
  if (!isObject(identity) || typeof identity.uid !== 'string' || identity.uid === ''
    || !(identity.email === null || typeof identity.email === 'string')
    || typeof identity.kind !== 'string') {
    return null;
  }
  return {
    uid: identity.uid,
    email: identity.email,
    emailVerified: identity.emailVerified === true,
    kind: identity.kind,
  };
}

// A stored value, or null for none or a malformed one
function parseStored(value: unknown): Stored | null {
  if (typeof value !== 'string' || value === '') {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(value);
    if (!isObject(parsed) || typeof parsed.token !== 'string' || parsed.token === '') {
      return null;
    }
    return { token: parsed.token, user: userOf(parsed.user) };
  } catch (e) {
    return null;
  }
}

function readStored(sharedSession: boolean): Stored | null {
  try {
    return parseStored(storageOf(sharedSession)?.getItem(STORAGE_KEY));
  } catch (e) {
    return null;
  }
}

// The session of this tab: a shared one first (sessionStorage is the tab's)
function readKept(): Kept | null {
  const sharedStored = readStored(true);
  if (sharedStored) {
    return { ...sharedStored, shared: true };
  }
  const personalStored = readStored(false);
  return personalStored ? { ...personalStored, shared: false } : null;
}

function writeStored(sharedSession: boolean, value: Stored | null): void {
  try {
    const storage = storageOf(sharedSession);
    if (!storage) {
      return;
    }
    if (value === null) {
      storage.removeItem(STORAGE_KEY);
    } else {
      storage.setItem(STORAGE_KEY, JSON.stringify({ token: value.token, user: value.user }));
    }
  } catch (e) {
    // Storage blocked or full: the session lasts as long as the page
  }
}

// A sign-in replaces any session kept before, of either kind (as Firebase
// moves its user between its persistences)
function keep(kept: Kept): void {
  writeStored(!kept.shared, null);
  writeStored(kept.shared, kept);
}

// Removes `forgotten` wherever it is kept, and nothing else
function removeKept(forgotten: string): void {
  [true, false].forEach(sharedSession => {
    if (readStored(sharedSession)?.token === forgotten) {
      writeStored(sharedSession, null);
    }
  });
}

// Ends `ended` at the server, best effort: a session the client dropped
// (replaced by a sign-in, or not taken) is not left valid until it
// expires. A failure is not told; the server ends it at its expiry.
function endAtServer(ended: string): void {
  appApiRequest('POST', 'auth/session/sign-out', ended, undefined, { timeoutMs: IDENTITY_TIMEOUT_MS })
    .catch(() => undefined);
}

function ensureLoaded(): void {
  if (loaded) {
    return;
  }
  loaded = true;
  const kept = readKept();
  if (kept) {
    token = kept.token;
    shared = kept.shared;
    user = kept.user;
  }
}

const sameUser = (a: SessionUser | null | undefined, b: SessionUser): boolean =>
  !!a && a.uid === b.uid && a.email === b.email && a.emailVerified === b.emailVerified && a.kind === b.kind;

function tell(next: SessionUser | null): void {
  if (next === null ? told === null : (toldToken === token && sameUser(told, next))) {
    return;
  }
  told = next;
  toldToken = next ? token : null;
  watchers.slice().forEach(watcher => watcher(next));
}

function cancelRetry(): void {
  if (retryTimer !== null) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  retries = 0;
}

// Forgets the session of `ended` (none when another one is kept by now)
// and tells null
function forget(ended: string): void {
  if (token !== ended) {
    return;
  }
  removeKept(ended);
  token = null;
  shared = false;
  user = null;
  cancelRetry();
  tell(null);
}

// Who the server says `bearer` is. Rejects with the AppApiError of a
// refusal (401: no session), any other failure as it came.
// The answer is shared with the next load of the session flags for the
// same token (modules/auth/remote.ts loadSession), which would otherwise
// ask the same route again right after.
async function identify(bearer: string): Promise<SessionUser> {
  const request = appApiRequest('GET', 'users/me/session', bearer, undefined, {
    timeoutMs: IDENTITY_TIMEOUT_MS,
  });
  shareSessionAnswer(bearer, request);
  const answer = await request;
  const identified = userOf(answer.identity);
  if (!identified) {
    // Functions of Firebase mode, or a broken answer: a server error, asked
    // again like an outage
    throw new Error('Session answer without identity');
  }
  return identified;
}

const isRefusal = (error: unknown): boolean => error instanceof AppApiError && error.status === 401;

function scheduleRetry(pending: string): void {
  if (retryTimer !== null) {
    return;
  }
  const delay = RETRY_DELAYS_MS[Math.min(retries, RETRY_DELAYS_MS.length - 1)];
  retries += 1;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    // Changed meanwhile (signed out or in elsewhere, storage cleared)
    const kept = readKept();
    if (token !== pending || !kept || kept.token !== pending) {
      forget(pending);
      return;
    }
    resolveIdentity(pending);
  }, delay);
}

// Asks the server who the kept `pending` token is and tells the watchers:
// the user, null after a refusal, nothing during an outage (asked again)
function resolveIdentity(pending: string): void {
  identify(pending).then(identified => {
    if (token !== pending) {
      return;
    }
    cancelRetry();
    user = identified;
    // The identity kept with the token follows the server's
    const kept = readKept();
    if (kept && kept.token === pending && !sameUser(kept.user, identified)) {
      writeStored(kept.shared, { token: pending, user: identified });
    }
    tell(identified);
  }, error => {
    if (token !== pending) {
      return;
    }
    if (isRefusal(error)) {
      forget(pending);
      return;
    }
    scheduleRetry(pending);
  });
}

function restore(): void {
  if (restoring || told !== undefined) {
    return;
  }
  restoring = true;
  ensureLoaded();
  if (token === null) {
    tell(null);
    return;
  }
  const pending = token;
  // Verified in the background: a 401 signs out, an outage keeps the
  // session (asked again until the server answers)
  resolveIdentity(pending);
  if (user !== null && token === pending) {
    // The kept identity at once, as Firebase tells its persisted user, so
    // that an outage does not hold the app on its loading screen
    tell(user);
  }
}

// Another tab signed a personal session in or out (localStorage). A tab
// with a shared session keeps it: that is the tab's own.
function onStorage(event: StorageEvent): void {
  if (event.key !== null && event.key !== STORAGE_KEY) {
    return;
  }
  try {
    if (event.storageArea !== window.localStorage) {
      return;
    }
  } catch (e) {
    return;
  }
  ensureLoaded();
  if (shared) {
    return;
  }
  const next = event.key === null ? null : parseStored(event.newValue);
  if (!next) {
    // Signed out there, at the server too: forgotten here alone
    if (token !== null) {
      forget(token);
    }
    return;
  }
  if (next.token === token) {
    // The identity of the same session, as the server answered it there
    if (next.user && !sameUser(user, next.user)) {
      user = next.user;
      tell(next.user);
    }
    return;
  }
  // Signed in there: the identity it was verified with there, else the
  // server's once it answers
  cancelRetry();
  token = next.token;
  shared = false;
  user = next.user;
  if (next.user) {
    tell(next.user);
  } else {
    resolveIdentity(next.token);
  }
}

// Back online: ask again at once after an outage
function onOnline(): void {
  if (retryTimer !== null && token !== null) {
    const pending = token;
    clearTimeout(retryTimer);
    retryTimer = null;
    resolveIdentity(pending);
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', onStorage);
  window.addEventListener('online', onOnline);
}

setUnauthorizedListener(refused => {
  ensureLoaded();
  forget(refused);
});

export function watchAuthState(callback: AuthStateCallback): void {
  watchers.push(callback);
  if (told !== undefined) {
    callback(told);
    return;
  }
  restore();
}

export async function authenticate(sessionToken: string, sharedSession = false): Promise<SessionUser> {
  if (typeof sessionToken !== 'string' || sessionToken === '') {
    throw new Error('No session token');
  }
  ensureLoaded();
  let identified: SessionUser;
  try {
    identified = await identify(sessionToken);
  } catch (e) {
    // Not taken: unless the server refused it (then it is no session), it
    // is ended there
    if (!isRefusal(e)) {
      endAtServer(sessionToken);
    }
    throw e;
  }
  cancelRetry();
  // The sessions this one replaces: here, and kept in either storage
  const replaced = new Set([token, readStored(true)?.token, readStored(false)?.token]);
  keep({ token: sessionToken, shared: sharedSession, user: identified });
  replaced.forEach(old => {
    if (old && old !== sessionToken) {
      endAtServer(old);
    }
  });
  token = sessionToken;
  shared = sharedSession;
  user = identified;
  tell(identified);
  return identified;
}

export function requestSignInCode(_email: string, _airportName: string, _themeColor: string, _language: string)
  : Promise<void> {
  return Promise.reject(new NotAvailableError('Sign-in codes are'));
}

export function verifyOtpCode(_email: string, _code: string): Promise<string> {
  return Promise.reject(new NotAvailableError('Sign-in codes are'));
}

export async function unauth(): Promise<void> {
  ensureLoaded();
  const ending = token;
  if (ending === null) {
    return;
  }
  try {
    await appApiRequest('POST', 'auth/session/sign-out', ending, undefined, { timeoutMs: IDENTITY_TIMEOUT_MS });
  } catch (e) {
    // Forgotten here all the same; the server ends it at its expiry
  }
  forget(ending);
}

export function getIdToken(): Promise<string> {
  ensureLoaded();
  return token !== null ? Promise.resolve(token) : Promise.reject(new Error('Not signed in'));
}

export function isSignedIn(): boolean {
  return user !== null;
}

export function currentUid(): string | null {
  return user ? user.uid : null;
}
