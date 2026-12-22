// The silent sign-in through the central login (the Flightbox account of the
// pilot app, odch/flightbox-app): a pilot who is signed in there is signed in
// here without a page. Where the environment configures it
// (centralLogin.webClientId, see tasks/generateServerConfig.js), a visitor
// without a session is sent to the login once per tab with prompt=none; the
// login sends them back to <appUrl>/central-sign-in, with a code if they are
// signed in there and error=login_required otherwise (then the login page
// shows as before). The code is redeemed by the api function
// (functions/centralSignIn) with the PKCE verifier kept here, which answers
// a Firebase custom token (in session mode, firebaseAuth: false, a
// personal session of this instance). Where the environment names the
// pilot app's profile (centralLogin.profileUrl), the request asks for
// pilot-profile:read too: the function then takes the pilot's name, phone
// and aircraft over.
//
// Not for kiosk, guest and on-site links (kt, t, guestOnly), not after the
// pilot signed out here (until the next personal sign-in), not offline and
// only on the origin the login sends back to.
//
// A link with ?signIn=central (the pilot app's "Open Flightbox") asks for
// the sign-in: it is sent without prompt=none, also after a sign-out here
// and in a tab that tried already, so the login signs a pilot signed in
// there in at once and shows its page to anyone else. The parameter is
// taken from the URL before the history reads it, so a reload does not ask
// again.
//
// The pilot app's link carries a sign-in token too (#signInToken=<jwt>,
// in the fragment: it reaches no server, log or Referer): issued by the
// login to the pilot app for this instance, valid 2 minutes and once
// (functions/centralSignIn, POST /auth/central/token). It signs the pilot
// in without the login's session, which an installed pilot app (its own
// cookies) or a browser blocking them does not have. Taken from the URL
// before the history (and Sentry) reads it; when it fails, the sign-in
// above follows.
//
// Where the instance takes the pilot app's profile (profileUrl), the link
// carries a profile token after it (#signInToken=<jwt>&profileToken=<jwt>):
// issued by the login to the pilot app for its profile endpoint, valid 2
// minutes. Once the pilot is signed in here with the token's account (by
// the link or before), the api function reads the pilot app's profile
// with it and takes it over (POST /auth/central/profile), as the silent
// sign-in does: changed in the pilot app from then on, whose profile page
// opens in place of the one here (centralProfileEditUrl).
//
// Where the environment sets centralLoginOnly (tasks/generateServerConfig.js),
// the login page offers this login alone: its button sends the request as
// ?signIn=central does (askCentralSignIn), in place of the e-mail code and
// the passkeys of this instance.
//
// Anyone with an account can have a sign-in token for themselves and send
// the link to someone else, who would be signed in to that account (login
// CSRF): unless this browser last signed in here with the token's account
// (rememberSignedInAccount, a digest of the address), the page first asks
// the visitor to continue as that address, as Google's "Continue as" does
// the first time on a browser.

import getAuthQueryToken, {getGuestOnly, getKioskAuthQueryToken} from './getAuthQueryToken'
import {signInTokenOf} from './authMode'
import {noteRefusal} from './appApi'
import {functionsUrl} from './functionsUrl'

export interface CentralSignInConfig {
  issuer: string
  jwksUri: string
  clientId: string
  redirectUri: string
  profileUrl?: string
}

/** What the api function needs to redeem the login's answer. */
export interface CentralSignInCode {
  code: string
  codeVerifier: string
  nonce: string
}

export type CentralSignInResult = CentralSignInCode | { error: string }

interface StoredRequest {
  state: string
  nonce: string
  verifier: string
  returnTo: string
  at: number
}

interface CallbackParams {
  code: string | null
  state: string | null
  error: string | null
  iss: string | null
}

// As CENTRAL_SIGN_IN_PATH in tasks/generateServerConfig.js; one segment, as
// index.html loads the scripts relative to the path.
export const CALLBACK_PATH = '/central-sign-in'
const AUTHORIZATION_PATH = '/oidc/auth'
// As in functions/centralSignIn: the pilot app's profile for this instance.
const PILOT_PROFILE_SCOPE = 'pilot-profile:read'
// sessionStorage: the request this tab sent, and that it tried once.
const REQUEST_KEY = 'flightbox_centralSignIn'
const TRIED_KEY = 'flightbox_centralSignIn_tried'
// localStorage: the pilot signed out here.
const OFF_KEY = 'flightbox_centralSignIn_off'
// ?signIn=central: the visitor asks to be signed in with the account.
const REQUEST_PARAM = 'signIn'
const REQUEST_VALUE = 'central'
// The login keeps its codes for a minute; a request older than this is stale.
const MAX_REQUEST_AGE_MS = 10 * 60 * 1000
// #signInToken=<jwt>: the pilot app's sign-in token, and after it
// &profileToken=<jwt> where the instance takes the pilot app's profile.
const TOKEN_FRAGMENT_PREFIX = '#signInToken='
const PROFILE_TOKEN_SEPARATOR = '&profileToken='
const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
const MAX_TOKEN_LENGTH = 4096
// localStorage: the account last signed in here, a digest of its address.
const ACCOUNT_KEY = 'flightbox_centralSignIn_account'
const ACCOUNT_DIGEST_PREFIX = 'flightbox-account:'
// As normalizeEmail in functions/auth/signInEmail.js, which the api
// function signs the token's address in with.
const MAX_EMAIL_LENGTH = 254
const EMAIL_PATTERN = /^[a-z0-9!#$%&'*+/=?^_`{|}~.-]+@([a-z0-9-]+\.)+[a-z]{2,}$/

let captured: CallbackParams | null = null
let requested = false
let signInToken: string | null = null
let profileToken: string | null = null

export function centralSignInConfig(): CentralSignInConfig | null {
  return typeof __CENTRAL_SIGN_IN__ !== 'undefined' && __CENTRAL_SIGN_IN__ ? __CENTRAL_SIGN_IN__ : null
}

/**
 * Whether the login page offers the central login alone (centralLoginOnly):
 * only with the silent sign-in configured, whose request its button sends.
 */
export function centralLoginOnly(config: CentralSignInConfig | null = centralSignInConfig()): boolean {
  return config !== null && typeof __CONF__ !== 'undefined' && !!__CONF__ && __CONF__.centralLoginOnly === true
}

// The pilot app's profile page and its aircraft page (odch/flightbox-app,
// apps/web /profile and /profile/aircraft).
const APP_PROFILE_PATH = '/profile'
const APP_AIRCRAFT_PATH = '/profile/aircraft'

// As the functions take the pilot app's URLs (functions/api/http/
// centralLoginConfig.js isHttpsUrl): https, or http on this machine for
// local development. So the web app hands a profile's editing to the pilot
// app wherever the functions keep it the same as the pilot app's
// (functions/pilotApp/domain/appConfig.js profileSyncOf).
const isPilotAppUrl = (url: URL): boolean =>
  url.protocol === 'https:' ||
  (url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1'))

/**
 * Where the pilot changes a profile taken over from the pilot app
 * (centralProfileSyncedAt, set by the silent sign-in and the link,
 * functions/centralSignIn, or by the pilot app's PUT /app/profile,
 * functions/pilotApp/application/updateOwnProfile.js): the pilot app's
 * profile page, on the origin of centralLogin.profileUrl, which opens in
 * place of the profile page here (openCentralProfile). Null for any other
 * profile and where the instance takes no profile over; such a profile is
 * edited here as before.
 */
export function centralProfileEditUrl(
  profile: Record<string, unknown> | null | undefined,
  config: CentralSignInConfig | null = centralSignInConfig()
): string | null {
  return pilotAppPageUrl(APP_PROFILE_PATH, profile, config)
}

/** The movement's aircraft that the wizards' save prompt offers to save. */
export interface AircraftToSave {
  immatriculation: string | null
  aircraftType?: string | null
  mtow?: number | null
  aircraftCategory?: string | null
}

// The id of the add form's heading on the pilot app's aircraft page: the
// browser scrolls there.
const APP_ADD_AIRCRAFT_SECTION = 'add-aircraft'

/**
 * Where «Speichern» of the wizards' save prompt (SaveProfilePrompt) takes
 * the pilot for a profile taken over from the pilot app: the pilot app's
 * aircraft page, its add form filled with the movement's aircraft
 * (?immatriculation=&aircraftType=&mtow=&aircraftCategory=, each value
 * only when the movement has it; odch/flightbox-app, apps/web
 * adapters/inbound/web/ui/profileForm.ts favoritePrefill). The pilot adds
 * it there, and the pilot app sends the profile back. Null wherever
 * centralProfileEditUrl is null, and without an immatriculation; such a
 * profile takes the aircraft here.
 */
export function centralProfileAircraftUrl(
  profile: Record<string, unknown> | null | undefined,
  aircraft: AircraftToSave,
  config: CentralSignInConfig | null = centralSignInConfig()
): string | null {
  if (!aircraft.immatriculation) {
    return null
  }
  const page = pilotAppPageUrl(APP_AIRCRAFT_PATH, profile, config)
  if (page === null) {
    return null
  }
  const url = new URL(page)
  url.searchParams.append('immatriculation', aircraft.immatriculation)
  if (aircraft.aircraftType) {
    url.searchParams.append('aircraftType', aircraft.aircraftType)
  }
  if (typeof aircraft.mtow === 'number' && Number.isFinite(aircraft.mtow) && aircraft.mtow > 0) {
    url.searchParams.append('mtow', String(aircraft.mtow))
  }
  if (aircraft.aircraftCategory) {
    url.searchParams.append('aircraftCategory', aircraft.aircraftCategory)
  }
  url.hash = APP_ADD_AIRCRAFT_SECTION
  return url.toString()
}

function pilotAppPageUrl(
  path: string,
  profile: Record<string, unknown> | null | undefined,
  config: CentralSignInConfig | null
): string | null {
  if (!config || !config.profileUrl || !profile || typeof profile.centralProfileSyncedAt !== 'string') {
    return null
  }
  try {
    const url = new URL(path, config.profileUrl)
    return isPilotAppUrl(url) ? url.toString() : null
  } catch (e) {
    return null
  }
}

/**
 * Opens the pilot app's profile page (centralProfileEditUrl) in place of
 * the profile page here: back leads to where the pilot opened it from.
 */
export function openCentralProfile(url: string, win: Window = window): void {
  win.location.replace(url)
}

function readRequest(win: Window): StoredRequest | null {
  try {
    const value = JSON.parse(win.sessionStorage.getItem(REQUEST_KEY) || 'null')
    if (value && typeof value.state === 'string' && typeof value.nonce === 'string'
      && typeof value.verifier === 'string' && typeof value.at === 'number') {
      return {...value, returnTo: typeof value.returnTo === 'string' ? value.returnTo : ''}
    }
  } catch (e) {
    // Storage blocked or garbled: no request.
  }
  return null
}

function removeRequest(win: Window): void {
  try {
    win.sessionStorage.removeItem(REQUEST_KEY)
  } catch (e) {
    // Storage blocked: nothing stored.
  }
}

// Only a route of the app's hash history.
const hashRoute = (value: string): string => (/^#\/[^\s]*$/.test(value) ? value : '')

const jwtOrNull = (value: string | undefined): string | null =>
  value !== undefined && value.length <= MAX_TOKEN_LENGTH && JWT.test(value) ? value : null

/**
 * Takes ?signIn=central and #signInToken=<jwt>[&profileToken=<jwt>] from
 * the URL before the history reads it (history.ts): remembers for this
 * page that the visitor asked to be signed in and the tokens, and removes
 * them, keeping the rest of the URL (the tokens' fragment entirely, also a
 * malformed one). A profile token only beside a sign-in token.
 */
export function captureCentralSignInRequest(win: Window = window): void {
  const params = new URLSearchParams(win.location.search)
  requested = params.get(REQUEST_PARAM) === REQUEST_VALUE
  const withToken = win.location.hash.startsWith(TOKEN_FRAGMENT_PREFIX)
  const parts = withToken ? win.location.hash.slice(TOKEN_FRAGMENT_PREFIX.length).split(PROFILE_TOKEN_SEPARATOR) : []
  signInToken = parts.length <= 2 ? jwtOrNull(parts[0]) : null
  profileToken = signInToken ? jwtOrNull(parts[1]) : null
  if (!requested && !withToken) {
    return
  }
  params.delete(REQUEST_PARAM)
  const search = params.toString()
  const hash = withToken ? '' : win.location.hash
  win.history.replaceState(win.history.state, '', `${win.location.pathname}${search ? `?${search}` : ''}${hash}`)
}

// Whether the link's tokens count on this page: with config, on the
// configured origin, not on kiosk, guest and on-site links.
function takesLinkTokens(win: Window, config: CentralSignInConfig | null): config is CentralSignInConfig {
  if (!config) {
    return false
  }
  try {
    if (win.location.origin !== new URL(config.redirectUri).origin) {
      return false
    }
  } catch (e) {
    return false
  }
  const location = win.location
  return !getKioskAuthQueryToken(location) && !getAuthQueryToken(location) && !getGuestOnly(location)
}

/**
 * The pilot app's sign-in token this page was opened with, once; null
 * without one, without config, elsewhere than on the configured origin and
 * for kiosk, guest and on-site links.
 */
export function takeCentralSignInToken(
  win: Window = window,
  config: CentralSignInConfig | null = centralSignInConfig()
): string | null {
  const token = signInToken
  signInToken = null
  return token && takesLinkTokens(win, config) ? token : null
}

/**
 * The pilot app's profile token this page was opened with, once; null
 * without one, where the instance takes no profile (no profileUrl), and
 * where takeCentralSignInToken hands out none.
 */
export function takeCentralProfileToken(
  win: Window = window,
  config: CentralSignInConfig | null = centralSignInConfig()
): string | null {
  const token = profileToken
  profileToken = null
  return token && takesLinkTokens(win, config) && config.profileUrl ? token : null
}

function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const email = value.trim().toLowerCase()
  return email.length <= MAX_EMAIL_LENGTH && EMAIL_PATTERN.test(email) ? email : null
}

/**
 * The address a token of the pilot app's link is for: the account the
 * sign-in token signs in, to ask the visitor before redeeming it; the
 * account whose profile the profile token hands over. Null without a
 * verified, usable one. Read without checking the signature, which the api
 * function does: a forged token shows an address here but signs no one in
 * and changes no profile.
 */
export function linkTokenEmail(token: string): string | null {
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    // The address is ASCII (EMAIL_PATTERN): no need to decode UTF-8.
    const claims = JSON.parse(atob(payload))
    return claims && claims.email_verified === true ? normalizeEmail(claims.email) : null
  } catch (e) {
    return null
  }
}

/** Whether a token of the pilot app's link is for the account of `email`. */
export function isLinkTokenFor(token: string, email: unknown): boolean {
  const tokenEmail = linkTokenEmail(token)
  return tokenEmail !== null && tokenEmail === normalizeEmail(email)
}

async function accountDigest(email: string, win: Window): Promise<string> {
  const data = new TextEncoder().encode(`${ACCOUNT_DIGEST_PREFIX}${email}`)
  return base64url(new Uint8Array(await win.crypto.subtle.digest('SHA-256', data)))
}

/**
 * A personal sign-in here (also a restored session): remembers its account
 * in this browser, so the pilot app's sign-in token for it signs in without
 * asking. Kept after a sign-out.
 */
export async function rememberSignedInAccount(email: unknown, win: Window = window): Promise<void> {
  const normalized = normalizeEmail(email)
  if (!normalized) {
    return
  }
  try {
    win.localStorage.setItem(ACCOUNT_KEY, await accountDigest(normalized, win))
  } catch (e) {
    // Storage or crypto blocked: the sign-in token then asks each time.
  }
}

/** Whether this browser last signed in here with the account of this address. */
export async function isRememberedAccount(email: string, win: Window = window): Promise<boolean> {
  try {
    const remembered = win.localStorage.getItem(ACCOUNT_KEY)
    return remembered !== null && remembered === await accountDigest(email, win)
  } catch (e) {
    return false
  }
}

/**
 * Takes the login's answer from the URL before the history reads it
 * (history.ts): on CALLBACK_PATH, keeps code, state, error and iss for
 * takeCentralSignInCallback and replaces the URL with the route the pilot
 * was on, so the code is in no history entry.
 */
export function captureCentralSignInCallback(win: Window = window): void {
  if (win.location.pathname !== CALLBACK_PATH) {
    return
  }
  const params = new URLSearchParams(win.location.search)
  captured = {
    code: params.get('code'),
    state: params.get('state'),
    error: params.get('error'),
    iss: params.get('iss'),
  }
  const request = readRequest(win)
  win.history.replaceState(null, '', `/${request ? hashRoute(request.returnTo) : ''}`)
}

/**
 * The login's answer for this tab's request, once; null when the page was
 * not opened by the login. {error} when the login signed no one in or the
 * answer does not match the request (state, issuer, age).
 */
export function takeCentralSignInCallback(
  win: Window = window,
  config: CentralSignInConfig | null = centralSignInConfig(),
  now: number = Date.now()
): CentralSignInResult | null {
  const callback = captured
  captured = null
  if (!callback) {
    return null
  }
  const request = readRequest(win)
  removeRequest(win)
  if (!config || !request || !callback.state || callback.state !== request.state
    || now - request.at > MAX_REQUEST_AGE_MS || now < request.at) {
    return {error: 'state_mismatch'}
  }
  // RFC 9207: the login names itself.
  if (callback.iss !== config.issuer) {
    return {error: 'issuer_mismatch'}
  }
  if (callback.error || !callback.code) {
    return {error: callback.error || 'no_code'}
  }
  return {code: callback.code, codeVerifier: request.verifier, nonce: request.nonce}
}

/**
 * Whether to send this visitor to the login (see the top of this file);
 * `asked`: the page was opened with ?signIn=central.
 */
export function shouldStartCentralSignIn(
  win: Window = window,
  config: CentralSignInConfig | null = centralSignInConfig(),
  asked: boolean = requested
): boolean {
  if (!config) {
    return false
  }
  try {
    const tried = win.sessionStorage.getItem(TRIED_KEY) !== null
    const off = win.localStorage.getItem(OFF_KEY) !== null
    if (win.location.origin !== new URL(config.redirectUri).origin
      || win.navigator.onLine === false
      || !win.crypto || !win.crypto.subtle
      || (!asked && (tried || off))) {
      return false
    }
  } catch (e) {
    // Storage blocked: the answer could not be matched.
    return false
  }
  const location = win.location
  return !getKioskAuthQueryToken(location) && !getAuthQueryToken(location) && !getGuestOnly(location)
}

function base64url(bytes: Uint8Array): string {
  let binary = ''
  bytes.forEach(byte => {
    binary += String.fromCharCode(byte)
  })
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const randomString = (win: Window): string => base64url(win.crypto.getRandomValues(new Uint8Array(32)))

/**
 * Sends the visitor to the login (prompt=none unless `asked`: then the
 * login shows its page to a visitor not signed in there), keeping state,
 * nonce, the PKCE verifier and the current route for the answer. Marks the
 * tab as tried first, so a failing login cannot loop.
 */
export async function startCentralSignIn(
  win: Window = window,
  config: CentralSignInConfig | null = centralSignInConfig(),
  now: number = Date.now(),
  asked: boolean = requested
): Promise<void> {
  if (!config) {
    throw new Error('No central sign-in configured')
  }
  const state = randomString(win)
  const nonce = randomString(win)
  const verifier = randomString(win)
  const digest = await win.crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  const request: StoredRequest = {state, nonce, verifier, returnTo: hashRoute(win.location.hash), at: now}
  win.sessionStorage.setItem(TRIED_KEY, '1')
  win.sessionStorage.setItem(REQUEST_KEY, JSON.stringify(request))
  const url = new URL(`${config.issuer}${AUTHORIZATION_PATH}`)
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: config.profileUrl ? `openid email ${PILOT_PROFILE_SCOPE}` : 'openid email',
    ...(asked ? {} : {prompt: 'none'}),
    state,
    nonce,
    code_challenge: base64url(new Uint8Array(digest)),
    code_challenge_method: 'S256',
  }).toString()
  win.location.assign(url.toString())
}

/**
 * The login page's button where the central login is the only one
 * (centralLoginOnly): the request without prompt=none, also after a
 * sign-out here and in a tab that tried already, as ?signIn=central.
 */
export function askCentralSignIn(
  win: Window = window,
  config: CentralSignInConfig | null = centralSignInConfig(),
  now: number = Date.now()
): Promise<void> {
  return startCentralSignIn(win, config, now, true)
}

/** The pilot signed out here: no silent sign-in until they sign in again. */
export function turnOffCentralSignIn(win: Window = window): void {
  try {
    win.localStorage.setItem(OFF_KEY, '1')
  } catch (e) {
    // Storage blocked: then the silent sign-in does not run either.
  }
}

/** A personal sign-in here: the silent sign-in may run again. */
export function allowCentralSignIn(win: Window = window): void {
  try {
    win.localStorage.removeItem(OFF_KEY)
  } catch (e) {
    // Storage blocked: nothing stored.
  }
}

const apiUrl = (path: string): string =>
  functionsUrl(`api${path}`)

// Posts to the api function's sign-in route; what the build's mode signs
// in with (util/authMode.ts signInTokenOf): its Firebase custom token, or
// in session mode (firebaseAuth: false) its personal session. An answer
// of the other mode answers no token. The messages name the answer,
// never what was sent.
async function postSignIn(path: string, body: object): Promise<string> {
  const response = await fetch(apiUrl(path), {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    throw new Error(`Central sign-in answered ${response.status}`)
  }
  const token = signInTokenOf(await response.json())
  if (token === undefined) {
    throw new Error('Central sign-in answered no token')
  }
  return token
}

/**
 * Redeems the login's code at the api function: a Firebase custom token,
 * or the session token in session mode.
 */
export function exchangeCentralSignInCode(code: CentralSignInCode): Promise<string> {
  return postSignIn('/auth/central', code)
}

/** Redeems the pilot app's sign-in token at the api function, likewise. */
export function redeemCentralSignInToken(token: string): Promise<string> {
  return postSignIn('/auth/central/token', {token})
}

/**
 * Takes the pilot app's profile over for the pilot signed in here with
 * the profile token of the link (POST /auth/central/profile, with the
 * session's Firebase ID token): whether the profile is the pilot app's now.
 * Rejects when the function refuses or cannot be reached; the message
 * names the answer, never a token.
 */
export async function takeOverCentralProfile(idToken: string, token: string): Promise<boolean> {
  const response = await fetch(apiUrl('/auth/central/profile'), {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Authorization: `Bearer ${idToken}`},
    body: JSON.stringify({token}),
  })
  noteRefusal(response.status, idToken)
  if (!response.ok) {
    throw new Error(`Profile take-over answered ${response.status}`)
  }
  const answer = await response.json()
  return Boolean(answer) && answer.applied === true
}
