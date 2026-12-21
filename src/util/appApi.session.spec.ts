// FA5: a 401 of the app API in session mode means the session is over
// (expired, revoked, its access token rotated): the client forgets the
// token and tells its watchers null, once, so the app shows the login
// page; the request itself still rejects with its AppApiError. A 5xx or
// a network error is an outage, no sign-out: the token stays. A 401 for
// a token that is no longer the kept one (a request of an earlier
// session) leaves the current session alone. In Firebase mode a 401 signs
// no one out, as before (Firebase refreshes its own tokens).

jest.mock('firebase/auth', () => ({
  getAuth: jest.fn(() => ({currentUser: null})),
  onAuthStateChanged: jest.fn(),
  signInWithCustomToken: jest.fn(() => Promise.resolve({})),
  signOut: jest.fn(() => Promise.resolve()),
  setPersistence: jest.fn(() => Promise.resolve()),
  browserSessionPersistence: 'browserSessionPersistence',
}));
jest.mock('firebase/app', () => ({initializeApp: jest.fn(), getApps: jest.fn(() => [])}));

import {createHarness, settle, holds} from '../../test/sessionClientHarness';
import {respond} from '../../test/fakeSessionApi';

const harness = createHarness();
let api: any;

// The facade and the app API of one module registry (one tab)
const loadTab = (mode: 'session' | 'firebase'): any => harness.loadIn(mode, () => ({
  client: require('./firebase'),
  appApi: require('./appApi'),
  fbAuth: require('firebase/auth'),
}));

async function signedInTab() {
  const tab = loadTab('session');
  const calls: any[] = [];
  tab.client.watchAuthState((user: any) => {
    calls.push(user);
  });
  const {sessionToken} = api.issue('personal');
  await tab.client.authenticate(sessionToken);
  await settle();
  return {...tab, calls, sessionToken};
}

const nulls = (calls: any[]) => calls.filter(user => user === null).length;

describe('util/appApi in session mode', () => {
  beforeEach(() => {
    api = harness.setUp();
  });

  afterEach(() => {
    harness.tearDown();
  });

  it('signs out once on a 401 with the session token', async () => {
    const {client, appApi, calls, sessionToken} = await signedInTab();
    const before = nulls(calls);
    api.revoke(sessionToken);

    const error = await appApi.appApiRequest('GET', 'messages', sessionToken).catch((e: any) => e);
    await settle();

    expect(error).toBeInstanceOf(appApi.AppApiError);
    expect(error.status).toBe(401);
    expect(holds(localStorage, sessionToken)).toBe(false);
    expect(nulls(calls) - before).toBe(1);
    expect(client.isSignedIn()).toBe(false);
    await expect(client.getIdToken()).rejects.toBeTruthy();
  });

  it('tells null only once for several 401s, and sends no sign-out of its own', async () => {
    const {appApi, calls, sessionToken} = await signedInTab();
    const before = nulls(calls);
    api.revoke(sessionToken);

    await Promise.all([
      appApi.appApiRequest('GET', 'messages', sessionToken).catch(() => undefined),
      appApi.appApiRequest('GET', 'users/me/profile', sessionToken).catch(() => undefined),
      appApi.appApiText('GET', 'reports/landings', sessionToken).catch(() => undefined),
    ]);
    await appApi.appApiRequest('GET', 'messages', sessionToken).catch(() => undefined);
    await settle();

    expect(nulls(calls) - before).toBe(1);
    // The server knows the session is over; no loop of requests either
    expect(api.callsTo('/auth/session/sign-out')).toEqual([]);
    expect(api.callsTo('/users/me/session').length).toBeLessThanOrEqual(2);
  });

  it.each([
    ['a 503', () => {
      api.routes['GET /messages'] = () => respond(503, {error: {code: 'internal', message: 'Internal error'}});
    }],
    ['a 500', () => {
      api.routes['GET /messages'] = () => respond(500, {error: {code: 'internal', message: 'Internal error'}});
    }],
    ['a network error', () => {
      api.outage = 'network';
    }],
    ['a 403', () => {
      api.routes['GET /messages'] = () => respond(403, {error: {code: 'permission-denied', message: 'Admins only'}});
    }],
  ])('keeps the session on %s', async (_, fail) => {
    const {client, appApi, calls, sessionToken} = await signedInTab();
    const before = nulls(calls);
    fail();

    await expect(appApi.appApiRequest('GET', 'messages', sessionToken)).rejects.toBeTruthy();
    await settle();

    expect(holds(localStorage, sessionToken)).toBe(true);
    expect(nulls(calls) - before).toBe(0);
    expect(client.isSignedIn()).toBe(true);
    await expect(client.getIdToken()).resolves.toBe(sessionToken);
  });

  it('leaves the current session alone on a 401 for an earlier one', async () => {
    const {client, appApi, calls, sessionToken: earlier} = await signedInTab();
    const {sessionToken: current} = api.issue('personal');
    await client.authenticate(current);
    await settle();
    const before = nulls(calls);
    api.revoke(earlier);

    await appApi.appApiRequest('GET', 'messages', earlier).catch(() => undefined);
    await settle();

    expect(holds(localStorage, current)).toBe(true);
    expect(nulls(calls) - before).toBe(0);
    await expect(client.getIdToken()).resolves.toBe(current);
  });
});

describe('util/appApi in Firebase mode', () => {
  beforeEach(() => {
    api = harness.setUp();
  });

  afterEach(() => {
    harness.tearDown();
  });

  it('signs no one out on a 401, as before', async () => {
    const {appApi, fbAuth} = loadTab('firebase');
    localStorage.setItem('unrelated', 'kept');

    const error = await appApi.appApiRequest('GET', 'messages', 'firebase-id-token').catch((e: any) => e);
    await settle();

    expect(error.status).toBe(401);
    expect(fbAuth.signOut).not.toHaveBeenCalled();
    expect(localStorage.getItem('unrelated')).toBe('kept');
    expect(api.callsTo('/auth/session/sign-out')).toEqual([]);
  });
});
