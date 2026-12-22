import {webcrypto, createHash} from 'crypto'
import {
  allowCentralSignIn,
  askCentralSignIn,
  askForCentralProfile,
  captureCentralSignInCallback,
  captureCentralSignInRequest,
  centralProfileAircraftUrl,
  centralProfileEditUrl,
  CentralSignInConfig,
  exchangeCentralSignInCode,
  isRememberedAccount,
  redeemCentralSignInToken,
  rememberSignedInAccount,
  linkTokenEmail,
  openCentralProfile,
  shouldAskForCentralProfile,
  shouldStartCentralSignIn,
  startCentralSignIn,
  takeCentralSignInCallback,
  takeCentralProfileCallback,
  takeCentralProfileToken,
  takeCentralSignInToken,
  takeOverCentralProfile,
  isLinkTokenFor,
  centralLoginOnly,
  turnOffCentralSignIn,
  wantsCentralProfile
} from './centralSignIn'

const CONFIG: CentralSignInConfig = {
  issuer: 'https://app.dev.flightbox.aero',
  jwksUri: 'https://app.dev.flightbox.aero/oidc/jwks',
  clientId: 'flightbox-web-lsze-test',
  redirectUri: 'https://lsze-test.web.app/central-sign-in',
}

const memoryStorage = () => {
  const values = new Map<string, string>()
  return {
    getItem: (key: string) => (values.has(key) ? values.get(key)! : null),
    setItem: (key: string, value: string) => values.set(key, String(value)),
    removeItem: (key: string) => values.delete(key),
  }
}

// A browser tab: its URL, storage and crypto; replaceState changes the URL
// like the browser, assign and replace are noted.
function fakeWindow(href = 'https://lsze-test.web.app/#/', {online = true, sessionStorage = memoryStorage(), localStorage = memoryStorage()} = {}) {
  const location: any = {
    assign: (target: string) => {
      win.assigned = target
    },
    replace: (target: string) => {
      win.replaced = target
    },
  }
  const win: any = {
    sessionStorage,
    localStorage,
    navigator: {onLine: online},
    crypto: webcrypto,
    location,
    assigned: null as string | null,
    replaced: null as string | null,
    // The globals, as they are when they are called (fakes included)
    fetch: (...args: unknown[]) => (global as any).fetch(...args),
    setTimeout: (...args: unknown[]) => (global as any).setTimeout(...args),
    clearTimeout: (...args: unknown[]) => (global as any).clearTimeout(...args),
    AbortController,
    AbortSignal,
  }
  const setUrl = (value: string) => {
    const url = new URL(value, location.href)
    Object.assign(location, {
      href: url.href,
      origin: url.origin,
      pathname: url.pathname,
      search: url.search,
      hash: url.hash,
    })
  }
  setUrl(href)
  win.history = {replaceState: (state: unknown, title: string, url: string) => setUrl(url)}
  return win as Window & {assigned: string | null; replaced: string | null}
}

// The tab is sent to the login; returns the authorization request.
async function start(win: Window & {assigned: string | null}, config: CentralSignInConfig = CONFIG, asked = false) {
  await startCentralSignIn(win, config, 1_000_000, asked)
  return new URL(win.assigned!)
}

// The login sends the tab back: the same storage, a new page.
function comeBack(from: Window, query: string) {
  const win = fakeWindow(`${CONFIG.redirectUri}?${query}`, {
    sessionStorage: (from as any).sessionStorage,
    localStorage: (from as any).localStorage,
  })
  captureCentralSignInCallback(win)
  return win
}

describe('util/centralSignIn', () => {
  describe('centralProfileEditUrl', () => {
    const WITH_PROFILE = {...CONFIG, profileUrl: 'https://app.dev.flightbox.aero/flightbox/profile'}
    const SYNCED = {firstname: 'Erika', centralProfileSyncedAt: '2026-12-13T10:00:00.000Z'}

    it('names the pilot app\'s profile page for a profile taken over from it', () => {
      expect(centralProfileEditUrl(SYNCED, WITH_PROFILE)).toBe('https://app.dev.flightbox.aero/profile')
    })

    it('is null for any other profile, and where the instance takes no profile over', () => {
      expect(centralProfileEditUrl({firstname: 'Erika'}, WITH_PROFILE)).toBeNull()
      expect(centralProfileEditUrl({centralProfileSyncedAt: 1}, WITH_PROFILE)).toBeNull()
      expect(centralProfileEditUrl(undefined, WITH_PROFILE)).toBeNull()
      expect(centralProfileEditUrl(SYNCED, CONFIG)).toBeNull()
      expect(centralProfileEditUrl(SYNCED, null)).toBeNull()
      expect(centralProfileEditUrl(SYNCED, {...CONFIG, profileUrl: 'http://app.example.ch/flightbox/profile'})).toBeNull()
      expect(centralProfileEditUrl(SYNCED, {...CONFIG, profileUrl: 'not a url'})).toBeNull()
      expect(centralProfileEditUrl(SYNCED, {...CONFIG, profileUrl: 'http://localhost.example.ch/flightbox/profile'}))
        .toBeNull()
    })

    it('opens a pilot app on this machine over http, as the functions take it (local development)', () => {
      expect(centralProfileEditUrl(SYNCED, {...CONFIG, profileUrl: 'http://localhost:3000/flightbox/profile'}))
        .toBe('http://localhost:3000/profile')
      expect(centralProfileEditUrl(SYNCED, {...CONFIG, profileUrl: 'http://127.0.0.1:3000/flightbox/profile'}))
        .toBe('http://127.0.0.1:3000/profile')
    })
  })

  // The save prompt's «Speichern» for a profile taken over from the pilot
  // app (SaveProfilePrompt): its aircraft page, the form «Flugzeug
  // hinzufügen» filled with the movement's aircraft, where the pilot adds
  // it; the pilot app then sends the profile to every instance.
  describe('centralProfileAircraftUrl', () => {
    const WITH_PROFILE = {...CONFIG, profileUrl: 'https://app.dev.flightbox.aero/flightbox/profile'}
    const SYNCED = {firstname: 'Erika', centralProfileSyncedAt: '2026-12-13T10:00:00.000Z'}
    // The movement's aircraft.
    const AIRCRAFT = {immatriculation: 'HBXYZ', aircraftType: 'C172', mtow: 1043, aircraftCategory: 'Flugzeug'}
    const PAGE = 'https://app.dev.flightbox.aero/profile/aircraft'
    // The fragment is the id of the form's heading: the browser scrolls there.
    const FILLED = `${PAGE}?immatriculation=HBXYZ&aircraftType=C172&mtow=1043&aircraftCategory=Flugzeug#add-aircraft`

    afterEach(() => {
      delete (global as any).__CENTRAL_SIGN_IN__
    })

    it('opens the pilot app\'s aircraft form filled with the movement\'s aircraft for a profile taken over from it', () => {
      expect(centralProfileAircraftUrl(SYNCED, AIRCRAFT, WITH_PROFILE)).toBe(FILLED)
    })

    it('names the values in this order, whatever the order of the aircraft\'s fields', () => {
      const shuffled = {aircraftCategory: 'Flugzeug', mtow: 1043, aircraftType: 'C172', immatriculation: 'HBXYZ'}
      expect(centralProfileAircraftUrl(SYNCED, shuffled, WITH_PROFILE)).toBe(FILLED)
    })

    // Each value only when the movement has it: not null, not empty, the
    // MTOW a number above 0 (the wizard's number field takes 0, which is no
    // MTOW: the pilot fills it in there).
    it.each([
      ['the immatriculation alone', {immatriculation: 'HBXYZ'}, 'immatriculation=HBXYZ'],
      ['null values', {immatriculation: 'HBXYZ', aircraftType: null, mtow: null, aircraftCategory: null},
        'immatriculation=HBXYZ'],
      ['empty values', {immatriculation: 'HBXYZ', aircraftType: '', aircraftCategory: ''}, 'immatriculation=HBXYZ'],
      ['no MTOW', {immatriculation: 'HBXYZ', aircraftType: 'C172', aircraftCategory: 'Flugzeug'},
        'immatriculation=HBXYZ&aircraftType=C172&aircraftCategory=Flugzeug'],
      ['an MTOW of 0', {...AIRCRAFT, mtow: 0}, 'immatriculation=HBXYZ&aircraftType=C172&aircraftCategory=Flugzeug'],
      ['the MTOW alone', {immatriculation: 'HBXYZ', mtow: 1043}, 'immatriculation=HBXYZ&mtow=1043'],
    ])('names only the values the movement has: %s', (label, aircraft, query) => {
      expect(centralProfileAircraftUrl(SYNCED, aircraft, WITH_PROFILE)).toBe(`${PAGE}?${query}#add-aircraft`)
    })

    it('encodes the values (URLSearchParams)', () => {
      const aircraft = {
        immatriculation: 'HBXYZ',
        aircraftType: 'C 172/B&x',
        aircraftCategory: 'Ultraleichtflugzeug (3-Achsen gesteuert)',
      }
      expect(centralProfileAircraftUrl(SYNCED, aircraft, WITH_PROFILE)).toBe(`${PAGE}?immatriculation=HBXYZ`
        + '&aircraftType=C+172%2FB%26x&aircraftCategory=Ultraleichtflugzeug+%283-Achsen+gesteuert%29#add-aircraft')
    })

    it('is null without an immatriculation', () => {
      expect(centralProfileAircraftUrl(SYNCED, {...AIRCRAFT, immatriculation: ''}, WITH_PROFILE)).toBeNull()
      expect(centralProfileAircraftUrl(SYNCED, {...AIRCRAFT, immatriculation: null}, WITH_PROFILE)).toBeNull()
    })

    it('is null for any other profile, and where the instance takes no profile over', () => {
      expect(centralProfileAircraftUrl({firstname: 'Erika'}, AIRCRAFT, WITH_PROFILE)).toBeNull()
      expect(centralProfileAircraftUrl({centralProfileSyncedAt: 1}, AIRCRAFT, WITH_PROFILE)).toBeNull()
      expect(centralProfileAircraftUrl(undefined, AIRCRAFT, WITH_PROFILE)).toBeNull()
      expect(centralProfileAircraftUrl(null, AIRCRAFT, WITH_PROFILE)).toBeNull()
      expect(centralProfileAircraftUrl(SYNCED, AIRCRAFT, CONFIG)).toBeNull()
      expect(centralProfileAircraftUrl(SYNCED, AIRCRAFT, null)).toBeNull()
      expect(centralProfileAircraftUrl(SYNCED, AIRCRAFT,
        {...CONFIG, profileUrl: 'http://app.example.ch/flightbox/profile'})).toBeNull()
      expect(centralProfileAircraftUrl(SYNCED, AIRCRAFT, {...CONFIG, profileUrl: 'not a url'})).toBeNull()
      expect(centralProfileAircraftUrl(SYNCED, AIRCRAFT, {...CONFIG, profileUrl: 'javascript:alert(1)'})).toBeNull()
      expect(centralProfileAircraftUrl(SYNCED, AIRCRAFT,
        {...CONFIG, profileUrl: 'http://localhost.example.ch/flightbox/profile'})).toBeNull()
    })

    it('opens a pilot app on this machine over http, as the functions take it (local development)', () => {
      const query = '?immatriculation=HBXYZ&aircraftType=C172&mtow=1043&aircraftCategory=Flugzeug#add-aircraft'
      expect(centralProfileAircraftUrl(SYNCED, AIRCRAFT, {...CONFIG, profileUrl: 'http://localhost:3000/flightbox/profile'}))
        .toBe(`http://localhost:3000/profile/aircraft${query}`)
      expect(centralProfileAircraftUrl(SYNCED, AIRCRAFT, {...CONFIG, profileUrl: 'http://127.0.0.1:3000/flightbox/profile'}))
        .toBe(`http://127.0.0.1:3000/profile/aircraft${query}`)
    })

    it('reads the instance\'s configuration (__CENTRAL_SIGN_IN__) by default', () => {
      expect(centralProfileAircraftUrl(SYNCED, AIRCRAFT)).toBeNull();
      (global as any).__CENTRAL_SIGN_IN__ = WITH_PROFILE
      expect(centralProfileAircraftUrl(SYNCED, AIRCRAFT)).toBe(FILLED)
    })
  })

  describe('openCentralProfile', () => {
    it('replaces the page with the pilot app\'s profile page', () => {
      const replace = jest.fn()
      const win: any = {location: {replace}}
      openCentralProfile('https://app.dev.flightbox.aero/profile', win)
      expect(replace).toHaveBeenCalledWith('https://app.dev.flightbox.aero/profile')
    })
  })

  describe('startCentralSignIn', () => {
    it('asks the login with prompt=none for identity only, with PKCE S256, state and nonce', async () => {
      const win = fakeWindow('https://lsze-test.web.app/#/ppr/new')
      const url = await start(win)
      expect(url.origin + url.pathname).toBe('https://app.dev.flightbox.aero/oidc/auth')
      const params = Object.fromEntries(url.searchParams)
      expect(params).toEqual({
        client_id: 'flightbox-web-lsze-test',
        redirect_uri: 'https://lsze-test.web.app/central-sign-in',
        response_type: 'code',
        scope: 'openid email',
        prompt: 'none',
        state: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
        nonce: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
        code_challenge: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
        code_challenge_method: 'S256',
      })
      expect(params.state).not.toBe(params.nonce)
    })

    it('asks the login without prompt=none when the pilot asked to be signed in', async () => {
      const url = await start(fakeWindow(), CONFIG, true)
      expect(url.searchParams.has('prompt')).toBe(false)
      expect(url.searchParams.get('client_id')).toBe('flightbox-web-lsze-test')
      expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    })

    it('asks for the pilot app\'s profile too where the instance takes it over', async () => {
      const url = await start(fakeWindow(), {...CONFIG, profileUrl: 'https://app.dev.flightbox.aero/flightbox/profile'})
      expect(url.searchParams.get('scope')).toBe('openid email pilot-profile:read')
      expect(url.searchParams.has('resource')).toBe(false)
    })

    it('comes back to the route the pilot was on and hands over the code with verifier and nonce', async () => {
      const win = fakeWindow('https://lsze-test.web.app/#/ppr/new')
      const request = await start(win)
      const back = comeBack(win, `code=the-code&state=${request.searchParams.get('state')}&iss=${encodeURIComponent(CONFIG.issuer)}`)
      expect(back.location.href).toBe('https://lsze-test.web.app/#/ppr/new')

      const result = takeCentralSignInCallback(back, CONFIG, 1_000_500) as any
      expect(result.code).toBe('the-code')
      expect(result.nonce).toBe(request.searchParams.get('nonce'))
      const challenge = createHash('sha256').update(result.codeVerifier).digest('base64url')
      expect(challenge).toBe(request.searchParams.get('code_challenge'))

      // Once only.
      expect(takeCentralSignInCallback(back, CONFIG, 1_000_500)).toBeNull()
    })

    it('passes on the login\'s error (not signed in there)', async () => {
      const win = fakeWindow()
      const state = (await start(win)).searchParams.get('state')
      const back = comeBack(win, `error=login_required&state=${state}&iss=${encodeURIComponent(CONFIG.issuer)}`)
      expect(back.location.href).toBe('https://lsze-test.web.app/#/')
      expect(takeCentralSignInCallback(back, CONFIG, 1_000_500)).toEqual({error: 'login_required'})
    })

    it('rejects an answer to another request, from another issuer or too late', async () => {
      const iss = encodeURIComponent(CONFIG.issuer)
      const win = fakeWindow()
      const state = (await start(win)).searchParams.get('state')

      expect(takeCentralSignInCallback(comeBack(win, `code=c&state=other&iss=${iss}`), CONFIG, 1_000_500))
        .toEqual({error: 'state_mismatch'})
      // The request is gone after the first answer.
      expect(takeCentralSignInCallback(comeBack(win, `code=c&state=${state}&iss=${iss}`), CONFIG, 1_000_500))
        .toEqual({error: 'state_mismatch'})

      const again = fakeWindow()
      const state2 = (await start(again)).searchParams.get('state')
      expect(takeCentralSignInCallback(comeBack(again, `code=c&state=${state2}&iss=https%3A%2F%2Fevil.example`), CONFIG, 1_000_500))
        .toEqual({error: 'issuer_mismatch'})

      const late = fakeWindow()
      const state3 = (await start(late)).searchParams.get('state')
      expect(takeCentralSignInCallback(comeBack(late, `code=c&state=${state3}&iss=${iss}`), CONFIG, 1_000_000 + 11 * 60 * 1000))
        .toEqual({error: 'state_mismatch'})
    })

    it('ignores pages the login did not open', () => {
      const win = fakeWindow('https://lsze-test.web.app/?code=c&state=s#/')
      captureCentralSignInCallback(win)
      expect(win.location.href).toBe('https://lsze-test.web.app/?code=c&state=s#/')
      expect(takeCentralSignInCallback(win, CONFIG)).toBeNull()
    })
  })

  describe('the central login alone (centralLoginOnly)', () => {
    afterEach(() => {
      delete (global as any).__CONF__
    })

    it('is on where the configuration sets it, with the silent sign-in', () => {
      (global as any).__CONF__ = {centralLoginOnly: true}
      expect(centralLoginOnly(CONFIG)).toBe(true)
      expect(centralLoginOnly(null)).toBe(false)
    })

    it('is off otherwise', () => {
      expect(centralLoginOnly(CONFIG)).toBe(false);
      (global as any).__CONF__ = {centralLoginOnly: false}
      expect(centralLoginOnly(CONFIG)).toBe(false);
      (global as any).__CONF__ = {}
      expect(centralLoginOnly(CONFIG)).toBe(false)
    })

    it('sends the visitor to the login without prompt=none, also after a sign-out and a try', async () => {
      const win = fakeWindow()
      turnOffCentralSignIn(win)
      await start(win)
      win.assigned = null

      await askCentralSignIn(win, CONFIG, 1_000_000)
      const url = new URL(win.assigned!)
      expect(url.origin + url.pathname).toBe('https://app.dev.flightbox.aero/oidc/auth')
      expect(url.searchParams.has('prompt')).toBe(false)
      expect(url.searchParams.get('client_id')).toBe('flightbox-web-lsze-test')
    })

    it('cannot send anyone without the silent sign-in', async () => {
      await expect(askCentralSignIn(fakeWindow(), null, 1_000_000)).rejects.toThrow('No central sign-in configured')
    })
  })

  describe('captureCentralSignInRequest', () => {
    // Back to a page opened without the request.
    afterEach(() => captureCentralSignInRequest(fakeWindow()))

    it('takes ?signIn=central from the URL, keeping the rest, and asks for the sign-in on this page', async () => {
      const win = fakeWindow('https://lsze-test.web.app/?signIn=central&lang=de#/ppr/new')
      turnOffCentralSignIn(win)
      expect(shouldStartCentralSignIn(win, CONFIG)).toBe(false)

      captureCentralSignInRequest(win)
      expect(win.location.href).toBe('https://lsze-test.web.app/?lang=de#/ppr/new')
      expect(shouldStartCentralSignIn(win, CONFIG)).toBe(true)
      await startCentralSignIn(win, CONFIG, 1_000_000)
      expect(new URL(win.assigned!).searchParams.has('prompt')).toBe(false)
    })

    it('leaves other URLs alone', () => {
      for (const href of ['https://lsze-test.web.app/#/', 'https://lsze-test.web.app/?signIn=other#/']) {
        const win = fakeWindow(href)
        turnOffCentralSignIn(win)
        captureCentralSignInRequest(win)
        expect(win.location.href).toBe(href)
        expect(shouldStartCentralSignIn(win, CONFIG)).toBe(false)
      }
    })
  })

  describe('the pilot app\'s sign-in token (#signInToken)', () => {
    const TOKEN = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl'
    afterEach(() => {
      captureCentralSignInRequest(fakeWindow())
      takeCentralSignInToken(fakeWindow(), CONFIG)
    })

    it('takes it from the URL with ?signIn=central, and hands it out once', () => {
      const win = fakeWindow(`https://lsze-test.web.app/?signIn=central#signInToken=${TOKEN}`)
      captureCentralSignInRequest(win)
      expect(win.location.href).toBe('https://lsze-test.web.app/')
      expect(takeCentralSignInToken(win, CONFIG)).toBe(TOKEN)
      expect(takeCentralSignInToken(win, CONFIG)).toBeNull()
    })

    it('takes it alone too, keeping the query', () => {
      const win = fakeWindow(`https://lsze-test.web.app/?lang=de#signInToken=${TOKEN}`)
      captureCentralSignInRequest(win)
      expect(win.location.href).toBe('https://lsze-test.web.app/?lang=de')
      expect(takeCentralSignInToken(win, CONFIG)).toBe(TOKEN)
    })

    it.each([
      ['no JWT', 'not-a-jwt'],
      ['more than a JWT', `${TOKEN}&x=1`],
      ['a JWT too long', `${TOKEN}${'a'.repeat(4096)}`],
      ['nothing', ''],
    ])('removes a malformed one (%s) from the URL and hands out none', (label, value) => {
      const win = fakeWindow(`https://lsze-test.web.app/#signInToken=${value}`)
      captureCentralSignInRequest(win)
      expect(win.location.href).toBe('https://lsze-test.web.app/')
      expect(takeCentralSignInToken(win, CONFIG)).toBeNull()
    })

    it('hands out none without config, elsewhere and on kiosk, guest and on-site links', () => {
      const take = (href: string, config: CentralSignInConfig | null = CONFIG) => {
        captureCentralSignInRequest(fakeWindow(`https://lsze-test.web.app/#signInToken=${TOKEN}`))
        return takeCentralSignInToken(fakeWindow(href), config)
      }
      expect(take('https://lsze-test.web.app/#/')).toBe(TOKEN)
      expect(take('https://lsze-test.web.app/#/', null)).toBeNull()
      expect(take('https://lsze-test.firebaseapp.com/#/')).toBeNull()
      expect(take('https://lsze-test.web.app/?t=0d6c8a43-1f8e-4a7b-9a0e-6a1d3b5c7e9f#/')).toBeNull()
      expect(take('https://lsze-test.web.app/#/?kt=0d6c8a43-1f8e-4a7b-9a0e-6a1d3b5c7e9f')).toBeNull()
      expect(take('https://lsze-test.web.app/#/?guestOnly=true')).toBeNull()
    })

    it('leaves routes alone', () => {
      const win = fakeWindow('https://lsze-test.web.app/#/movements')
      captureCentralSignInRequest(win)
      expect(win.location.href).toBe('https://lsze-test.web.app/#/movements')
      expect(takeCentralSignInToken(win, CONFIG)).toBeNull()
    })
  })

  describe('the pilot app\'s profile token (&profileToken)', () => {
    const TOKEN = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl'
    const PROFILE_TOKEN = 'eyJhbGciOiJFUzI1NiJ9.eyJzY29wZSI6InBpbG90LXByb2ZpbGU6cmVhZCJ9.c2lnbmF0dXJl'
    const WITH_PROFILE: CentralSignInConfig = {...CONFIG, profileUrl: 'https://app.dev.flightbox.aero/flightbox/profile'}
    afterEach(() => {
      captureCentralSignInRequest(fakeWindow())
      takeCentralSignInToken(fakeWindow(), CONFIG)
      takeCentralProfileToken(fakeWindow(), WITH_PROFILE)
    })

    it('takes it after the sign-in token from the URL, and hands each out once', () => {
      const win = fakeWindow(`https://lsze-test.web.app/?signIn=central#signInToken=${TOKEN}&profileToken=${PROFILE_TOKEN}`)
      captureCentralSignInRequest(win)
      expect(win.location.href).toBe('https://lsze-test.web.app/')
      expect(takeCentralSignInToken(win, WITH_PROFILE)).toBe(TOKEN)
      expect(takeCentralProfileToken(win, WITH_PROFILE)).toBe(PROFILE_TOKEN)
      expect(takeCentralProfileToken(win, WITH_PROFILE)).toBeNull()
    })

    it.each([
      ['a malformed profile token', `${TOKEN}&profileToken=not-a-jwt`, TOKEN],
      ['a profile token alone', `${PROFILE_TOKEN}&x=1`, null],
      ['a second profile token', `${TOKEN}&profileToken=${PROFILE_TOKEN}&profileToken=${PROFILE_TOKEN}`, null],
      ['a profile token too long', `${TOKEN}&profileToken=${PROFILE_TOKEN}${'a'.repeat(4096)}`, TOKEN],
    ])('hands out no profile token for %s, removing the fragment', (label, value, signInToken) => {
      const win = fakeWindow(`https://lsze-test.web.app/#signInToken=${value}`)
      captureCentralSignInRequest(win)
      expect(win.location.href).toBe('https://lsze-test.web.app/')
      expect(takeCentralSignInToken(win, WITH_PROFILE)).toBe(signInToken)
      expect(takeCentralProfileToken(win, WITH_PROFILE)).toBeNull()
    })

    it('hands out none where the instance takes no profile, elsewhere and on kiosk, guest and on-site links', () => {
      const take = (href: string, config: CentralSignInConfig | null = WITH_PROFILE) => {
        captureCentralSignInRequest(fakeWindow(`https://lsze-test.web.app/#signInToken=${TOKEN}&profileToken=${PROFILE_TOKEN}`))
        return takeCentralProfileToken(fakeWindow(href), config)
      }
      expect(take('https://lsze-test.web.app/#/')).toBe(PROFILE_TOKEN)
      expect(take('https://lsze-test.web.app/#/', CONFIG)).toBeNull()
      expect(take('https://lsze-test.web.app/#/', null)).toBeNull()
      expect(take('https://lsze-test.firebaseapp.com/#/')).toBeNull()
      expect(take('https://lsze-test.web.app/?t=0d6c8a43-1f8e-4a7b-9a0e-6a1d3b5c7e9f#/')).toBeNull()
      expect(take('https://lsze-test.web.app/#/?kt=0d6c8a43-1f8e-4a7b-9a0e-6a1d3b5c7e9f')).toBeNull()
      expect(take('https://lsze-test.web.app/#/?guestOnly=true')).toBeNull()
    })

    it('tells whether a token is for the session\'s account', () => {
      const tokenWith = (claims: object) => `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.c2ln`
      expect(isLinkTokenFor(tokenWith({email: 'Pilot@Example.com', email_verified: true}), ' pilot@example.com')).toBe(true)
      expect(isLinkTokenFor(tokenWith({email: 'pilot@example.com', email_verified: true}), 'other@example.com')).toBe(false)
      expect(isLinkTokenFor(tokenWith({email: 'pilot@example.com', email_verified: false}), 'pilot@example.com')).toBe(false)
      expect(isLinkTokenFor(tokenWith({email_verified: true}), null)).toBe(false)
      expect(isLinkTokenFor('not-a-jwt', null)).toBe(false)
    })
  })

  describe('the account of the pilot app\'s sign-in token', () => {
    const tokenWith = (claims: object) =>
      `eyJhbGciOiJFUzI1NiJ9.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.c2lnbmF0dXJl`

    it('reads the verified address it signs in, as the api function normalizes it', () => {
      expect(linkTokenEmail(tokenWith({email: ' Pilot@Example.COM ', email_verified: true, sub: 'p'})))
        .toBe('pilot@example.com')
      // base64url beyond the base64 alphabet and without padding
      const token = tokenWith({email: 'a?b+c@example.com', email_verified: true, n: '~~~>>>???'})
      expect(token.split('.')[1]).toMatch(/[-_]/)
      expect(token.split('.')[1].length % 4).not.toBe(0)
      expect(linkTokenEmail(token)).toBe('a?b+c@example.com')
    })

    it.each([
      ['no verified address', tokenWith({email: 'pilot@example.com'})],
      ['an unverified address', tokenWith({email: 'pilot@example.com', email_verified: 'true'})],
      ['no address', tokenWith({email_verified: true})],
      ['no usable address', tokenWith({email: 'pilot', email_verified: true})],
      ['an address too long', tokenWith({email: `${'a'.repeat(250)}@example.com`, email_verified: true})],
      ['no JSON', 'eyJhbGciOiJFUzI1NiJ9.bm8tanNvbg.c2lnbmF0dXJl'],
      ['no payload', 'eyJhbGciOiJFUzI1NiJ9'],
    ])('reads none from a token with %s', (label, token) => {
      expect(linkTokenEmail(token)).toBeNull()
    })

    it('remembers the account last signed in on this device, as a digest', async () => {
      const win = fakeWindow()
      expect(await isRememberedAccount('pilot@example.com', win)).toBe(false)

      await rememberSignedInAccount('Pilot@Example.com', win)
      const stored = (win as any).localStorage.getItem('flightbox_centralSignIn_account')
      expect(stored).toMatch(/^[A-Za-z0-9_-]{43}$/)
      expect(stored).not.toContain('example')
      expect(await isRememberedAccount('pilot@example.com', win)).toBe(true)
      expect(await isRememberedAccount('other@example.com', win)).toBe(false)

      await rememberSignedInAccount('other@example.com', win)
      expect(await isRememberedAccount('pilot@example.com', win)).toBe(false)
      expect(await isRememberedAccount('other@example.com', win)).toBe(true)
    })

    it('keeps it after a sign-out and ignores what is no address', async () => {
      const win = fakeWindow()
      await rememberSignedInAccount('pilot@example.com', win)
      turnOffCentralSignIn(win)
      await rememberSignedInAccount(undefined, win)
      await rememberSignedInAccount('not an address', win)
      expect(await isRememberedAccount('pilot@example.com', win)).toBe(true)
    })

    it('remembers none where storage or crypto is blocked: then it asks', async () => {
      const blocked = {
        getItem: () => { throw new Error('blocked') },
        setItem: () => { throw new Error('blocked') },
        removeItem: () => { throw new Error('blocked') },
      }
      const noStorage = fakeWindow('https://lsze-test.web.app/#/', {localStorage: blocked as any})
      await rememberSignedInAccount('pilot@example.com', noStorage)
      expect(await isRememberedAccount('pilot@example.com', noStorage)).toBe(false)

      const noCrypto: any = fakeWindow()
      noCrypto.crypto = {}
      await rememberSignedInAccount('pilot@example.com', noCrypto)
      expect(noCrypto.localStorage.getItem('flightbox_centralSignIn_account')).toBeNull()
      expect(await isRememberedAccount('pilot@example.com', noCrypto)).toBe(false)
    })
  })

  describe('shouldStartCentralSignIn', () => {
    it('starts once per tab on the configured origin', async () => {
      const win = fakeWindow()
      expect(shouldStartCentralSignIn(win, CONFIG)).toBe(true)
      await start(win)
      expect(shouldStartCentralSignIn(win, CONFIG)).toBe(false)
    })

    it('does not start without config, elsewhere or offline', () => {
      expect(shouldStartCentralSignIn(fakeWindow(), null)).toBe(false)
      expect(shouldStartCentralSignIn(fakeWindow('https://lsze-test.firebaseapp.com/#/'), CONFIG)).toBe(false)
      expect(shouldStartCentralSignIn(fakeWindow('http://localhost:8080/#/'), CONFIG)).toBe(false)
      expect(shouldStartCentralSignIn(fakeWindow(undefined, {online: false}), CONFIG)).toBe(false)
    })

    it.each([
      'https://lsze-test.web.app/#/?kt=0d6c8a43-1f8e-4a7b-9a0e-6a1d3b5c7e9f',
      'https://lsze-test.web.app/?t=0d6c8a43-1f8e-4a7b-9a0e-6a1d3b5c7e9f#/',
      'https://lsze-test.web.app/#/ppr/new?t=0d6c8a43-1f8e-4a7b-9a0e-6a1d3b5c7e9f',
      'https://lsze-test.web.app/#/?guestOnly=true',
    ])('does not start for kiosk, guest and on-site links: %s', href => {
      expect(shouldStartCentralSignIn(fakeWindow(href), CONFIG)).toBe(false)
    })

    it('does not start after the pilot signed out, until the next personal sign-in', () => {
      const win = fakeWindow()
      turnOffCentralSignIn(win)
      expect(shouldStartCentralSignIn(win, CONFIG)).toBe(false)
      allowCentralSignIn(win)
      expect(shouldStartCentralSignIn(win, CONFIG)).toBe(true)
    })

    it('starts when asked (?signIn=central), also after a sign-out and in a tab that tried', async () => {
      const win = fakeWindow()
      await start(win)
      turnOffCentralSignIn(win)
      expect(shouldStartCentralSignIn(win, CONFIG, false)).toBe(false)
      expect(shouldStartCentralSignIn(win, CONFIG, true)).toBe(true)
    })

    it.each([
      'https://lsze-test.web.app/#/?kt=0d6c8a43-1f8e-4a7b-9a0e-6a1d3b5c7e9f',
      'https://lsze-test.web.app/#/?guestOnly=true',
      'https://lsze-test.firebaseapp.com/#/',
    ])('does not start when asked on kiosk and guest links or elsewhere: %s', href => {
      expect(shouldStartCentralSignIn(fakeWindow(href), CONFIG, true)).toBe(false)
    })

    it('does not start when asked offline, without config or with the storage blocked', () => {
      const blocked = {getItem: () => { throw new Error('SecurityError') }, setItem: () => {}, removeItem: () => {}}
      expect(shouldStartCentralSignIn(fakeWindow(undefined, {online: false}), CONFIG, true)).toBe(false)
      expect(shouldStartCentralSignIn(fakeWindow(), null, true)).toBe(false)
      expect(shouldStartCentralSignIn(fakeWindow(undefined, {localStorage: blocked as any}), CONFIG, true)).toBe(false)
    })

    it('does not start when the storage is blocked', () => {
      const blocked = {getItem: () => { throw new Error('SecurityError') }, setItem: () => {}, removeItem: () => {}}
      expect(shouldStartCentralSignIn(fakeWindow(undefined, {sessionStorage: blocked as any}), CONFIG)).toBe(false)
    })
  })

  // «Profil» asks for it (ProfilePage): the loaded profile, by the rule of
  // the session's centralProfileWanted (functions/account). Only an empty
  // one: what the pilot saved here is not replaced without a word.
  describe('wantsCentralProfile', () => {
    const WITH_PROFILE = {...CONFIG, profileUrl: 'https://app.dev.flightbox.aero/flightbox/profile'}
    const AIRCRAFT = {immatriculation: 'HBXYZ', aircraftType: 'C172', mtow: 1043, aircraftCategory: 'Flugzeug'}

    it.each([
      ['an empty profile', {}],
      ['an empty profile as it is loaded', {aircrafts: []}],
      ['all that does not count', {
        memberNr: '42', email: 'pilot@example.com', language: 'de', privacyPolicyAcceptedAt: '2026-03-01T10:00:00.000Z',
        aircrafts: [],
      }],
      ['blank texts', {firstname: ' ', lastname: '', phone: '\t ', aircrafts: []}],
      ['texts that are none', {firstname: null, lastname: 7, phone: 791234567, aircrafts: []}],
      ['aircraft without a registration', {aircrafts: [{...AIRCRAFT, immatriculation: null}, {...AIRCRAFT, immatriculation: ''}]}],
    ])('wants the pilot app\'s for %s', (label, profile) => {
      expect(wantsCentralProfile(profile, WITH_PROFILE)).toBe(true)
      expect(wantsCentralProfile(profile, CONFIG)).toBe(false)
      expect(wantsCentralProfile(profile, null)).toBe(false)
    })

    it.each([
      ['a profile with first and last name', {firstname: 'Erika', lastname: 'Muster', aircrafts: []}],
      ['a first name alone', {firstname: 'Erika', aircrafts: []}],
      ['a last name alone', {lastname: 'Muster', aircrafts: []}],
      ['a phone alone', {phone: '+41 79 123 45 67', aircrafts: []}],
      ['an aircraft alone', {aircrafts: [AIRCRAFT]}],
      ['an aircraft after one without a registration', {aircrafts: [{...AIRCRAFT, immatriculation: null}, AIRCRAFT]}],
      ['the pilot app\'s copy', {
        firstname: 'Erika', lastname: 'Muster', aircrafts: [], centralProfileSyncedAt: '2026-12-13T10:00:00.000Z',
      }],
      ['the pilot app\'s copy without a name', {aircrafts: [], centralProfileSyncedAt: '2026-12-13T10:00:00.000Z'}],
      ['a profile not loaded yet', undefined],
      ['no profile', null],
    ])('does not want it for %s', (label, profile) => {
      expect(wantsCentralProfile(profile, WITH_PROFILE)).toBe(false)
    })
  })

  // A pilot signed in here whose profile is still empty: the login is asked
  // without a page for a code that hands the pilot app's profile over. It
  // signs no one in.
  describe('the pilot app\'s profile for a session here', () => {
    const WITH_PROFILE: CentralSignInConfig = {...CONFIG, profileUrl: 'https://app.dev.flightbox.aero/flightbox/profile'}
    // A JSON list of times in ms, for the browser (localStorage)
    const ASKED_KEY = 'flightbox_centralProfile_asked'
    const TRIED_KEY = 'flightbox_centralSignIn_tried'
    const NOW = Date.parse('2026-12-14T10:00:00.000Z')
    const MINUTE = 60 * 1000
    const HOUR = 60 * MINUTE
    const TOKEN = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl'
    const PROFILE_TOKEN = 'eyJhbGciOiJFUzI1NiJ9.eyJzY29wZSI6InBpbG90LXByb2ZpbGU6cmVhZCJ9.c2lnbmF0dXJl'
    const originalFetch = global.fetch
    let fetchSpy: jest.Mock

    const loginAnswers = (status: number) => ({ok: status >= 200 && status < 300, status, json: async () => ({}), text: async () => '{}'})

    // The storage of a browser that is full: it can be read, not written
    const full = () => ({
      ...memoryStorage(),
      setItem: () => { throw new Error('QuotaExceededError') },
    })

    // A tab of a browser where the login was asked at these times
    const askedAt = (value: unknown) => {
      const win = fakeWindow()
      win.localStorage.setItem(ASKED_KEY, JSON.stringify(value))
      return win
    }

    // The tab leaves for the login; returns the authorization request.
    const ask = async (win: ReturnType<typeof fakeWindow>, now = NOW) => {
      await expect(askForCentralProfile(win, WITH_PROFILE, now)).resolves.toBe(true)
      return new URL(win.replaced!)
    }

    const codeFor = (request: URL, {code = 'the-code', issuer = CONFIG.issuer} = {}) =>
      `code=${code}&state=${request.searchParams.get('state')}&iss=${encodeURIComponent(issuer)}`

    beforeEach(() => {
      fetchSpy = jest.fn(async () => loginAnswers(200))
      global.fetch = fetchSpy as any
    })

    // Back to a page opened without a link or an answer of the login.
    afterEach(() => {
      jest.useRealTimers()
      global.fetch = originalFetch
      delete (global as any).__CONF__
      captureCentralSignInRequest(fakeWindow())
      const win = fakeWindow()
      takeCentralSignInToken(win, WITH_PROFILE)
      takeCentralProfileToken(win, WITH_PROFILE)
      takeCentralProfileCallback(win, WITH_PROFILE, NOW)
      takeCentralSignInCallback(win, WITH_PROFILE, NOW)
    })

    describe.each([
      ['when the page opens', false],
      ['for «Profil»', true],
    ])('shouldAskForCentralProfile %s', (_, opened) => {
      const asks = (win: Window, config: CentralSignInConfig | null = WITH_PROFILE) =>
        shouldAskForCentralProfile(win, config, NOW, opened)

      it('asks where the instance takes the pilot app\'s profile over', () => {
        expect(asks(fakeWindow())).toBe(true)
        expect(asks(fakeWindow('https://lsze-test.web.app/#/departure/new'))).toBe(true)
      })

      it('does not ask where it takes none, elsewhere than on its own address or offline', () => {
        expect(asks(fakeWindow(), CONFIG)).toBe(false)
        expect(asks(fakeWindow(), null)).toBe(false)
        expect(asks(fakeWindow('https://lsze-test.firebaseapp.com/#/'))).toBe(false)
        expect(asks(fakeWindow('http://localhost:8080/#/'))).toBe(false)
        expect(asks(fakeWindow(undefined, {online: false}))).toBe(false)
      })

      it.each([
        'https://lsze-test.web.app/#/?kt=0d6c8a43-1f8e-4a7b-9a0e-6a1d3b5c7e9f',
        'https://lsze-test.web.app/?t=0d6c8a43-1f8e-4a7b-9a0e-6a1d3b5c7e9f#/',
        'https://lsze-test.web.app/#/ppr/new?t=0d6c8a43-1f8e-4a7b-9a0e-6a1d3b5c7e9f',
        'https://lsze-test.web.app/#/?guestOnly=true',
      ])('does not ask on kiosk, guest and on-site links: %s', href => {
        expect(asks(fakeWindow(href))).toBe(false)
      })

      it('does not ask without crypto.subtle: the request needs it', () => {
        for (const crypto of [undefined, {}]) {
          const win: any = fakeWindow()
          win.crypto = crypto
          expect(asks(win)).toBe(false)
        }
      })

      it.each(['sessionStorage', 'localStorage'])('does not ask with the %s blocked', storage => {
        const blocked = {getItem: () => { throw new Error('SecurityError') }, setItem: () => {}, removeItem: () => {}}
        expect(asks(fakeWindow(undefined, {[storage]: blocked as any}))).toBe(false)
        // Some browsers refuse the storage itself
        const win = fakeWindow()
        Object.defineProperty(win, storage, {get: () => { throw new Error('SecurityError') }})
        expect(asks(win)).toBe(false)
      })

      it('does not ask after the pilot signed out here, until the next personal sign-in', () => {
        const win = fakeWindow()
        turnOffCentralSignIn(win)
        expect(asks(win)).toBe(false)
        allowCentralSignIn(win)
        expect(asks(win)).toBe(true)
      })

      it('does not ask while the profile token of the pilot app\'s link waits, which stays there', () => {
        const win = fakeWindow(`https://lsze-test.web.app/?signIn=central#signInToken=${TOKEN}&profileToken=${PROFILE_TOKEN}`)
        captureCentralSignInRequest(win)
        expect(asks(win)).toBe(false)
        takeCentralSignInToken(win, WITH_PROFILE)
        expect(asks(win)).toBe(false)
        expect(takeCentralProfileToken(win, WITH_PROFILE)).toBe(PROFILE_TOKEN)
        expect(asks(win)).toBe(true)
      })

      it('asks on a page of a link without a profile token', () => {
        const win = fakeWindow(`https://lsze-test.web.app/?signIn=central#signInToken=${TOKEN}`)
        captureCentralSignInRequest(win)
        expect(asks(win)).toBe(true)
      })

      it('does not ask where the instance has no profiles (profileEnabled: false)', () => {
        (global as any).__CONF__ = {profileEnabled: false}
        expect(asks(fakeWindow())).toBe(false);
        (global as any).__CONF__ = {profileEnabled: true}
        expect(asks(fakeWindow())).toBe(true);
        (global as any).__CONF__ = {}
        expect(asks(fakeWindow())).toBe(true)
      })

      it('asks also in a tab that tried the silent sign-in', () => {
        const win = fakeWindow()
        win.sessionStorage.setItem(TRIED_KEY, '1')
        expect(asks(win)).toBe(true)
      })

      it('does not ask again within a minute', () => {
        expect(asks(askedAt([NOW]))).toBe(false)
        expect(asks(askedAt([NOW - MINUTE + 1]))).toBe(false)
        expect(asks(askedAt([NOW - 2 * HOUR, NOW - MINUTE + 1]))).toBe(false)
        expect(asks(askedAt([NOW - MINUTE]))).toBe(true)
      })

      it('counts for the whole browser, not for the tab', () => {
        const {localStorage} = askedAt([NOW - MINUTE + 1])
        expect(asks(fakeWindow(undefined, {localStorage: localStorage as any}))).toBe(false)
      })

      it.each([
        ['an empty list', '[]'],
        ['no JSON', 'not json'],
        ['nothing', ''],
        ['null', 'null'],
        ['no list', JSON.stringify({at: NOW})],
        ['a time without its list', JSON.stringify(NOW)],
        ['a list of other values', JSON.stringify(['x', null, {}, true])],
        ['times of the future (the clock was wrong)', JSON.stringify([NOW + 1, NOW + HOUR, NOW + 48 * HOUR])],
      ])('counts %s as no request', (label, stored) => {
        const win = fakeWindow()
        win.localStorage.setItem(ASKED_KEY, stored)
        expect(asks(win)).toBe(true)
      })

      it('counts the times beside other values', () => {
        expect(asks(askedAt(['x', NOW - MINUTE + 1, null, NOW + HOUR]))).toBe(false)
      })
    })

    describe('three times a day', () => {
      const OFTEN = [NOW - 24 * HOUR + 1, NOW - 2 * HOUR, NOW - MINUTE]

      it('asks when the page opens at most three times in 24 hours', () => {
        expect(shouldAskForCentralProfile(askedAt(OFTEN.slice(1)), WITH_PROFILE, NOW)).toBe(true)
        expect(shouldAskForCentralProfile(askedAt(OFTEN), WITH_PROFILE, NOW)).toBe(false)
        expect(shouldAskForCentralProfile(askedAt(OFTEN), WITH_PROFILE, NOW, false)).toBe(false)
        expect(shouldAskForCentralProfile(askedAt([NOW - 3 * HOUR, ...OFTEN]), WITH_PROFILE, NOW)).toBe(false)
        expect(shouldAskForCentralProfile(askedAt(['x', ...OFTEN, NOW + HOUR]), WITH_PROFILE, NOW)).toBe(false)
      })

      it('counts no request that is longer ago, nor one of the future', () => {
        expect(shouldAskForCentralProfile(askedAt([NOW - 24 * HOUR - 1, ...OFTEN.slice(1)]), WITH_PROFILE, NOW)).toBe(true)
        expect(shouldAskForCentralProfile(askedAt([...OFTEN.slice(1), NOW + 1]), WITH_PROFILE, NOW)).toBe(true)
      })

      it('asks for «Profil» as often as the pilot opens it', () => {
        expect(shouldAskForCentralProfile(askedAt(OFTEN), WITH_PROFILE, NOW, true)).toBe(true)
      })
    })

    describe('askForCentralProfile', () => {
      it('sends the silent sign-in\'s request, for the profile too, in place of this page', async () => {
        const win = fakeWindow('https://lsze-test.web.app/#/ppr/new')
        const url = await ask(win)
        expect(url.origin + url.pathname).toBe('https://app.dev.flightbox.aero/oidc/auth')
        const params = Object.fromEntries(url.searchParams)
        expect(params).toEqual({
          client_id: 'flightbox-web-lsze-test',
          redirect_uri: 'https://lsze-test.web.app/central-sign-in',
          response_type: 'code',
          scope: 'openid email pilot-profile:read',
          prompt: 'none',
          state: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
          nonce: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
          code_challenge: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
          code_challenge_method: 'S256',
        })
        expect(params.state).not.toBe(params.nonce)
        // No history entry: back leads to where the pilot was before
        expect(win.assigned).toBeNull()
      })

      it('shows no page of the login either where the link asked for the sign-in (?signIn=central)', async () => {
        const win = fakeWindow('https://lsze-test.web.app/?signIn=central#/')
        captureCentralSignInRequest(win)
        expect((await ask(win)).searchParams.get('prompt')).toBe('none')
      })

      it('first makes sure that the login answers, without the pilot\'s cookies', async () => {
        const win = fakeWindow()
        fetchSpy.mockImplementation(async () => {
          expect(win.replaced).toBeNull()
          return loginAnswers(200)
        })
        await ask(win)
        expect(fetchSpy).toHaveBeenCalledTimes(1)
        const [url, init] = fetchSpy.mock.calls[0]
        expect(String(url)).toBe('https://app.dev.flightbox.aero/.well-known/openid-configuration')
        expect(init.credentials).toBe('omit')
        expect(init.method || 'GET').toBe('GET')
        // The answer's status can be read
        expect(init.mode || 'cors').toBe('cors')
      })

      it.each([304, 400, 403, 404, 500, 502, 503])('stays on the page when the login answers %s', async status => {
        fetchSpy.mockResolvedValue(loginAnswers(status))
        const win = fakeWindow()
        await expect(askForCentralProfile(win, WITH_PROFILE, NOW)).resolves.toBe(false)
        expect([win.replaced, win.assigned]).toEqual([null, null])
      })

      it('stays on the page when the login cannot be reached', async () => {
        fetchSpy.mockRejectedValue(new TypeError('Failed to fetch'))
        const win = fakeWindow()
        await expect(askForCentralProfile(win, WITH_PROFILE, NOW)).resolves.toBe(false)
        expect([win.replaced, win.assigned]).toEqual([null, null])
      })

      describe('while the login does not answer', () => {
        let answer: (value: unknown) => void

        // Hashes without the thread pool, whose answers no fake timer brings
        const tab = () => {
          const win: any = fakeWindow()
          win.crypto = {
            getRandomValues: (bytes: any) => webcrypto.getRandomValues(bytes),
            subtle: {digest: async (name: string, data: Uint8Array) => createHash('sha256').update(data).digest()},
          }
          return win as ReturnType<typeof fakeWindow>
        }

        beforeEach(() => {
          jest.useFakeTimers({now: NOW})
          fetchSpy.mockImplementation((url: string, init: any = {}) => new Promise((resolve, reject) => {
            answer = resolve
            if (init.signal) {
              init.signal.addEventListener('abort', () => reject(init.signal.reason))
            }
          }))
        })

        it('waits for it (nobody used it for a while: it takes some seconds to start)', async () => {
          const win = tab()
          const asked = askForCentralProfile(win, WITH_PROFILE, NOW)
          await jest.advanceTimersByTimeAsync(9900)
          expect(win.replaced).toBeNull()
          answer(loginAnswers(200))
          await jest.advanceTimersByTimeAsync(0)
          await expect(asked).resolves.toBe(true)
          expect(win.replaced).toMatch(/^https:\/\/app\.dev\.flightbox\.aero\/oidc\/auth\?/)
        })

        it('stays on the page after 10 seconds, also when an answer comes then', async () => {
          const win = tab()
          const settled = jest.fn()
          askForCentralProfile(win, WITH_PROFILE, NOW).then(settled, settled)
          await jest.advanceTimersByTimeAsync(9900)
          expect(settled).not.toHaveBeenCalled()
          await jest.advanceTimersByTimeAsync(100)
          expect(settled.mock.calls).toEqual([[false]])
          answer(loginAnswers(200))
          await jest.advanceTimersByTimeAsync(60000)
          expect([win.replaced, win.assigned]).toEqual([null, null])
        })

        it('stays on the page when the pilot went on to another route', async () => {
          const win = tab()
          const asked = askForCentralProfile(win, WITH_PROFILE, NOW)
          win.history.replaceState(null, '', '/#/departure/new')
          await jest.advanceTimersByTimeAsync(2000)
          answer(loginAnswers(200))
          await jest.advanceTimersByTimeAsync(0)
          await expect(asked).resolves.toBe(false)
          expect([win.replaced, win.assigned]).toEqual([null, null])
        })

        // «Profil» left and opened again: the route is the same, but the
        // pilot types into the form of the second one
        it('stays on the page when what asked for it is closed by then', async () => {
          const win = tab()
          let open = true
          const asked = askForCentralProfile(win, WITH_PROFILE, NOW, () => open)
          await jest.advanceTimersByTimeAsync(2000)
          open = false
          answer(loginAnswers(200))
          await jest.advanceTimersByTimeAsync(0)
          await expect(asked).resolves.toBe(false)
          expect([win.replaced, win.assigned]).toEqual([null, null])
        })

        it('leaves when what asked for it is still open', async () => {
          const win = tab()
          const asked = askForCentralProfile(win, WITH_PROFILE, NOW, () => true)
          await jest.advanceTimersByTimeAsync(2000)
          answer(loginAnswers(200))
          await jest.advanceTimersByTimeAsync(0)
          await expect(asked).resolves.toBe(true)
          expect(win.replaced).toMatch(/^https:\/\/app\.dev\.flightbox\.aero\/oidc\/auth\?/)
        })
      })

      it('notes the time before it asks the login, also when it does not answer', async () => {
        const win = fakeWindow()
        const noted: unknown[] = []
        fetchSpy.mockImplementation(async () => {
          noted.push(JSON.parse(win.localStorage.getItem(ASKED_KEY)!))
          return loginAnswers(503)
        })
        await askForCentralProfile(win, WITH_PROFILE, NOW)
        expect(noted).toEqual([[NOW]])
        expect(shouldAskForCentralProfile(win, WITH_PROFILE, NOW + MINUTE - 1)).toBe(false)
        expect(shouldAskForCentralProfile(win, WITH_PROFILE, NOW + MINUTE)).toBe(true)
      })

      it('notes the time beside the earlier ones, or in place of what is no list', async () => {
        const third = askedAt([NOW - 2 * HOUR, NOW - HOUR])
        await ask(third)
        expect(shouldAskForCentralProfile(third, WITH_PROFILE, NOW + 2 * MINUTE)).toBe(false)
        expect(shouldAskForCentralProfile(third, WITH_PROFILE, NOW + 22 * HOUR + 1)).toBe(true)

        const garbled = fakeWindow()
        garbled.localStorage.setItem(ASKED_KEY, 'not json')
        await ask(garbled)
        expect(JSON.parse(garbled.localStorage.getItem(ASKED_KEY)!)).toEqual([NOW])
      })

      it.each(['localStorage', 'sessionStorage'])('does not leave when it can store nothing (%s full)', async storage => {
        const win = fakeWindow(undefined, {[storage]: full() as any})
        expect(await askForCentralProfile(win, WITH_PROFILE, NOW).catch(() => false)).toBe(false)
        expect([win.replaced, win.assigned]).toEqual([null, null])
      })

      it('leaves the silent sign-in its own try in this tab', async () => {
        const win = fakeWindow()
        await ask(win)
        expect(win.sessionStorage.getItem(TRIED_KEY)).toBeNull()
        expect(shouldStartCentralSignIn(win, WITH_PROFILE)).toBe(true)
      })
    })

    describe('the requests of the silent sign-in', () => {
      it.each([
        ['the silent one', false],
        ['the one the pilot asked for', true],
      ])('count where they ask for the profile too: %s', async (label, asked) => {
        const win = fakeWindow()
        await startCentralSignIn(win, WITH_PROFILE, NOW, asked)
        expect(JSON.parse(win.localStorage.getItem(ASKED_KEY)!)).toEqual([NOW])
        expect(shouldAskForCentralProfile(win, WITH_PROFILE, NOW + MINUTE - 1)).toBe(false)
        expect(shouldAskForCentralProfile(win, WITH_PROFILE, NOW + MINUTE)).toBe(true)
      })

      it('count among the three a day', async () => {
        const win = askedAt([NOW - 2 * HOUR, NOW - HOUR])
        await startCentralSignIn(win, WITH_PROFILE, NOW, false)
        expect(shouldAskForCentralProfile(win, WITH_PROFILE, NOW + 2 * MINUTE)).toBe(false)
      })

      it('do not count where the instance takes no profile', async () => {
        const win = fakeWindow()
        await startCentralSignIn(win, CONFIG, NOW, false)
        expect(win.localStorage.getItem(ASKED_KEY)).toBeNull()
      })

      // The sign-in is worth more than the count: it runs as before
      it('leave for the login also where the time cannot be noted', async () => {
        const win = fakeWindow(undefined, {localStorage: full() as any})
        await startCentralSignIn(win, WITH_PROFILE, NOW, true)
        expect(win.assigned).toMatch(/^https:\/\/app\.dev\.flightbox\.aero\/oidc\/auth\?/)
      })
    })

    describe('takeCentralProfileCallback', () => {
      it('hands over the login\'s code with verifier and nonce, once, on the route the pilot was on', async () => {
        const win = fakeWindow('https://lsze-test.web.app/#/ppr/new')
        const request = await ask(win)
        const back = comeBack(win, codeFor(request))
        expect(back.location.href).toBe('https://lsze-test.web.app/#/ppr/new')

        const result = takeCentralProfileCallback(back, WITH_PROFILE, NOW + 500) as any
        expect(result).toEqual({
          code: 'the-code',
          codeVerifier: expect.any(String),
          nonce: request.searchParams.get('nonce'),
        })
        expect(createHash('sha256').update(result.codeVerifier).digest('base64url'))
          .toBe(request.searchParams.get('code_challenge'))

        expect(takeCentralProfileCallback(back, WITH_PROFILE, NOW + 500)).toBeNull()
        // The page opened again: the request is gone
        expect(takeCentralProfileCallback(comeBack(win, codeFor(request)), WITH_PROFILE, NOW + 500)).toBeNull()
      })

      it('passes on the login\'s error (not signed in there)', async () => {
        const win = fakeWindow()
        const state = (await ask(win)).searchParams.get('state')
        const back = comeBack(win, `error=login_required&state=${state}&iss=${encodeURIComponent(CONFIG.issuer)}`)
        expect(takeCentralProfileCallback(back, WITH_PROFILE, NOW + 500)).toEqual({error: 'login_required'})
        expect(takeCentralProfileCallback(back, WITH_PROFILE, NOW + 500)).toBeNull()
      })

      it('hands over no code from another issuer, too late, from the future or without one', async () => {
        const elsewhere = fakeWindow()
        const fromOther = codeFor(await ask(elsewhere), {issuer: 'https://evil.example'})
        expect(takeCentralProfileCallback(comeBack(elsewhere, fromOther), WITH_PROFILE, NOW + 500))
          .toEqual({error: 'issuer_mismatch'})

        const late = fakeWindow()
        const tooLate = codeFor(await ask(late))
        expect(takeCentralProfileCallback(comeBack(late, tooLate), WITH_PROFILE, NOW + 11 * MINUTE))
          .toEqual({error: 'state_mismatch'})

        const early = fakeWindow()
        const tooEarly = codeFor(await ask(early))
        expect(takeCentralProfileCallback(comeBack(early, tooEarly), WITH_PROFILE, NOW - 1))
          .toEqual({error: 'state_mismatch'})

        const empty = fakeWindow()
        const without = codeFor(await ask(empty)).replace('code=the-code&', '')
        expect(takeCentralProfileCallback(comeBack(empty, without), WITH_PROFILE, NOW + 500))
          .toEqual({error: 'no_code'})
      })

      it('hands over no code of a request this tab did not send', async () => {
        const win = fakeWindow()
        const request = await ask(win)
        const forged = codeFor(request).replace(/state=[^&]+/, 'state=other')
        const result = takeCentralProfileCallback(comeBack(win, forged), WITH_PROFILE, NOW + 500)
        expect([null, {error: 'state_mismatch'}]).toContainEqual(result)

        // Another tab of the browser
        const other = fakeWindow(undefined, {localStorage: win.localStorage as any})
        expect(takeCentralProfileCallback(comeBack(other, codeFor(request)), WITH_PROFILE, NOW + 500)).toBeNull()
      })

      it('is null on pages the login did not open', () => {
        const win = fakeWindow('https://lsze-test.web.app/?code=c&state=s#/')
        captureCentralSignInCallback(win)
        expect(takeCentralProfileCallback(win, WITH_PROFILE, NOW)).toBeNull()
      })
    })

    // The code of one signs no one in, the code of the other hands no
    // profile over; whoever asks first.
    describe('beside the silent sign-in', () => {
      const signIn = async (win: ReturnType<typeof fakeWindow>, now = NOW) => {
        await startCentralSignIn(win, WITH_PROFILE, now, false)
        return new URL(win.assigned!)
      }

      it('never hands the answer for the profile to the sign-in', async () => {
        const win = fakeWindow()
        const back = comeBack(win, codeFor(await ask(win)))
        expect(takeCentralSignInCallback(back, WITH_PROFILE, NOW + 500)).toBeNull()
        expect(takeCentralProfileCallback(back, WITH_PROFILE, NOW + 500)).toMatchObject({code: 'the-code'})
        expect(takeCentralSignInCallback(back, WITH_PROFILE, NOW + 500)).toBeNull()
      })

      it.each([
        ['the login\'s error', (query: string) => query.replace('code=the-code', 'error=login_required'), NOW + 500],
        ['another issuer', (query: string) => query.replace(/iss=.*$/, 'iss=https%3A%2F%2Fevil.example'), NOW + 500],
        ['a late answer', (query: string) => query, NOW + 11 * MINUTE],
      ])('never hands it to the sign-in with %s', async (label, change, now) => {
        const win = fakeWindow()
        const back = comeBack(win, change(codeFor(await ask(win))))
        expect(takeCentralSignInCallback(back, WITH_PROFILE, now)).toBeNull()
      })

      it('never hands the answer for the sign-in to the profile', async () => {
        const win = fakeWindow()
        const request = await signIn(win)
        const back = comeBack(win, codeFor(request))
        expect(takeCentralProfileCallback(back, WITH_PROFILE, NOW + 500)).toBeNull()
        expect(takeCentralSignInCallback(back, WITH_PROFILE, NOW + 500)).toEqual({
          code: 'the-code',
          codeVerifier: expect.any(String),
          nonce: request.searchParams.get('nonce'),
        })
        expect(takeCentralProfileCallback(back, WITH_PROFILE, NOW + 500)).toBeNull()

        const refused = fakeWindow()
        const error = codeFor(await signIn(refused)).replace('code=the-code', 'error=login_required')
        const refusedBack = comeBack(refused, error)
        expect(takeCentralProfileCallback(refusedBack, WITH_PROFILE, NOW + 500)).toBeNull()
        expect(takeCentralSignInCallback(refusedBack, WITH_PROFILE, NOW + 500)).toEqual({error: 'login_required'})
      })

      // The pilot went back before the login answered: its request is
      // still kept when the tab sends the other one.
      it('tells them apart after an unanswered request of the other kind in the tab', async () => {
        const profile = fakeWindow()
        await signIn(profile)
        const forProfile = comeBack(profile, codeFor(await ask(profile, NOW + MINUTE)))
        expect(takeCentralSignInCallback(forProfile, WITH_PROFILE, NOW + MINUTE + 500)).toBeNull()
        expect(takeCentralProfileCallback(forProfile, WITH_PROFILE, NOW + MINUTE + 500)).toMatchObject({code: 'the-code'})

        const session = fakeWindow()
        await ask(session)
        const forSignIn = comeBack(session, codeFor(await signIn(session, NOW + MINUTE)))
        expect(takeCentralProfileCallback(forSignIn, WITH_PROFILE, NOW + MINUTE + 500)).toBeNull()
        expect(takeCentralSignInCallback(forSignIn, WITH_PROFILE, NOW + MINUTE + 500)).toMatchObject({code: 'the-code'})
      })
    })
  })

  describe('exchangeCentralSignInCode', () => {
    const CODE = {code: 'the-code', codeVerifier: 'the-verifier', nonce: 'the-nonce'}
    const originalFetch = global.fetch
    let fetchSpy: jest.Mock
    const answer = (status: number, body: unknown) => {
      fetchSpy = jest.fn().mockResolvedValue({ok: status >= 200 && status < 300, status, json: async () => body})
      global.fetch = fetchSpy as any
    }

    beforeEach(() => {
      (global as any).__FIREBASE_PROJECT_ID__ = 'lsze-test'
    })
    afterEach(() => {
      global.fetch = originalFetch
      delete (global as any).__FIREBASE_PROJECT_ID__
    })

    it('posts the code to the api function and answers its token', async () => {
      answer(200, {token: 'custom'})
      await expect(exchangeCentralSignInCode(CODE)).resolves.toBe('custom')
      const [url, init] = fetchSpy.mock.calls[0]
      expect(url).toBe('https://europe-west1-lsze-test.cloudfunctions.net/api/auth/central')
      expect(init.method).toBe('POST')
      expect(JSON.parse(init.body)).toEqual(CODE)
    })

    it('fails when the function refuses', async () => {
      answer(401, {})
      await expect(exchangeCentralSignInCode(CODE)).rejects.toThrow('401')
    })

    it('posts the pilot app\'s sign-in token to the api function and answers its token', async () => {
      answer(200, {token: 'custom'})
      await expect(redeemCentralSignInToken('a.b.c')).resolves.toBe('custom')
      const [url, init] = fetchSpy.mock.calls[0]
      expect(url).toBe('https://europe-west1-lsze-test.cloudfunctions.net/api/auth/central/token')
      expect(init.method).toBe('POST')
      expect(JSON.parse(init.body)).toEqual({token: 'a.b.c'})
    })

    it('posts the profile token with the session\'s ID token and answers whether it was applied', async () => {
      answer(200, {applied: true})
      await expect(takeOverCentralProfile('the-id-token', 'a.b.c')).resolves.toBe(true)
      const [url, init] = fetchSpy.mock.calls[0]
      expect(url).toBe('https://europe-west1-lsze-test.cloudfunctions.net/api/auth/central/profile')
      expect(init.method).toBe('POST')
      expect(init.headers.Authorization).toBe('Bearer the-id-token')
      expect(JSON.parse(init.body)).toEqual({token: 'a.b.c'})
      answer(200, {applied: false, reason: 'no-profile'})
      await expect(takeOverCentralProfile('the-id-token', 'a.b.c')).resolves.toBe(false)
    })

    it('fails without a token in the message when the function refuses', async () => {
      answer(403, {})
      const error = await takeOverCentralProfile('the-id-token', 'the.profile.token').catch(e => e)
      expect(error.message).toBe('Profile take-over answered 403')
    })

    it('posts the login\'s code in place of the profile token, likewise', async () => {
      answer(200, {applied: true})
      await expect(takeOverCentralProfile('the-id-token', CODE)).resolves.toBe(true)
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      const [url, init] = fetchSpy.mock.calls[0]
      expect(url).toBe('https://europe-west1-lsze-test.cloudfunctions.net/api/auth/central/profile')
      expect(init.method).toBe('POST')
      expect(init.headers).toEqual({'Content-Type': 'application/json', Authorization: 'Bearer the-id-token'})
      expect(JSON.parse(init.body)).toEqual({code: 'the-code', codeVerifier: 'the-verifier', nonce: 'the-nonce'})
      answer(200, {applied: false, reason: 'no-profile'})
      await expect(takeOverCentralProfile('the-id-token', CODE)).resolves.toBe(false)
    })

    it('fails without the code, its verifier or a token in the message', async () => {
      for (const status of [400, 401, 403, 500]) {
        answer(status, {reason: 'profile-token-rejected'})
        const error = await takeOverCentralProfile('the-id-token', CODE).catch(e => e)
        expect(error.message).toBe(`Profile take-over answered ${status}`)
      }
    })

    it('fails without the sign-in token in the message', async () => {
      answer(401, {})
      const error = await redeemCentralSignInToken('the.sign-in.token').catch(e => e)
      expect(error.message).toBe('Central sign-in answered 401')
      answer(200, {})
      await expect(redeemCentralSignInToken('the.sign-in.token')).rejects.toThrow('no token')
    })
  })
})
