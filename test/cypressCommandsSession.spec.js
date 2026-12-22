// FA5/FA6: the sign-in commands of cypress/support/commands.js by the mode
// of the run (cypress/support/runConfig.js, exposed by cypress.config.js
// for the run's project):
//
// - Firebase mode (cy:test, cy:test:api on cypress-testing): the static
//   logins foo and admin through the `auth` function and the test pilot
//   through createTestEmailToken, each a custom token ({token});
// - session mode (cy:test:sessions on the emulators, firebaseAuth:
//   false): static logins are refused there, so the pilot (cy.login,
//   cy.loginEmail) and the admin (cy.loginAdmin, {user: 'admin'}) sign in
//   through createTestEmailToken, which answers a personal session
//   ({sessionToken, expiresAt, absoluteExpiresAt, kind}); the guest
//   through the `auth` function as a shared session.
//
// Every URL comes from the run's functionsOrigin and databaseUrl; a
// missing or unknown value fails the command, an answer of the other
// mode fails the sign-in. The database's refusal checks send the ID token
// in Firebase mode and no credential in session mode: the session token
// is never sent to the database. The commands run here with a fake
// Cypress whose chain resolves each step in turn.

const CUSTOM_TOKEN = 'eyJhbGciOiJSUzI1NiJ9.eyJ1aWQiOiJ0ZXN0In0.c2ln';
const ID_TOKEN = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJmb28ifQ.aWQtdG9rZW4';
const SESSION_TOKEN = 'cYpReSsSeSsIoNtOkEn0123456789abcdefghijklm';
const ADMIN_SESSION_TOKEN = 'aDmInSeSsIoNtOkEn0123456789abcdefghijklmn';
const GUEST_SESSION_TOKEN = 'gUeStSeSsIoNtOkEn0123456789abcdefghijklmn';

const FIREBASE_RUN = {
  authMode: 'firebase',
  functionsOrigin: 'https://europe-west1-cypress-testing.cloudfunctions.net',
  databaseUrl: 'https://cypress-testing-eu.europe-west1.firebasedatabase.app',
};
const SESSION_RUN = {
  authMode: 'session',
  functionsOrigin: 'http://127.0.0.1:5001/demo-cypress-sessions/europe-west1',
  databaseUrl: 'http://127.0.0.1:9000/?ns=demo-cypress-sessions-default-rtdb',
};

const sessionAnswer = sessionToken => ({
  sessionToken,
  expiresAt: 1800000000000,
  absoluteExpiresAt: 1802000000000,
  kind: 'personal',
});

// A chain of Cypress commands: each step gets the value of the step before,
// promises and nested chains resolved, as Cypress does.
function chainOf(value) {
  const settle = result => (result && result.__chain ? result.__promise : result);
  const promise = Promise.resolve(value).then(settle);
  const chain = {
    __chain: true,
    __promise: promise,
    then: (...args) => chainOf(promise.then(result => settle(args[args.length - 1](result)))),
    should: () => chain,
  };
  return chain;
}

// The request as {method, url, body, qs, ...}, whichever form was used
const requestOf = args => (typeof args[0] === 'object'
  ? args[0]
  : { method: args[0], url: args[1], ...(args[2] === undefined ? {} : { body: args[2] }) });

// Loads the commands with the run's `expose` values; `answer(request)` is
// the body the request gets
function loadCommands(expose, answer = () => ({})) {
  const commands = {};
  const win = {
    firebase: {
      authenticate: jest.fn(() => Promise.resolve()),
      unauth: jest.fn(() => Promise.resolve()),
      getIdToken: jest.fn(() => Promise.resolve(ID_TOKEN)),
    },
  };
  const requests = [];
  global.Cypress = {
    Commands: { add: (name, fn) => { commands[name] = fn; } },
    expose: name => expose[name],
    env: () => undefined,
    log: () => undefined,
  };
  global.cy = {
    request: jest.fn((...args) => {
      const request = requestOf(args);
      requests.push(request);
      return chainOf({ status: 200, body: answer(request) });
    }),
    window: () => chainOf(win),
    get: jest.fn(() => ({ should: jest.fn() })),
  };
  jest.isolateModules(() => {
    require('../cypress/support/commands');
  });
  // Runs a command to its end; rejects when a step fails
  const run = (name, ...args) => {
    try {
      const result = commands[name](...args);
      return Promise.resolve(result && result.__chain ? result.__promise : result);
    } catch (e) {
      return Promise.reject(e);
    }
  };
  return { commands, run, win, requests };
}

// The answers of the functions of a run
const answersOf = run => request => {
  const path = request.url.slice(run.functionsOrigin.length + 1);
  if (run.authMode === 'firebase') {
    return { token: CUSTOM_TOKEN };
  }
  if (path === 'createTestEmailToken') {
    return sessionAnswer(request.body && request.body.user === 'admin' ? ADMIN_SESSION_TOKEN : SESSION_TOKEN);
  }
  if (path === 'auth' && request.body.mode === 'guest_token') {
    return { ...sessionAnswer(GUEST_SESSION_TOKEN), kind: 'guest' };
  }
  return { error: 'static logins are refused in session mode' };
};

describe('cypress/support/commands', () => {
  afterEach(() => {
    delete global.Cypress;
    delete global.cy;
  });

  describe('in Firebase mode (cypress-testing)', () => {
    const load = (answer = answersOf(FIREBASE_RUN)) => loadCommands(FIREBASE_RUN, answer);

    it('signs foo in through the static login of the auth function', async () => {
      const { run, win, requests } = load();

      await run('login');

      expect(requests).toEqual([{
        method: 'POST',
        url: `${FIREBASE_RUN.functionsOrigin}/auth`,
        body: { mode: 'static', username: 'foo', password: 'bar' },
      }]);
      expect(win.firebase.authenticate).toHaveBeenCalledWith(CUSTOM_TOKEN, false);
    });

    it('signs the admin in through the static login of the auth function', async () => {
      const { run, win, requests } = load();

      await run('loginAdmin');

      expect(requests.map(({ url, body }) => [url, body])).toEqual([
        [`${FIREBASE_RUN.functionsOrigin}/auth`, { mode: 'static', username: 'admin', password: '12345' }],
      ]);
      expect(win.firebase.authenticate).toHaveBeenCalledWith(CUSTOM_TOKEN, false);
    });

    it('signs the test e-mail in with its custom token', async () => {
      const { run, win, requests } = load();

      await run('loginEmail');

      expect(requests).toHaveLength(1);
      expect(requests[0].url).toBe(`${FIREBASE_RUN.functionsOrigin}/createTestEmailToken`);
      expect(requests[0].method).toBe('POST');
      expect(requests[0].body).toBeUndefined();
      expect(win.firebase.authenticate).toHaveBeenCalledWith(CUSTOM_TOKEN, false);
    });

    it('signs the guest in with its token as a shared session', async () => {
      const { run, win, requests } = load();

      await run('loginGuest', 'the-guest-access-token');

      expect(requests.map(({ url, body }) => [url, body])).toEqual([
        [`${FIREBASE_RUN.functionsOrigin}/auth`, { mode: 'guest_token', token: 'the-guest-access-token' }],
      ]);
      expect(win.firebase.authenticate).toHaveBeenCalledWith(CUSTOM_TOKEN, true);
    });

    it('fails a sign-in whose answer has no custom token', async () => {
      const { run, win } = load(() => sessionAnswer(SESSION_TOKEN));

      await expect(run('login')).rejects.toThrow(/token/);
      expect(win.firebase.authenticate).not.toHaveBeenCalled();
    });

    it('sends the refusal checks with the ID token, as before', async () => {
      const { run, win, requests } = load();

      await run('databaseRequest', 'GET', '/logins/admin');

      expect(win.firebase.getIdToken).toHaveBeenCalled();
      expect(requests).toEqual([expect.objectContaining({
        method: 'GET',
        url: `${FIREBASE_RUN.databaseUrl}/logins/admin.json`,
        qs: { auth: ID_TOKEN },
        failOnStatusCode: false,
        log: false,
      })]);
    });
  });

  describe('in session mode (cypress-sessions on the emulators)', () => {
    const load = (answer = answersOf(SESSION_RUN)) => loadCommands(SESSION_RUN, answer);

    it('signs the pilot in through createTestEmailToken, not the static login', async () => {
      const { run, win, requests } = load();

      await run('login');

      expect(requests).toHaveLength(1);
      expect(requests[0].method).toBe('POST');
      expect(requests[0].url).toBe(`${SESSION_RUN.functionsOrigin}/createTestEmailToken`);
      expect(requests[0].body).toBeUndefined();
      expect(win.firebase.authenticate).toHaveBeenCalledTimes(1);
      expect(win.firebase.authenticate.mock.calls[0][0]).toBe(SESSION_TOKEN);
      // a personal session, as the test address is a pilot's
      expect(win.firebase.authenticate.mock.calls[0][1]).toBeFalsy();
    });

    it('signs the admin in through createTestEmailToken with the admin address', async () => {
      const { run, win, requests } = load();

      await run('loginAdmin');

      expect(requests.map(({ method, url, body }) => [method, url, body])).toEqual([
        ['POST', `${SESSION_RUN.functionsOrigin}/createTestEmailToken`, { user: 'admin' }],
      ]);
      expect(win.firebase.authenticate.mock.calls[0][0]).toBe(ADMIN_SESSION_TOKEN);
      expect(win.firebase.authenticate.mock.calls[0][1]).toBeFalsy();
    });

    it('signs the test e-mail in with its session', async () => {
      const { run, win, requests } = load();

      await run('loginEmail');

      expect(requests[0].url).toBe(`${SESSION_RUN.functionsOrigin}/createTestEmailToken`);
      expect(win.firebase.authenticate.mock.calls[0][0]).toBe(SESSION_TOKEN);
    });

    it('signs the guest in with its shared session', async () => {
      const { run, win, requests } = load();

      await run('loginGuest', 'the-guest-access-token');

      expect(requests.map(({ url, body }) => [url, body])).toEqual([
        [`${SESSION_RUN.functionsOrigin}/auth`, { mode: 'guest_token', token: 'the-guest-access-token' }],
      ]);
      expect(win.firebase.authenticate).toHaveBeenCalledWith(GUEST_SESSION_TOKEN, true);
    });

    it('fails a sign-in whose answer has no session, without taking a custom token', async () => {
      const { run, win } = load(() => ({ token: CUSTOM_TOKEN }));

      await expect(run('login')).rejects.toThrow(/session/);
      await expect(run('loginAdmin')).rejects.toThrow(/session/);
      expect(win.firebase.authenticate).not.toHaveBeenCalled();
    });

    it('never asks the deployed project', async () => {
      const { run, requests } = load();

      await run('login');
      await run('loginAdmin');
      await run('loginEmail');
      await run('loginGuest', 'the-guest-access-token');

      requests.forEach(({ url }) => expect(url.startsWith(`${SESSION_RUN.functionsOrigin}/`)).toBe(true));
    });

    it('sends the refusal checks to the database emulator without any credential', async () => {
      const { run, win, requests } = load();

      await run('login');
      await run('databaseRequest', 'GET', '/logins/cypress-admin@example%2Ecom');

      const request = requests[requests.length - 1];
      expect(request).toEqual(expect.objectContaining({
        method: 'GET',
        url: 'http://127.0.0.1:9000/logins/cypress-admin%40example%252Ecom.json?ns=demo-cypress-sessions-default-rtdb',
        failOnStatusCode: false,
        log: false,
      }));
      expect(request).not.toHaveProperty('qs');
      expect(request).not.toHaveProperty('headers');
      expect(win.firebase.getIdToken).not.toHaveBeenCalled();
      expect(JSON.stringify(request)).not.toContain(SESSION_TOKEN);
    });

    it('sends a body to the database as given', async () => {
      const { run, requests } = load();

      await run('databaseRequest', 'PATCH', 'settings', { lockDate: 1 });

      expect(requests[0]).toEqual(expect.objectContaining({
        method: 'PATCH',
        url: 'http://127.0.0.1:9000/settings.json?ns=demo-cypress-sessions-default-rtdb',
        body: { lockDate: 1 },
      }));
    });
  });

  it('signs out through the bridge in either mode', async () => {
    for (const runConfig of [FIREBASE_RUN, SESSION_RUN]) {
      const { commands, win } = loadCommands(runConfig);

      commands.logout();
      await new Promise(resolve => setTimeout(resolve, 0));

      expect(win.firebase.unauth).toHaveBeenCalled();
    }
  });

  it('looks for the login page of the mode', () => {
    [[FIREBASE_RUN, '[data-cy=login-form]'], [SESSION_RUN, '[data-cy=central-login]']].forEach(([runConfig, selector]) => {
      const { commands } = loadCommands(runConfig);

      commands.expectLoginPage();

      expect(global.cy.get).toHaveBeenCalledWith(selector);
    });
  });

  describe('without a usable run config', () => {
    it.each([
      ['no auth mode', { ...SESSION_RUN, authMode: undefined }, /authMode/],
      ['an unknown auth mode', { ...SESSION_RUN, authMode: 'sessions' }, /authMode/],
      ['no functions origin', { ...SESSION_RUN, functionsOrigin: undefined }, /functionsOrigin/],
      ['a functions origin with a trailing slash', { ...SESSION_RUN, functionsOrigin: `${SESSION_RUN.functionsOrigin}/` }, /functionsOrigin/],
    ])('fails the sign-in with %s and sends nothing', async (what, runConfig, message) => {
      const { run, requests } = loadCommands(runConfig, answersOf(SESSION_RUN));

      await expect(run('login')).rejects.toThrow(message);
      expect(requests).toEqual([]);
    });

    it('fails a refusal check without a database URL', async () => {
      const { run, requests } = loadCommands({ ...SESSION_RUN, databaseUrl: undefined });

      await expect(run('databaseRequest', 'GET', 'settings')).rejects.toThrow(/databaseUrl/);
      expect(requests).toEqual([]);
    });
  });
});

describe('cypress/support/runConfig', () => {
  const loadRunConfig = expose => {
    global.Cypress = { expose: name => expose[name] };
    let runConfig;
    jest.isolateModules(() => {
      runConfig = require('../cypress/support/runConfig');
    });
    return runConfig;
  };

  afterEach(() => {
    delete global.Cypress;
  });

  it('builds the URLs of the functions of the run', () => {
    expect(loadRunConfig(SESSION_RUN).functionsUrl('api/users/me/session'))
      .toBe(`${SESSION_RUN.functionsOrigin}/api/users/me/session`);
    expect(loadRunConfig(FIREBASE_RUN).functionsUrl('/auth'))
      .toBe(`${FIREBASE_RUN.functionsOrigin}/auth`);
  });

  it('names the users of the sign-ins by mode', () => {
    const firebase = loadRunConfig(FIREBASE_RUN);
    expect(firebase.pilotLoginName()).toBe('foo');
    expect(firebase.adminUid()).toBe('admin');

    const session = loadRunConfig(SESSION_RUN);
    expect(session.pilotLoginName()).toBe('cypress-pilot@example.com');
    expect(session.adminUid()).toBe('cypress-admin@example%2Ecom');
  });

  it('uses the addresses of the seed of the emulator', () => {
    const { TEST_USERS } = require('../tasks/cypressSessions/seed');
    const runConfig = loadRunConfig(SESSION_RUN);

    expect({ pilot: runConfig.PILOT_EMAIL, admin: runConfig.ADMIN_EMAIL }).toEqual(TEST_USERS);
  });

  describe('guestTokenOrSkip', () => {
    it('yields the guest access token in both modes', () => {
      const test = { skip: jest.fn() };

      expect(loadRunConfig(SESSION_RUN).guestTokenOrSkip(test, 'guest')).toBe('guest');
      expect(loadRunConfig(FIREBASE_RUN).guestTokenOrSkip(test, 'guest')).toBe('guest');
      expect(test.skip).not.toHaveBeenCalled();
    });

    it('skips without a token in Firebase mode (the deployed project may have none)', () => {
      const test = { skip: jest.fn() };

      loadRunConfig(FIREBASE_RUN).guestTokenOrSkip(test, null);

      expect(test.skip).toHaveBeenCalledTimes(1);
    });

    it('fails without a token in session mode, where the seed sets it', () => {
      const test = { skip: jest.fn() };

      expect(() => loadRunConfig(SESSION_RUN).guestTokenOrSkip(test, null)).toThrow(/seeded guest access token/);
      expect(test.skip).not.toHaveBeenCalled();
    });
  });

  describe('the guards of one mode', () => {
    let savedIt;
    let savedDescribe;

    beforeEach(() => {
      savedIt = global.it;
      savedDescribe = global.describe;
      global.it = Object.assign(jest.fn(), { skip: jest.fn() });
      global.describe = Object.assign(jest.fn(), { skip: jest.fn() });
    });

    afterEach(() => {
      global.it = savedIt;
      global.describe = savedDescribe;
    });

    it('runs a spec of the run\'s mode as it is', () => {
      const { itInMode, describeInMode } = loadRunConfig(SESSION_RUN);
      const fn = () => undefined;

      itInMode('session', 'only sessions are kept in storage', 'keeps the session', fn);
      describeInMode('session', 'only sessions are kept in storage', 'sessions', fn);

      expect(global.it).toHaveBeenCalledWith('keeps the session', fn);
      expect(global.describe).toHaveBeenCalledWith('sessions', fn);
      expect(global.it.skip).not.toHaveBeenCalled();
    });

    it('shows a spec of the other mode as pending, with its reason', () => {
      const { itInMode, describeInMode } = loadRunConfig(FIREBASE_RUN);
      const fn = () => undefined;

      itInMode('session', 'only sessions are kept in storage', 'keeps the session', fn);
      describeInMode('session', 'no instance sessions here', 'sessions', fn);

      expect(global.it).not.toHaveBeenCalled();
      expect(global.it.skip.mock.calls[0][0]).toBe('keeps the session [session mode only: only sessions are kept in storage]');
      expect(global.describe.skip.mock.calls[0][0]).toBe('sessions [session mode only: no instance sessions here]');
    });

    it.each([[''], ['  '], [undefined]])('refuses a guard without a reason (%p)', (reason) => {
      const { itInMode } = loadRunConfig(FIREBASE_RUN);

      expect(() => itInMode('session', reason, 'x', () => undefined)).toThrow(/reason/);
    });

    it('refuses an unknown mode', () => {
      const { itInMode } = loadRunConfig(FIREBASE_RUN);

      expect(() => itInMode('sessions', 'a reason', 'x', () => undefined)).toThrow(/mode/);
    });
  });
});
