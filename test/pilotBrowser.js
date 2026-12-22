// Test helper: a pilot's browser at an instance that takes the pilot app's
// profile over (centralLogin.profileUrl), for the specs that run the web
// app's own modules from the opening of a page on
// (src/modules/auth/sagas.centralProfile.spec.ts,
// src/containers/centralProfileFlow.spec.tsx). Nothing of the app is fake,
// only what is around it:
//
// - who is signed in: the SDK of Firebase Authentication, or in session
//   mode (firebaseAuth: false) the sessions of the api function;
// - the api function (functions/account, functions/centralSignIn): the
//   session with its flags, the own profile, the sign-in and the take-over
//   with the login's code, which holds once and only with the PKCE verifier
//   and the nonce of its request;
// - the central login: whether it answers, and its answer to the request a
//   page left with (comeBack);
// - leaving the page (location.assign and replace), which jsdom does not do:
//   recorded in `left`;
// - the log: the console and Sentry.
//
// open() starts the app as src/app.tsx does, each time with fresh modules,
// as a browser loads a document; the storages stay. `answers` holds an
// answer per route, which a spec can replace; hold() keeps one back. The
// time is Jest's: wait() lets it pass.

const { createHash, randomFillSync } = require('crypto');
const { inspect } = require('util');
const { setAuthMode, clearAuthMode } = require('./authMode');

const PROJECT_ID = 'lsze-test';
const API = `https://europe-west1-${PROJECT_ID}.cloudfunctions.net/api`;
const LOGIN = 'https://app.dev.flightbox.aero';
const APP_PROFILE = `${LOGIN}/profile`;
const NOW = Date.parse('2026-12-14T10:00:00.000Z');
const SYNCED_AT = '2026-12-14T10:00:01.000Z';

// The routes, as `answers` and `routes()` name them
const DISCOVERY = `GET ${LOGIN}/.well-known/openid-configuration`;
const SESSION = 'GET /users/me/session';
const PROFILE = 'GET /users/me/profile';
const SAVE = 'PATCH /users/me/profile';
const SIGN_IN = 'POST /auth/central';
const TAKE_OVER = 'POST /auth/central/profile';

const PILOT = Object.freeze({ email: 'pilot@example.com', emailVerified: true });
const OTHER = Object.freeze({ email: 'other@example.com', emailVerified: true });
// The pilot's profile in the pilot app
const PILOT_APP_PROFILE = Object.freeze({
  firstname: 'Erika',
  lastname: 'Muster',
  phone: '+41 79 123 45 67',
  aircrafts: [{ immatriculation: 'HBXYZ', aircraftType: 'C172', mtow: 1043, aircraftCategory: 'Flugzeug' }],
});

const respond = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => null },
  json: async () => JSON.parse(JSON.stringify(body)),
  text: async () => JSON.stringify(body),
});

const base64url = bytes => Buffer.from(bytes).toString('base64url');
const sha256 = value => createHash('sha256').update(value).digest();

const hasText = value => typeof value === 'string' && value.trim() !== '';

// What the pilot app's profile may fill (functions/account): nothing the
// pilot saved here
const isEmpty = ({ firstname, lastname, phone, aircrafts = [], centralProfileSyncedAt }) => !centralProfileSyncedAt
  && ![firstname, lastname, phone].some(hasText)
  && !aircrafts.some(aircraft => hasText(aircraft.immatriculation));

function createPilotBrowser() {
  const browser = {};
  let account;
  let watchers = [];
  let grants;
  let page = null;
  let restore = [];

  const uidOf = email => (browser.mode === 'session' ? email.replace(/\./g, '%2E') : `uid-of-${email.split('@')[0]}`);
  const accountOf = user => (user.uid ? { email: null, emailVerified: false, ...user } : { ...user, uid: uidOf(user.email) });
  // The bearer of the account's requests: the ID token or the session
  const bearerOf = ({ uid }) => base64url(sha256(`bearer of ${uid}`));

  // --- Firebase Authentication, as its SDK shows it

  const sdkUser = () => (account ? { ...account, getIdToken: () => browser.idToken() } : null);
  const tell = () => watchers.slice().forEach(watcher => watcher(sdkUser()));
  const firebaseAuth = {
    getAuth: () => ({
      get currentUser() {
        return sdkUser();
      },
    }),
    onAuthStateChanged: (auth, watcher) => {
      watchers.push(watcher);
      Promise.resolve().then(() => watcher(sdkUser()));
    },
    browserSessionPersistence: { type: 'SESSION' },
    setPersistence: async () => undefined,
    signInWithCustomToken: async (auth, token) => {
      account = accountOf(token === `custom-token-of-${OTHER.email}` ? OTHER : PILOT);
      tell();
    },
    signOut: async () => {
      account = null;
      tell();
    },
  };

  // --- the central login

  // Its answer to the request the page left with last: the path the browser
  // comes back to, with a code where a pilot is signed in there
  browser.comeBack = ({ after = 1000, error = null, change = query => query } = {}) => {
    const request = browser.left[browser.left.length - 1].url;
    if (request.origin + request.pathname !== `${LOGIN}/oidc/auth`) {
      throw new Error(`The page did not leave for the login: ${request}`);
    }
    jest.setSystemTime(Date.now() + after);
    const asked = request.searchParams;
    const query = new URLSearchParams({ state: asked.get('state'), iss: LOGIN });
    const refusal = error || (browser.login.account ? null : 'login_required');
    if (refusal) {
      query.set('error', refusal);
    } else {
      const code = `code-${base64url(randomFillSync(Buffer.alloc(16)))}`;
      grants.set(code, {
        challenge: asked.get('code_challenge'),
        nonce: asked.get('nonce'),
        scopes: asked.get('scope').split(' '),
        account: browser.login.account,
      });
      browser.secrets.push(code);
      query.set('code', code);
    }
    return `${new URL(asked.get('redirect_uri')).pathname}?${change(query)}`;
  };

  // A code holds once, with the verifier and the nonce of its request
  const redeem = ({ code, codeVerifier, nonce }) => {
    const grant = grants.get(code);
    grants.delete(code);
    return grant && grant.nonce === nonce && grant.challenge === base64url(sha256(codeVerifier)) ? grant : null;
  };

  // --- the api function

  const personal = () => Boolean(account.email) && account.emailVerified === true;
  const takeOver = () => {
    browser.profile = { ...browser.profile, ...browser.login.profile, centralProfileSyncedAt: SYNCED_AT };
  };
  const mayReadProfile = grant => grant.scopes.includes('pilot-profile:read');

  const usualAnswers = () => ({
    [DISCOVERY]: () => respond(200, { issuer: LOGIN }),
    // As functions/account answers: the flag only where the instance takes
    // the pilot app's profile over
    [SESSION]: () => respond(200, {
      session: {
        admin: false,
        readAccess: false,
        links: account.uid !== 'guest' && account.uid !== 'kiosk',
        hintsDismissable: account.uid !== 'kiosk',
        movementDetectionVisible: false,
        ...(browser.profileUrl ? { centralProfileWanted: personal() && isEmpty(browser.profile) } : {}),
      },
      identity: { ...account, kind: account.email ? 'personal' : account.uid },
    }),
    [PROFILE]: () => respond(200, { profile: { ...browser.profile } }),
    [SAVE]: ({ body }) => {
      browser.profile = Object.fromEntries(
        Object.entries({ ...browser.profile, ...body }).filter(([, value]) => value !== null)
      );
      return respond(200, { profile: { ...browser.profile } });
    },
    [SIGN_IN]: ({ body }) => {
      const grant = redeem(body);
      if (!grant) {
        return respond(401, {});
      }
      if (mayReadProfile(grant) && browser.login.profile) {
        takeOver();
      }
      return respond(200, browser.mode === 'session'
        ? { sessionToken: bearerOf(accountOf(grant.account)), kind: 'personal' }
        : { token: `custom-token-of-${grant.account.email}` });
    },
    [TAKE_OVER]: ({ body }) => {
      const grant = redeem(body);
      if (!grant || !mayReadProfile(grant) || grant.account.email !== account.email) {
        return respond(403, { reason: 'profile-token-rejected' });
      }
      if (!browser.login.profile) {
        return respond(200, { applied: false, reason: 'no-profile' });
      }
      if (!isEmpty(browser.profile)) {
        return respond(200, { applied: false, reason: 'not-empty' });
      }
      takeOver();
      return respond(200, { applied: true });
    },
  });

  const routeOf = (url, method) =>
    `${method} ${url.startsWith(`${API}/`) ? url.slice(API.length).replace(/^\/api\//, '/') : url}`;

  const headerOf = (init, name) => {
    const headers = init.headers || {};
    return (typeof headers.get === 'function' ? headers.get(name) : headers[name]) || null;
  };

  const answerTo = request => {
    const { route, bearer, init } = request;
    if (!route.includes(' /')) {
      // Another origin: an opaque answer has no status, and none comes with
      // cookies the login does not allow
      if (init.mode === 'no-cors') {
        return respond(0, {});
      }
      if (init.credentials === 'include') {
        throw new TypeError('Failed to fetch');
      }
    } else if (route !== SIGN_IN && bearer !== (account && bearerOf(account))) {
      const signedIn = browser.mode === 'session' && [PILOT, OTHER].map(accountOf).find(user => bearerOf(user) === bearer);
      if (!signedIn || route !== SESSION) {
        return respond(401, {});
      }
      // Session mode: the first request with a session says who it is
      account = signedIn;
    }
    const answer = browser.answers[route];
    return answer ? answer(request) : respond(404, {});
  };

  const fetch = (input, init = {}) => {
    const url = String(input);
    const authorization = headerOf(init, 'Authorization');
    const request = {
      route: routeOf(url, init.method || 'GET'),
      init,
      bearer: authorization ? authorization.replace(/^Bearer /, '') : null,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : null,
    };
    const from = page;
    browser.requests.push(request);
    if (request.body && request.body.codeVerifier) {
      browser.secrets.push(request.body.codeVerifier, request.body.nonce);
    }
    return new Promise((resolve, reject) => {
      // A closed page hears no answer
      const settle = how => value => (from === page ? how(value) : undefined);
      if (init.signal) {
        init.signal.addEventListener('abort', () => settle(reject)(init.signal.reason));
      }
      Promise.resolve().then(() => answerTo(request)).then(settle(resolve), settle(reject));
    });
  };

  // The routes asked so far, without those the app asks at every start
  browser.routes = ({ all = false } = {}) => browser.requests
    .map(request => request.route)
    .filter(route => all || (route !== SESSION && route !== PROFILE));

  browser.requestsTo = route => browser.requests.filter(request => request.route === route);

  // Keeps the answers of a route back (or an answer of `browser`, e.g.
  // idToken) until the returned function is called, with another answer if
  // the usual one does not fit
  browser.hold = route => {
    const usual = browser.answers[route];
    let release;
    const released = new Promise(resolve => {
      release = resolve;
    });
    browser.answers[route] = request => released.then(answer => (answer || usual)(request));
    return release;
  };

  // --- the pilot at this browser

  // Signed in here as `user`, e.g. in another tab: Firebase tells the page
  browser.signedInAs = user => {
    account = user && accountOf(user);
    tell();
  };

  // In session mode the browser keeps the session of a sign-in
  browser.keepSession = async user => {
    const token = bearerOf(accountOf(user));
    const { client } = browser.load(() => ({ client: require('../src/util/firebase') }));
    await client.authenticate(token);
    browser.close();
    browser.requests.length = 0;
  };

  // --- the documents

  browser.load = load => {
    browser.close();
    setAuthMode(browser.mode);
    global.__CENTRAL_SIGN_IN__ = browser.centralSignIn ? {
      issuer: LOGIN,
      jwksUri: `${LOGIN}/oidc/jwks`,
      clientId: 'flightbox-web-lsze-test',
      redirectUri: `${window.location.origin}/central-sign-in`,
      ...(browser.profileUrl ? { profileUrl: browser.profileUrl } : {}),
    } : null;
    const listeners = [];
    const add = window.addEventListener;
    window.addEventListener = function (type, listener, options) {
      listeners.push([type, listener, options]);
      return add.call(this, type, listener, options);
    };
    page = {
      close: () => {
        window.addEventListener = add;
        listeners.forEach(([type, listener, options]) => window.removeEventListener(type, listener, options));
      },
    };
    jest.isolateModules(() => {
      Object.assign(page, load());
    });
    return page;
  };

  browser.close = () => {
    if (page) {
      const { close, unmount, task } = page;
      page = null;
      watchers = [];
      if (task) {
        task.cancel();
      }
      if (unmount) {
        unmount();
      }
      close();
    }
  };

  // The app at `path` as src/app.tsx starts it, with the sagas of the
  // session and the profile. `render(page)` shows it (React stays the
  // spec's), and returns what takes it away.
  browser.open = (path, render = null) => {
    browser.close();
    window.history.replaceState(null, '', path);
    return browser.load(() => {
      const { history } = require('../src/history');
      const { applyMiddleware, combineReducers, createStore } = require('redux');
      const createSagaMiddleware = require('redux-saga').default;
      const { all, fork } = require('redux-saga/effects');
      const auth = require('../src/modules/auth');
      const profile = require('../src/modules/profile');
      const autoRestart = require('../src/util/autoRestartSaga').default;
      const { FIREBASE_AUTHENTICATION_EVENT } = require('../src/modules/auth/actions');

      const actions = [];
      const sagaMiddleware = createSagaMiddleware();
      const record = () => next => action => {
        actions.push(action);
        return next(action);
      };
      const store = createStore(combineReducers({
        auth: auth.default,
        profile: profile.default,
        settings: (state = { privacyPolicyUrl: { url: null } }) => state,
        ui: (state = { showLogin: false }) => state,
      }), applyMiddleware(record, sagaMiddleware));
      const started = {
        history,
        store,
        actions,
        // Whether the page shows anything but its loading state (App.tsx)
        shown: () => store.getState().auth.initialized === true,
        // The sessions the page was told, null for none
        events: () => actions
          .filter(action => action.type === FIREBASE_AUTHENTICATION_EVENT)
          .map(action => action.payload.authData),
        profile: () => store.getState().profile.profile,
      };
      let starts = 0;
      started.task = sagaMiddleware.run(autoRestart(function* sagas() {
        starts += 1;
        if (starts > 1) {
          browser.restarts += 1;
        }
        if (starts > 5) {
          // An error at each start: the app would start them for ever
          yield new Promise(() => undefined);
        }
        yield all([fork(auth.sagas), fork(profile.sagas)]);
      }));
      if (render) {
        started.unmount = render(started);
      }
      return started;
    });
  };

  // Lets `ms` pass, with all that is due
  browser.wait = ms => jest.advanceTimersByTimeAsync(ms);
  // Lets the answers that are there arrive, and the page draw them (React
  // draws in timeouts here, one after the other): 20 ms
  browser.settle = async () => {
    for (let i = 0; i < 20; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await jest.advanceTimersByTimeAsync(1);
    }
  };

  // --- around a spec

  browser.setUp = ({ mode = 'firebase' } = {}) => {
    browser.tearDown();
    jest.useFakeTimers({ now: NOW });
    localStorage.clear();
    sessionStorage.clear();
    account = null;
    grants = new Map();
    Object.assign(browser, {
      mode,
      requests: [],
      left: [],
      log: [],
      // How often an error nobody caught ended the app's sagas, which then
      // all start anew, whatever they were at
      restarts: 0,
      // Whether the instance has the silent sign-in, and whether that takes
      // the pilot app's profile over (null: no)
      centralSignIn: true,
      profileUrl: `${LOGIN}/flightbox/profile`,
      // The profile stored here, answered as it is: with an address where
      // the spec gives it one (functions/account answers the session's)
      profile: {},
      // Who is signed in at the login, and their profile in the pilot app
      login: { account: PILOT, profile: { ...PILOT_APP_PROFILE } },
      answers: usualAnswers(),
      idToken: async () => bearerOf(account),
      // What must never be logged; the codes and their proofs are added
      secrets: [
        ...[PILOT, OTHER].flatMap(user => [user.email, `custom-token-of-${user.email}`]),
        PILOT_APP_PROFILE.firstname,
        PILOT_APP_PROFILE.lastname,
        PILOT_APP_PROFILE.phone,
        PILOT_APP_PROFILE.aircrafts[0].immatriculation,
      ],
    });
    browser.secrets.push(...[PILOT, OTHER].map(user => bearerOf(accountOf(user))));

    global.__FIREBASE_PROJECT_ID__ = PROJECT_ID;
    global.__FIREBASE_API_KEY__ = 'test-api-key';
    const usual = {
      fetch: global.fetch,
      conf: global.__CONF__,
      crypto: Object.getOwnPropertyDescriptor(window, 'crypto'),
    };
    global.fetch = fetch;
    global.__CONF__ = { ...(global.__CONF__ || {}), aerodrome: { ICAO: 'LSZE', name: 'Bad Ragaz' } };
    Object.defineProperty(window, 'crypto', {
      configurable: true,
      value: {
        getRandomValues: bytes => randomFillSync(bytes),
        // Without the thread pool, whose answers no fake timer brings
        subtle: { digest: async (name, data) => new Uint8Array(sha256(Buffer.from(data))).buffer },
      },
    });
    // jsdom protects window.location itself: its implementation behind it
    const location = window.location[Object.getOwnPropertySymbols(window.location)[0]];
    const spies = ['assign', 'replace'].map(how => jest.spyOn(location, how).mockImplementation(url => {
      browser.left.push({ how, url: new URL(url, window.location.href) });
    }));
    const log = (...values) => browser.log.push(values.map(value => inspect(value, { depth: 6 })).join(' '));
    browser.sentry = { captureException: log, captureMessage: log };
    spies.push(...['error', 'warn', 'info', 'log', 'debug'].map(how => jest.spyOn(console, how).mockImplementation(log)));

    restore = [
      () => spies.forEach(spy => spy.mockRestore()),
      () => Object.defineProperty(window, 'crypto', usual.crypto),
      () => {
        global.fetch = usual.fetch;
        clearAuthMode();
        global.__CONF__ = usual.conf;
        delete global.__CENTRAL_SIGN_IN__;
        delete global.__FIREBASE_PROJECT_ID__;
        delete global.__FIREBASE_API_KEY__;
      },
    ];
  };

  browser.tearDown = () => {
    browser.close();
    restore.forEach(undo => undo());
    restore = [];
    window.history.replaceState(null, '', '/');
    localStorage.clear();
    sessionStorage.clear();
    jest.useRealTimers();
  };

  // What the log holds of what it must not
  browser.leaks = () => browser.secrets.filter(secret => browser.log.some(line => line.includes(secret)));

  browser.firebaseApp = { initializeApp: () => ({}), getApps: () => [{}] };
  browser.firebaseAuth = firebaseAuth;
  return browser;
}

module.exports = {
  createPilotBrowser,
  respond,
  LOGIN,
  APP_PROFILE,
  NOW,
  SYNCED_AT,
  PILOT,
  OTHER,
  PILOT_APP_PROFILE,
  DISCOVERY,
  SESSION,
  PROFILE,
  SAVE,
  SIGN_IN,
  TAKE_OVER,
};
