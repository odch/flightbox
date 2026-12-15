import {webcrypto, createHash} from 'crypto'
import {
  allowCentralSignIn,
  captureCentralSignInCallback,
  captureCentralSignInRequest,
  centralProfileEditUrl,
  CentralSignInConfig,
  exchangeCentralSignInCode,
  isRememberedAccount,
  redeemCentralSignInToken,
  rememberSignedInAccount,
  signInTokenEmail,
  shouldStartCentralSignIn,
  startCentralSignIn,
  takeCentralSignInCallback,
  takeCentralSignInToken,
  turnOffCentralSignIn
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

// A browser tab: its URL, storage and crypto; replaceState and assign
// change the URL like the browser.
function fakeWindow(href = 'https://lsze-test.web.app/#/', {online = true, sessionStorage = memoryStorage(), localStorage = memoryStorage()} = {}) {
  const win: any = {
    sessionStorage,
    localStorage,
    navigator: {onLine: online},
    crypto: webcrypto,
    assigned: null as string | null,
  }
  const setUrl = (value: string) => {
    const url = new URL(value, win.location ? win.location.href : undefined)
    win.location = {
      href: url.href,
      origin: url.origin,
      pathname: url.pathname,
      search: url.search,
      hash: url.hash,
      assign: (target: string) => {
        win.assigned = target
      },
    }
  }
  setUrl(href)
  win.history = {replaceState: (state: unknown, title: string, url: string) => setUrl(url)}
  return win as Window & {assigned: string | null}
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

  describe('the account of the pilot app\'s sign-in token', () => {
    const tokenWith = (claims: object) =>
      `eyJhbGciOiJFUzI1NiJ9.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.c2lnbmF0dXJl`

    it('reads the verified address it signs in, as the api function normalizes it', () => {
      expect(signInTokenEmail(tokenWith({email: ' Pilot@Example.COM ', email_verified: true, sub: 'p'})))
        .toBe('pilot@example.com')
      // base64url beyond the base64 alphabet and without padding
      const token = tokenWith({email: 'a?b+c@example.com', email_verified: true, n: '~~~>>>???'})
      expect(token.split('.')[1]).toMatch(/[-_]/)
      expect(token.split('.')[1].length % 4).not.toBe(0)
      expect(signInTokenEmail(token)).toBe('a?b+c@example.com')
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
      expect(signInTokenEmail(token)).toBeNull()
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

    it('fails without the sign-in token in the message', async () => {
      answer(401, {})
      const error = await redeemCentralSignInToken('the.sign-in.token').catch(e => e)
      expect(error.message).toBe('Central sign-in answered 401')
      answer(200, {})
      await expect(redeemCentralSignInToken('the.sign-in.token')).rejects.toThrow('no token')
    })
  })
})
