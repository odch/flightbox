// The pilot app's profile when the page opens: a pilot is signed in here
// already and the profile here is still empty. Before the page shows
// anything, the central login is asked, without a page of its own; it sends
// the browser back with a code, which the api function takes the pilot
// app's profile over with. Then the page starts as always, whatever came of
// it: this must never keep a pilot from recording a movement.
//
// Run with the web app's own modules from the opening of the page on
// (test/pilotBrowser.js): the history, the sagas and reducers of session
// and profile, util/centralSignIn and the requests, in a browser whose
// storages last from page to page.

import {
  createPilotBrowser,
  respond,
  LOGIN,
  SYNCED_AT,
  PILOT,
  OTHER,
  PILOT_APP_PROFILE,
  DISCOVERY,
  SESSION,
  PROFILE,
  SIGN_IN,
  TAKE_OVER,
} from '../../../test/pilotBrowser';

const mockBrowser: any = createPilotBrowser();
const browser = mockBrowser;

jest.mock('firebase/app', () => mockBrowser.firebaseApp);
jest.mock('firebase/auth', () => mockBrowser.firebaseAuth);
jest.mock('@sentry/react', () => mockBrowser.sentry);
jest.mock('../../i18n', () => ({language: 'de', changeLanguage: jest.fn()}));

const MINUTE = 60 * 1000;
const ASKED_KEY = 'flightbox_centralProfile_asked';
const TRIED_KEY = 'flightbox_centralSignIn_tried';

// What the app keeps of a session (sagas.spec.ts), as without all this
const sessionOf = (uid: string, email: string | null) => ({
  uid,
  expiration: expect.anything(),
  token: undefined,
  admin: false,
  readAccess: false,
  guest: false,
  kiosk: false,
  local: false,
  links: true,
  hintsDismissable: true,
  movementDetectionVisible: false,
  email,
  emailVerified: true,
});

const PILOT_SESSION = sessionOf('uid-of-pilot', 'pilot@example.com');
const OTHER_SESSION = sessionOf('uid-of-other', 'other@example.com');
const TAKEN_OVER = {...PILOT_APP_PROFILE, centralProfileSyncedAt: SYNCED_AT};

const open = async (path = '/#/') => {
  const page = browser.open(path);
  await browser.settle();
  return page;
};

// The page the login sends the browser back to
const comeBack = (answer = {}) => open(browser.comeBack(answer));

// The page started as always, with the profile stored here
const expectStarted = (page: any, session: object = PILOT_SESSION) => {
  expect(page.events()).toEqual([session]);
  expect(page.shown()).toBe(true);
  expect(page.profile()).toEqual({aircrafts: [], ...browser.profile});
};

const expectNothingShown = (page: any) => {
  expect(page.events()).toEqual([]);
  expect(page.shown()).toBe(false);
  expect(browser.requestsTo(PROFILE)).toEqual([]);
};

describe('modules/auth/sagas: the pilot app\'s profile when the page opens', () => {
  beforeEach(() => {
    browser.setUp();
    browser.signedInAs(PILOT);
  });

  afterEach(() => {
    const leaks = browser.leaks();
    jest.restoreAllMocks();
    browser.tearDown();
    // No code, proof, token, address, name, phone or registration,
    // whatever failed
    expect(leaks).toEqual([]);
    expect(browser.restarts).toBe(0);
  });

  describe.each(['firebase', 'session'])('of a pilot signed in here, whose profile is empty (%s mode)', mode => {
    const session = mode === 'session' ? sessionOf('pilot@example%2Ecom', 'pilot@example.com') : PILOT_SESSION;

    beforeEach(async () => {
      browser.setUp({mode});
      if (mode === 'session') {
        await browser.keepSession(PILOT);
      } else {
        browser.signedInAs(PILOT);
      }
    });

    it('asks the login in place of the page, which shows nothing yet', async () => {
      const page = await open('/#/departure/new');

      expect(browser.routes()).toEqual([DISCOVERY]);
      expect(browser.left).toHaveLength(1);
      const [{how, url}] = browser.left;
      expect(how).toBe('replace');
      expect(url.origin + url.pathname).toBe(`${LOGIN}/oidc/auth`);
      expect(url.searchParams.get('prompt')).toBe('none');
      expect(url.searchParams.get('scope')).toBe('openid email pilot-profile:read');
      expect(url.searchParams.get('redirect_uri')).toBe(`${window.location.origin}/central-sign-in`);

      // However long the login takes to show up
      await browser.wait(MINUTE);
      expectNothingShown(page);
      expect(browser.left).toHaveLength(1);
      expect(browser.log).toEqual([]);
    });

    it('takes the profile over with the login\'s code, then starts with it where the pilot was', async () => {
      await open('/#/departure/new');
      const page = await comeBack();

      expect(browser.requests.map((request: any) => request.route))
        .toEqual([SESSION, DISCOVERY, SESSION, TAKE_OVER, PROFILE]);
      const [request] = browser.requestsTo(TAKE_OVER);
      expect(request.bearer).toBe(await browser.idToken());
      expect(request.body).toEqual({
        code: expect.any(String), codeVerifier: expect.any(String), nonce: expect.any(String),
      });
      expectStarted(page, session);
      expect(page.profile()).toEqual(TAKEN_OVER);
      expect(window.location.pathname + window.location.search + window.location.hash).toBe('/#/departure/new');
      expect(browser.left).toHaveLength(1);
      expect(browser.log).toEqual([]);
    });

    it('does not ask again once it has the profile', async () => {
      await open();
      await comeBack();
      browser.requests.length = 0;
      await browser.wait(10 * MINUTE);

      expectStarted(await open(), session);
      expect(browser.routes()).toEqual([]);
      expect(browser.left).toHaveLength(1);
    });
  });

  describe('while the profile is taken over', () => {
    it('shows nothing, and loads the profile only afterwards', async () => {
      await open();
      const release = browser.hold(TAKE_OVER);
      const page = await comeBack();
      await browser.wait(5000);
      expect(browser.requestsTo(TAKE_OVER)).toHaveLength(1);
      expectNothingShown(page);

      release();
      await browser.settle();
      expectStarted(page);
      expect(page.profile()).toEqual(TAKEN_OVER);
    });

    // The function waits for the login, the pilot app and the database: the
    // pilot does not
    it('starts after 15 seconds without an answer, once', async () => {
      await open();
      const release = browser.hold(TAKE_OVER);
      const page = await comeBack();
      await browser.wait(14900);
      expectNothingShown(page);
      await browser.wait(100);
      expectStarted(page);

      release();
      await browser.settle();
      expect(page.events()).toHaveLength(1);
      expect(browser.left).toHaveLength(1);
    });

    it('starts after 15 seconds, too, when the session\'s token does not come', async () => {
      await open();
      const idToken = browser.idToken;
      const tokens = [idToken, () => new Promise(() => undefined)];
      browser.idToken = () => (tokens.shift() || idToken)();
      const page = await comeBack();
      await browser.wait(14900);
      expectNothingShown(page);
      await browser.wait(100);
      expectStarted(page);
      expect(browser.requestsTo(TAKE_OVER)).toEqual([]);
    });
  });

  describe('whatever comes of the take-over', () => {
    const REFUSED = {reason: 'profile-token-rejected'};

    it('leaves another account\'s profile alone, and the session here as it is', async () => {
      // e.g. someone else used the pilot app in this browser last
      browser.login.account = OTHER;
      browser.profile = {language: 'de'};
      await open();
      const page = await comeBack();

      expect(browser.requestsTo(TAKE_OVER)).toHaveLength(1);
      expect(browser.requestsTo(SIGN_IN)).toEqual([]);
      expectStarted(page);
      expect(page.profile()).toEqual({language: 'de', aircrafts: []});
      expect(browser.log).not.toEqual([]);
    });

    it('starts when the pilot app has no profile either', async () => {
      browser.login.profile = null;
      await open();
      const page = await comeBack();

      expect(browser.requestsTo(TAKE_OVER)).toHaveLength(1);
      expectStarted(page);
      expect(browser.left).toHaveLength(1);
    });

    it('starts with what was saved here meanwhile', async () => {
      await open();
      const release = browser.hold(TAKE_OVER);
      const page = await comeBack();
      browser.profile = {phone: '+41 79 000 00 00'};
      release();
      await browser.settle();

      expectStarted(page);
      expect(page.profile()).toEqual({phone: '+41 79 000 00 00', aircrafts: []});
    });

    it.each([
      ['refuses the code or its scope', () => respond(403, REFUSED)],
      ['takes the request for malformed', () => respond(400, {})],
      ['fails', () => respond(500, {})],
      ['cannot be reached', () => { throw new TypeError('Failed to fetch'); }],
      ['answers no JSON', () => ({...respond(200, {}), json: async () => { throw new SyntaxError('Unexpected token <'); }})],
    ])('starts when the function %s, and logs it', async (_, answer) => {
      await open();
      browser.answers[TAKE_OVER] = answer;
      const page = await comeBack();

      expect(browser.requestsTo(TAKE_OVER)).toHaveLength(1);
      expectStarted(page);
      expect(browser.left).toHaveLength(1);
      expect(browser.log).not.toEqual([]);
    });

    it('starts when there is no token of the session, and logs it', async () => {
      await open();
      const idToken = browser.idToken;
      const tokens = [idToken, async () => { throw new Error('auth/network-request-failed'); }];
      browser.idToken = () => (tokens.shift() || idToken)();
      const page = await comeBack();

      expect(browser.requestsTo(TAKE_OVER)).toEqual([]);
      expectStarted(page);
      expect(browser.log).not.toEqual([]);
    });
  });

  describe('without a code of the login', () => {
    // Also minutes later: one start asks once
    it.each([
      ['login_required', 1000],
      ['login_required', 5 * MINUTE],
      ['interaction_required', 5 * MINUTE],
      ['access_denied', 5 * MINUTE],
      ['temporarily_unavailable', 5 * MINUTE],
    ])('starts at once, without asking again: %s after %s ms', async (error, after) => {
      await open('/#/arrival/new');
      const page = await comeBack({error, after});

      expectStarted(page);
      expect(browser.routes()).toEqual([DISCOVERY]);
      expect(browser.left).toHaveLength(1);
      expect(window.location.hash).toBe('#/arrival/new');
    });

    it.each([
      ['another login', (query: URLSearchParams) => query.set('iss', 'https://evil.example')],
      ['a login that does not name itself', (query: URLSearchParams) => query.delete('iss')],
      ['a request this tab did not send', (query: URLSearchParams) => query.set('state', 'other')],
    ])('uses no code of %s', async (_, change) => {
      await open();
      const page = await comeBack({
        change: (query: URLSearchParams) => {
          change(query);
          return query;
        },
      });

      expect(browser.routes()).toEqual([DISCOVERY]);
      expectStarted(page);
    });

    it('uses no answer that comes after ten minutes', async () => {
      await open();
      const page = await comeBack({after: 11 * MINUTE});

      expect(browser.routes()).toEqual([DISCOVERY]);
      expectStarted(page);
    });
  });

  describe('when the login does not answer', () => {
    it.each([
      ['an error', () => respond(503, {})],
      ['nothing', () => { throw new TypeError('Failed to fetch'); }],
    ])('starts at once as always: %s', async (_, answer) => {
      browser.answers[DISCOVERY] = answer;
      const page = await open();

      expectStarted(page);
      expect(browser.left).toEqual([]);
      expect(browser.routes()).toEqual([DISCOVERY]);
    });

    it('waits 10 seconds for it, then starts and stays', async () => {
      const release = browser.hold(DISCOVERY);
      const page = await open();
      await browser.wait(9900);
      expectNothingShown(page);
      await browser.wait(100);
      expectStarted(page);

      release();
      await browser.settle();
      expect(page.events()).toHaveLength(1);
      expect(browser.left).toEqual([]);
    });

    it('starts where the browser keeps nothing', async () => {
      jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      });
      const page = await open();

      expectStarted(page);
      expect(browser.left).toEqual([]);
    });

    it('starts when the request cannot be made', async () => {
      (window.crypto as any).subtle.digest = async () => { throw new Error('OperationError'); };
      const page = await open();

      expectStarted(page);
      expect(browser.left).toEqual([]);
    });
  });

  // A pilot who never used the pilot app, an app that is down: the page
  // goes to the login and back three times a day at most.
  describe('never in a loop', () => {
    const CASES: [string, () => void][] = [
      ['nobody is signed in at the login', () => { browser.login.account = null; }],
      ['another account is', () => { browser.login.account = OTHER; }],
      ['the pilot app has no profile', () => { browser.login.profile = null; }],
      ['the profile stays empty', () => { browser.answers[TAKE_OVER] = () => respond(200, {applied: true}); }],
      ['the function fails', () => { browser.answers[TAKE_OVER] = () => respond(500, {}); }],
      ['the login does not answer', () => { browser.answers[DISCOVERY] = () => respond(503, {}); }],
    ];

    it.each(CASES)('asks three times a day however often the page opens: %s', async (_, prepare) => {
      prepare();
      for (let opening = 0; opening < 5; opening += 1) {
        await browser.wait(10 * MINUTE);
        const left = browser.left.length;
        let page = await open();
        if (browser.left.length > left) {
          page = await comeBack();
        }
        // The pilot sees the app each time
        expectStarted(page);
      }
      expect(browser.requestsTo(DISCOVERY)).toHaveLength(3);
      expect(browser.left.length).toBeLessThanOrEqual(3);
    });

    it.each(CASES)('does not ask again within a minute: %s', async (_, prepare) => {
      prepare();
      await open();
      if (browser.left.length > 0) {
        await comeBack();
      }
      await browser.wait(50 * 1000);
      expectStarted(await open());
      expect(browser.requestsTo(DISCOVERY)).toHaveLength(1);
    });
  });

  describe('when the account changes meanwhile (another tab)', () => {
    it.each([
      ['signs in to another one', OTHER, [OTHER_SESSION]],
      ['signs out', null, [null]],
    ])('leaves the page to the new state while the profile is taken over: the pilot %s', async (_, user, events) => {
      await open();
      const release = browser.hold(TAKE_OVER);
      const page = await comeBack();
      browser.signedInAs(user);
      await browser.settle();
      release();
      await browser.wait(15000);

      expect(page.events()).toEqual(events);
    });

    it.each([
      ['signs in to another one', OTHER, [OTHER_SESSION]],
      ['signs out', null, [null]],
    ])('leaves the page to the new state while the login is asked: the pilot %s', async (_, user, events) => {
      const release = browser.hold(DISCOVERY);
      const page = await open();
      browser.signedInAs(user);
      await browser.settle();
      release(() => respond(503, {}));
      await browser.wait(10000);

      expect(page.events()).toEqual(events);
    });

    it('leaves the page to a session that has ended (session mode)', async () => {
      browser.setUp({mode: 'session'});
      await browser.keepSession(PILOT);
      await open();
      browser.answers[TAKE_OVER] = () => respond(401, {});
      const page = await comeBack();
      await browser.wait(15000);

      expect(page.events()).toEqual([null]);
    });
  });

  describe('exactly as before', () => {
    const expectNotAsked = () => {
      expect(browser.routes()).toEqual([]);
      expect(browser.left).toEqual([]);
      expect(localStorage.getItem(ASKED_KEY)).toBeNull();
    };

    // The session of the api function, with the flag whatever the account
    const wanted = (flags = {}) => {
      const session = browser.answers[SESSION];
      browser.answers[SESSION] = async (request: any) => {
        const answer = await session(request).json();
        return respond(200, {...answer, session: {...answer.session, centralProfileWanted: true, ...flags}});
      };
    };

    it.each([
      ['with first and last name', {firstname: 'Erika', lastname: 'Muster'}],
      ['with a phone alone', {phone: '+41 79 000 00 00'}],
      ['taken over from the pilot app', {firstname: 'Erika', centralProfileSyncedAt: SYNCED_AT}],
    ])('starts with a profile %s', async (_, profile) => {
      browser.profile = profile;
      expectStarted(await open());
      expectNotAsked();
    });

    it('starts with a session whose address is not verified', async () => {
      browser.signedInAs({...PILOT, emailVerified: false});
      expectStarted(await open(), {...PILOT_SESSION, emailVerified: false});
      expectNotAsked();
    });

    it.each(['guest', 'kiosk'])('starts for the %s, whatever its session says', async uid => {
      browser.signedInAs({uid});
      wanted();
      const page = await open();
      expect(page.events()).toEqual([expect.objectContaining({uid, [uid]: true, local: true})]);
      expect(page.shown()).toBe(true);
      expect(browser.requestsTo(PROFILE)).toEqual([]);
      expectNotAsked();
    });

    it('starts where the instance takes no profile over', async () => {
      browser.profileUrl = null;
      expectStarted(await open());
      expectNotAsked();
    });

    // The web app and the functions are deployed one after the other
    it('starts where only the functions take it over yet', async () => {
      browser.profileUrl = null;
      wanted();
      expectStarted(await open());
      expectNotAsked();
    });

    it.each(['false', undefined, 1])('starts when the session\'s flag is %p', async value => {
      wanted({centralProfileWanted: value});
      expectStarted(await open());
      expectNotAsked();
    });

    it('starts where the instance has no profiles', async () => {
      (global as any).__CONF__.profileEnabled = false;
      const page = await open();
      expect(page.events()).toEqual([PILOT_SESSION]);
      expectNotAsked();
    });

    it('starts when the session cannot be loaded, also on the login\'s answer', async () => {
      await open();
      browser.answers[SESSION] = () => respond(500, {});
      const page = await comeBack();
      expect(page.events()).toEqual([PILOT_SESSION]);
      expect(browser.requestsTo(TAKE_OVER)).toEqual([]);
      expect(browser.requestsTo(SIGN_IN)).toEqual([]);
    });

    it('starts on the login\'s answer when the profile is no longer empty', async () => {
      await open();
      browser.profile = {phone: '+41 79 000 00 00'};
      const page = await comeBack();
      expectStarted(page);
      expect(browser.requestsTo(TAKE_OVER)).toEqual([]);
      expect(browser.requestsTo(SIGN_IN)).toEqual([]);
    });

    // The pilot signs in on the login page: the page goes on where it is
    it('signs in on a page that is shown already', async () => {
      browser.signedInAs(null);
      sessionStorage.setItem(TRIED_KEY, '1');
      const page = await open();
      expect(page.events()).toEqual([null]);
      expect(page.shown()).toBe(true);

      browser.signedInAs(PILOT);
      await browser.settle();
      expect(page.events()).toEqual([null, PILOT_SESSION]);
      await browser.wait(5 * MINUTE);
      expect(page.events()).toHaveLength(2);
      expectNotAsked();
    });

    it('takes the profile over with the token of the pilot app\'s link, without asking the login', async () => {
      const tokenOf = (claims: object) => `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.c2ln`;
      const token = tokenOf({email: 'pilot@example.com', email_verified: true, scope: 'pilot-profile:read'});
      browser.secrets.push(token);
      browser.answers[TAKE_OVER] = () => {
        browser.profile = TAKEN_OVER;
        return respond(200, {applied: true});
      };
      const page = await open(`/?signIn=central#signInToken=${tokenOf({email: 'pilot@example.com', email_verified: true})}`
        + `&profileToken=${token}`);

      expectStarted(page);
      expect(page.profile()).toEqual(TAKEN_OVER);
      expect(browser.routes()).toEqual([TAKE_OVER]);
      expect(browser.requestsTo(TAKE_OVER)[0].body).toEqual({token});
      expect(browser.left).toEqual([]);
    });
  });

  // The code asks for the profile of a session here: it is no sign-in
  describe('without a session on the page the login sends the browser back to', () => {
    beforeEach(async () => {
      await open('/#/movements');
      browser.close();
      browser.signedInAs(null);
    });

    it('signs no one in with the code, but asks for the sign-in as on any page', async () => {
      const page = await comeBack();

      expect(browser.routes()).toEqual([DISCOVERY]);
      expect(page.events()).toEqual([null]);
      expect(browser.left).toHaveLength(2);
      expect(browser.left[1].how).toBe('assign');
      expect(browser.left[1].url.searchParams.get('prompt')).toBe('none');
      expect(browser.left[1].url.searchParams.get('state')).not.toBe(browser.left[0].url.searchParams.get('state'));

      const signedIn = await comeBack();
      expect(browser.routes()).toEqual([DISCOVERY, SIGN_IN]);
      expect(signedIn.events()).toEqual([null, PILOT_SESSION]);
      expect(window.location.hash).toBe('#/movements');
    });

    it.each([
      ['a code', {}],
      ['an error', {error: 'login_required'}],
      ['another login\'s answer', {change: (query: URLSearchParams) => {
        query.set('iss', 'https://evil.example');
        return query;
      }}],
    ])('shows the login page where this tab tried the sign-in already: %s', async (_, answer) => {
      sessionStorage.setItem(TRIED_KEY, '1');
      const page = await comeBack(answer);

      expect(browser.routes()).toEqual([DISCOVERY]);
      expect(page.events()).toEqual([null]);
      expect(page.shown()).toBe(true);
      // Without a failure: the pilot asked for nothing
      expect(page.store.getState().auth.centralSignInFailure).toBe(false);
      expect(browser.left).toHaveLength(1);
    });
  });

  describe('beside the silent sign-in', () => {
    beforeEach(async () => {
      browser.login.profile = null;
      browser.signedInAs(null);
      await open();
      expect(browser.left.map(({how}: any) => how)).toEqual(['assign']);
    });

    it('does not ask right after it, which asked for the profile as well', async () => {
      const page = await comeBack();

      expect(browser.routes()).toEqual([SIGN_IN]);
      expect(page.events()).toEqual([null, PILOT_SESSION]);
      expect(page.shown()).toBe(true);
      expect(browser.left).toHaveLength(1);
    });

    it('hands no code of the sign-in to the profile, for a session from another tab', async () => {
      browser.signedInAs(PILOT);
      const page = await comeBack();

      expect(browser.requestsTo(TAKE_OVER)).toEqual([]);
      expectStarted(page);
      expect(browser.left).toHaveLength(1);
    });
  });
});
