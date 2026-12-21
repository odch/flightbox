// FA5: the facade src/util/firebase.ts in a build of session mode
// (firebaseAuth: false, __FIREBASE_AUTH__ false): the instance's own
// sessions (functions/sessions) behind the same functions as Firebase
// Authentication, so its callers stay as they are.
//
// - authenticate(sessionToken, shared): keeps the token of a sign-in's
//   answer ({sessionToken, ...}) once the server knows it (GET
//   /users/me/session): a personal session in localStorage, a shared
//   (guest, kiosk) one in sessionStorage, which does not outlive the
//   browser session; never in the URL. A new sign-in replaces the session
//   kept before. Rejects and keeps nothing when the server refuses it.
// - A sign-in that replaces a session, or is not taken because the server
//   could not say who it is, ends that session at the server (best
//   effort), so no dropped session stays valid until it expires.
// - watchAuthState(callback): tells the identity kept with the token at
//   once (as Firebase its persisted user) and asks the server who it is:
//   the callback gets {uid, email, emailVerified, ...} (guest and kiosk by
//   their uids, as with Firebase) or null without a session. A 401
//   forgets the token (null); a 5xx or a network error keeps it and tells
//   no null (an outage is no sign-out), so the app starts during an
//   outage. A sign-in or sign-out in another tab is followed (storage
//   event).
// - getIdToken(): the session token; rejects when signed out.
// - unauth(): POST /auth/session/sign-out with the token, then forgets it
//   and tells null; also when the request fails.
// - requestSignInCode, verifyOtpCode: not in this mode (centralLoginOnly);
//   they reject without a request.
// - isSignedIn, currentUid: of the identity the server answered.
// - Never a token in the console, the URL or the user handed out.

import {createHarness, settle, holds, snapshot, changedKeys, storageEventOf} from '../../test/sessionClientHarness';
import {PERSONAL_EMAIL, PERSONAL_UID, API, tokenOf, authorizationOf, respond} from '../../test/fakeSessionApi';

const harness = createHarness();
let api: any;

const loadSessionClient = (): any => harness.loadIn('session', () => require('./firebase'));

// A watcher that records what it was told
const watcher = () => {
  const calls: any[] = [];
  const callback = jest.fn(user => {
    calls.push(user);
  });
  return {callback, calls, last: () => calls[calls.length - 1]};
};

const signOutCalls = () => api.callsTo('/auth/session/sign-out');

describe('util/firebase in session mode', () => {
  let consoleSpies: jest.SpyInstance[];

  beforeEach(() => {
    api = harness.setUp();
    consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const)
      .map(method => jest.spyOn(console, method).mockImplementation(() => undefined));
  });

  afterEach(() => {
    harness.tearDown();
    consoleSpies.forEach(spy => spy.mockRestore());
    jest.useRealTimers();
  });

  const consoleTexts = () => consoleSpies.flatMap(spy => spy.mock.calls.map(args => args.map(arg => {
    if (arg instanceof Error) {
      return `${arg.message} ${arg.stack}`;
    }
    try {
      return typeof arg === 'string' ? arg : JSON.stringify(arg);
    } catch (e) {
      return String(arg);
    }
  }).join(' ')));

  describe('authenticate', () => {
    it('keeps a personal session in localStorage, not in sessionStorage', async () => {
      const client = loadSessionClient();
      const {sessionToken} = api.issue('personal');

      await client.authenticate(sessionToken);

      expect(holds(localStorage, sessionToken)).toBe(true);
      expect(holds(sessionStorage, sessionToken)).toBe(false);
    });

    it.each(['guest', 'kiosk'])('keeps a shared %s session in sessionStorage alone', async (kind) => {
      const client = loadSessionClient();
      const {sessionToken} = api.issue(kind);

      await client.authenticate(sessionToken, true);

      expect(holds(sessionStorage, sessionToken)).toBe(true);
      expect(holds(localStorage, sessionToken)).toBe(false);
    });

    it('replaces the session kept before', async () => {
      const client = loadSessionClient();
      const guest = api.issue('guest').sessionToken;
      const personal = api.issue('personal').sessionToken;

      await client.authenticate(guest, true);
      await client.authenticate(personal);

      expect(holds(sessionStorage, guest)).toBe(false);
      expect(holds(localStorage, guest)).toBe(false);
      expect(holds(localStorage, personal)).toBe(true);
      await expect(client.getIdToken()).resolves.toBe(personal);
    });

    it('never puts the token in the URL', async () => {
      const client = loadSessionClient();
      const {sessionToken} = api.issue('personal');

      await client.authenticate(sessionToken);

      expect(window.location.href).not.toContain(sessionToken);
    });

    it('asks the server who the session is and tells the watcher', async () => {
      const client = loadSessionClient();
      const {callback, last} = watcher();
      client.watchAuthState(callback);
      await settle();
      expect(callback).toHaveBeenCalledWith(null);
      const {sessionToken} = api.issue('personal');

      await client.authenticate(sessionToken);
      await settle();

      expect(last()).toEqual(expect.objectContaining({uid: PERSONAL_UID, email: PERSONAL_EMAIL, emailVerified: true}));
      expect(api.callsTo('/users/me/session').map(([, init]) => authorizationOf(init)))
        .toContain(`Bearer ${sessionToken}`);
      expect(client.isSignedIn()).toBe(true);
      expect(client.currentUid()).toBe(PERSONAL_UID);
    });

    it('hands out a user without the token', async () => {
      const client = loadSessionClient();
      const {callback, last} = watcher();
      client.watchAuthState(callback);
      const {sessionToken} = api.issue('personal');

      await client.authenticate(sessionToken);
      await settle();

      expect(last()).not.toBeNull();
      expect(JSON.stringify(last())).not.toContain(sessionToken);
    });

    it('ends the personal session it replaces at the server', async () => {
      const client = loadSessionClient();
      const first = api.issue('personal').sessionToken;
      const second = api.issue('personal').sessionToken;
      await client.authenticate(first);

      await client.authenticate(second);
      await settle();

      expect(signOutCalls().map(([, init]) => authorizationOf(init))).toEqual([`Bearer ${first}`]);
      expect(api.sessions.has(first)).toBe(false);
      expect(api.sessions.has(second)).toBe(true);
      await expect(client.getIdToken()).resolves.toBe(second);
    });

    it('ends the personal session of the browser that a guest sign-in replaces', async () => {
      const personal = api.issue('personal').sessionToken;
      await loadSessionClient().authenticate(personal);
      // another tab of the browser
      const client = loadSessionClient();
      const guest = api.issue('guest').sessionToken;

      await client.authenticate(guest, true);
      await settle();

      expect(signOutCalls().map(([, init]) => authorizationOf(init))).toEqual([`Bearer ${personal}`]);
      expect(holds(localStorage, personal)).toBe(false);
    });

    it('ends nothing on a first sign-in', async () => {
      const client = loadSessionClient();

      await client.authenticate(api.issue('personal').sessionToken);
      await settle();

      expect(signOutCalls()).toEqual([]);
    });

    it('ends a new session at the server when it cannot say who it is (5xx), and keeps the old one', async () => {
      const client = loadSessionClient();
      const kept = api.issue('personal').sessionToken;
      await client.authenticate(kept);
      const fresh = api.issue('personal').sessionToken;
      api.fetch.mockImplementationOnce(() => Promise.resolve(respond(503, {error: {code: 'internal'}})));

      await expect(client.authenticate(fresh)).rejects.toBeTruthy();
      await settle();

      expect(signOutCalls().map(([, init]) => authorizationOf(init))).toEqual([`Bearer ${fresh}`]);
      expect(api.sessions.has(fresh)).toBe(false);
      expect(holds(localStorage, fresh)).toBe(false);
      await expect(client.getIdToken()).resolves.toBe(kept);
    });

    it('rejects and keeps nothing when the server does not know the token', async () => {
      const client = loadSessionClient();
      const {callback, calls} = watcher();
      client.watchAuthState(callback);
      const forged = tokenOf('forged');

      await expect(client.authenticate(forged)).rejects.toBeTruthy();
      await settle();

      expect(holds(localStorage, forged)).toBe(false);
      expect(holds(sessionStorage, forged)).toBe(false);
      expect(calls.filter(user => user !== null)).toEqual([]);
      expect(client.isSignedIn()).toBe(false);
      await expect(client.getIdToken()).rejects.toBeTruthy();
    });
  });

  describe('watchAuthState', () => {
    it('tells null without a kept session, and asks no one', async () => {
      const client = loadSessionClient();
      const {callback} = watcher();

      client.watchAuthState(callback);
      await settle();

      expect(callback).toHaveBeenCalledTimes(1);
      expect(callback).toHaveBeenCalledWith(null);
      expect(api.fetch).not.toHaveBeenCalled();
    });

    it('restores a kept personal session with the server\'s identity', async () => {
      const {sessionToken} = api.issue('personal');
      await loadSessionClient().authenticate(sessionToken);
      api.fetch.mockClear();
      // A reload: a fresh module
      const client = loadSessionClient();
      const {callback, calls} = watcher();

      client.watchAuthState(callback);
      await settle();

      expect(calls).toEqual([expect.objectContaining({uid: PERSONAL_UID, email: PERSONAL_EMAIL, emailVerified: true})]);
      expect(api.callsTo('/users/me/session')).toHaveLength(1);
      expect(authorizationOf(api.callsTo('/users/me/session')[0][1])).toBe(`Bearer ${sessionToken}`);
      expect(client.isSignedIn()).toBe(true);
      expect(client.currentUid()).toBe(PERSONAL_UID);
      await expect(client.getIdToken()).resolves.toBe(sessionToken);
    });

    it.each(['guest', 'kiosk'])('restores a kept %s session by its uid, without an address', async (kind) => {
      const {sessionToken} = api.issue(kind);
      await loadSessionClient().authenticate(sessionToken, true);
      const client = loadSessionClient();
      const {callback, calls} = watcher();

      client.watchAuthState(callback);
      await settle();

      expect(calls).toEqual([expect.objectContaining({uid: kind, email: null, emailVerified: false})]);
    });

    it('forgets a session the server refuses (401) and tells null', async () => {
      const {sessionToken} = api.issue('personal');
      await loadSessionClient().authenticate(sessionToken);
      api.revoke(sessionToken);
      const client = loadSessionClient();
      const {callback, calls} = watcher();

      client.watchAuthState(callback);
      await settle();

      // the kept identity at once, then null once the server refused it
      expect(calls).toEqual([expect.objectContaining({uid: PERSONAL_UID}), null]);
      expect(holds(localStorage, sessionToken)).toBe(false);
      expect(signOutCalls()).toEqual([]);
      expect(holds(sessionStorage, sessionToken)).toBe(false);
      expect(client.isSignedIn()).toBe(false);
      expect(client.currentUid()).toBeNull();
      await expect(client.getIdToken()).rejects.toBeTruthy();
    });

    it.each(['status', 'network'])('keeps the session through an outage (%s) and tells no null', async (outage) => {
      const {sessionToken} = api.issue('personal');
      await loadSessionClient().authenticate(sessionToken);
      api.outage = outage;
      const client = loadSessionClient();
      const {callback, calls} = watcher();

      client.watchAuthState(callback);
      await settle();

      expect(calls).not.toContain(null);
      expect(holds(localStorage, sessionToken)).toBe(true);
      // The app's requests go on with it, and fail as the outage makes them
      await expect(client.getIdToken()).resolves.toBe(sessionToken);
    });

    it.each(['status', 'network'])('tells the kept identity at once, also during an outage (%s)', async (outage) => {
      const {sessionToken} = api.issue('personal');
      await loadSessionClient().authenticate(sessionToken);
      api.outage = outage;
      const client = loadSessionClient();
      const {callback, calls} = watcher();

      client.watchAuthState(callback);

      expect(calls).toEqual([expect.objectContaining({uid: PERSONAL_UID, email: PERSONAL_EMAIL, emailVerified: true})]);
      expect(client.isSignedIn()).toBe(true);
      expect(client.currentUid()).toBe(PERSONAL_UID);
      await settle();
      expect(calls).toHaveLength(1);
      expect(JSON.stringify(calls)).not.toContain(sessionToken);
    });

    it('keeps the session when the server answers without identity, as for an outage', async () => {
      const {sessionToken} = api.issue('personal');
      await loadSessionClient().authenticate(sessionToken);
      api.fetch.mockImplementationOnce(() => Promise.resolve(respond(200, {session: {}})));
      const client = loadSessionClient();
      const {callback, calls} = watcher();

      client.watchAuthState(callback);
      await settle();

      expect(calls).toEqual([expect.objectContaining({uid: PERSONAL_UID})]);
      await expect(client.getIdToken()).resolves.toBe(sessionToken);
    });

    it('follows the identity the server answers for the kept session', async () => {
      const {sessionToken} = api.issue('personal');
      await loadSessionClient().authenticate(sessionToken);
      api.sessions.get(sessionToken).emailVerified = false;
      const client = loadSessionClient();
      const {callback, calls} = watcher();

      client.watchAuthState(callback);
      await settle();

      expect(calls.map(user => user.emailVerified)).toEqual([true, false]);
      // and keeps it for the next start
      const {callback: later, calls: laterCalls} = watcher();
      loadSessionClient().watchAuthState(later);
      expect(laterCalls).toEqual([expect.objectContaining({emailVerified: false})]);
    });

    it('tells the identity once the server answers again, within a minute', async () => {
      const {sessionToken} = api.issue('personal');
      await loadSessionClient().authenticate(sessionToken);
      api.outage = 'status';
      jest.useFakeTimers();
      const client = loadSessionClient();
      const {callback, calls} = watcher();
      client.watchAuthState(callback);
      await jest.advanceTimersByTimeAsync(10);

      api.outage = null;
      await jest.advanceTimersByTimeAsync(60 * 1000);

      expect(calls).not.toContain(null);
      expect(calls).toContainEqual(expect.objectContaining({uid: PERSONAL_UID}));
    });

    it('follows a sign-in in another tab', async () => {
      const thisTab = loadSessionClient();
      const otherTab = loadSessionClient();
      const {callback, last} = watcher();
      thisTab.watchAuthState(callback);
      await settle();
      const {sessionToken} = api.issue('personal');
      const before = snapshot(localStorage);

      await otherTab.authenticate(sessionToken);
      const after = snapshot(localStorage);
      changedKeys(before, after).forEach(key => window.dispatchEvent(storageEventOf(key, before[key] ?? null, after[key] ?? null)));
      await settle();

      expect(last()).toEqual(expect.objectContaining({uid: PERSONAL_UID}));
      await expect(thisTab.getIdToken()).resolves.toBe(sessionToken);
    });

    it('follows a sign-out in another tab, without signing out itself', async () => {
      const {sessionToken} = api.issue('personal');
      const otherTab = loadSessionClient();
      await otherTab.authenticate(sessionToken);
      const thisTab = loadSessionClient();
      const {callback, last} = watcher();
      thisTab.watchAuthState(callback);
      await settle();
      expect(last()).toEqual(expect.objectContaining({uid: PERSONAL_UID}));
      const before = snapshot(localStorage);

      await otherTab.unauth();
      const after = snapshot(localStorage);
      changedKeys(before, after).forEach(key => window.dispatchEvent(storageEventOf(key, before[key] ?? null, after[key] ?? null)));
      await settle();

      expect(last()).toBeNull();
      expect(thisTab.isSignedIn()).toBe(false);
      expect(signOutCalls()).toHaveLength(1);
    });
  });

  describe('getIdToken', () => {
    it('gives the session token while signed in', async () => {
      const client = loadSessionClient();
      const {sessionToken} = api.issue('kiosk');

      await client.authenticate(sessionToken, true);

      await expect(client.getIdToken()).resolves.toBe(sessionToken);
    });

    it('rejects while signed out', async () => {
      const client = loadSessionClient();
      client.watchAuthState(jest.fn());
      await settle();

      await expect(client.getIdToken()).rejects.toBeTruthy();
    });
  });

  describe('unauth', () => {
    it('signs out at the server with the token, forgets it and tells null', async () => {
      const client = loadSessionClient();
      const {callback, last} = watcher();
      client.watchAuthState(callback);
      const {sessionToken} = api.issue('personal');
      await client.authenticate(sessionToken);
      await settle();

      await client.unauth();
      await settle();

      expect(signOutCalls()).toHaveLength(1);
      const [url, init] = signOutCalls()[0];
      expect(url).toMatch(new RegExp(`^${API.replace(/[.]/g, '\\.')}(/api)?/auth/session/sign-out$`));
      expect(init.method).toBe('POST');
      expect(authorizationOf(init)).toBe(`Bearer ${sessionToken}`);
      expect(api.sessions.has(sessionToken)).toBe(false);
      expect(holds(localStorage, sessionToken)).toBe(false);
      expect(last()).toBeNull();
      expect(client.isSignedIn()).toBe(false);
      expect(client.currentUid()).toBeNull();
      await expect(client.getIdToken()).rejects.toBeTruthy();
    });

    it('signs a shared session out too', async () => {
      const client = loadSessionClient();
      const {sessionToken} = api.issue('guest');
      await client.authenticate(sessionToken, true);

      await client.unauth();

      expect(signOutCalls().map(([, init]) => authorizationOf(init))).toEqual([`Bearer ${sessionToken}`]);
      expect(holds(sessionStorage, sessionToken)).toBe(false);
    });

    it.each(['status', 'network'])('forgets the session even when the sign-out fails (%s)', async (failure) => {
      const client = loadSessionClient();
      const {callback, last} = watcher();
      client.watchAuthState(callback);
      const {sessionToken} = api.issue('personal');
      await client.authenticate(sessionToken);
      api.signOutFailure = failure;

      await expect(client.unauth()).resolves.toBeUndefined();
      await settle();

      expect(signOutCalls()).toHaveLength(1);
      expect(holds(localStorage, sessionToken)).toBe(false);
      expect(last()).toBeNull();
      expect(client.isSignedIn()).toBe(false);
    });

    it('sends nothing when signed out', async () => {
      const client = loadSessionClient();

      await expect(client.unauth()).resolves.toBeUndefined();

      expect(signOutCalls()).toEqual([]);
    });
  });

  describe('the e-mail code', () => {
    it('is not available: requestSignInCode rejects without a request', async () => {
      const client = loadSessionClient();

      await expect(client.requestSignInCode('pilot@example.com', 'Langenthal', '#027ABB', 'de'))
        .rejects.toThrow(/not available/i);
      expect(api.fetch).not.toHaveBeenCalled();
    });

    it('is not available: verifyOtpCode rejects without a request', async () => {
      const client = loadSessionClient();

      await expect(client.verifyOtpCode('pilot@example.com', '123456')).rejects.toThrow(/not available/i);
      expect(api.fetch).not.toHaveBeenCalled();
    });
  });

  it('never writes a token to the console, also when things fail', async () => {
    const tokens: string[] = [];
    const client = loadSessionClient();
    client.watchAuthState(jest.fn());
    // sign-in, refused sign-in, sign-out that fails
    const personal = api.issue('personal').sessionToken;
    tokens.push(personal);
    await client.authenticate(personal);
    const forged = tokenOf('forged');
    tokens.push(forged);
    await client.authenticate(forged).catch(() => undefined);
    const guest = api.issue('guest').sessionToken;
    tokens.push(guest);
    await client.authenticate(guest, true);
    api.signOutFailure = 'network';
    await client.unauth();
    api.signOutFailure = null;
    // a restore through an outage, and one the server refuses
    const kept = api.issue('personal').sessionToken;
    tokens.push(kept);
    await client.authenticate(kept);
    api.outage = 'network';
    loadSessionClient().watchAuthState(jest.fn());
    await settle();
    api.outage = null;
    api.revoke(kept);
    loadSessionClient().watchAuthState(jest.fn());
    await settle();

    const texts = consoleTexts();
    tokens.forEach(token => {
      expect(texts.filter(text => text.includes(token))).toEqual([]);
    });
  });
});
