// FA5: in session mode the session client asks GET /users/me/session who
// its token is, and the auth sagas load the session flags of the same
// route right after (loadSession). The flags come from the client's
// answer (util/sessionAnswer.ts): one request at a sign-in and at the
// start, not two. Once and only for the same token; a later load asks the
// server.

import {createHarness, settle} from '../../../test/sessionClientHarness';
import {DEFAULT_FLAGS} from '../../../test/fakeSessionApi';

const harness = createHarness();
let api: any;

const loadTab = (): any => harness.loadIn('session', () => ({
  client: require('../../util/firebase'),
  remote: require('./remote'),
}));

const sessionRequests = () => api.callsTo('/users/me/session').length;

describe('modules/auth/remote loadSession in session mode', () => {
  beforeEach(() => {
    api = harness.setUp();
  });

  afterEach(() => {
    harness.tearDown();
  });

  it('takes the flags of the sign-in\'s answer: one request', async () => {
    const {client, remote} = loadTab();
    const {sessionToken} = api.issue('kiosk');

    await client.authenticate(sessionToken, true);
    const flags = await remote.loadSession(sessionToken);

    expect(flags).toEqual({...DEFAULT_FLAGS, links: false, hintsDismissable: false});
    expect(sessionRequests()).toBe(1);
  });

  it('takes the flags of the start\'s answer: one request', async () => {
    const {sessionToken} = api.issue('personal');
    await loadTab().client.authenticate(sessionToken);
    api.fetch.mockClear();
    const {client, remote} = loadTab();
    client.watchAuthState(jest.fn());

    const flags = await remote.loadSession(sessionToken);
    await settle();

    expect(flags).toEqual(DEFAULT_FLAGS);
    expect(sessionRequests()).toBe(1);
  });

  it('asks the server for a later load, and for another token', async () => {
    const {client, remote} = loadTab();
    const {sessionToken} = api.issue('personal');
    await client.authenticate(sessionToken);
    await remote.loadSession(sessionToken);

    await remote.loadSession(sessionToken);
    expect(sessionRequests()).toBe(2);

    const other = api.issue('personal', 'other@example.com').sessionToken;
    await remote.loadSession(other);
    expect(sessionRequests()).toBe(3);
  });

  it('rejects with the refusal of the shared answer, as with its own request', async () => {
    const {sessionToken} = api.issue('personal');
    await loadTab().client.authenticate(sessionToken);
    api.revoke(sessionToken);
    api.fetch.mockClear();
    const {client, remote} = loadTab();
    client.watchAuthState(jest.fn());

    await expect(remote.loadSession(sessionToken)).rejects.toMatchObject({status: 401});
    expect(sessionRequests()).toBe(1);
  });
});
