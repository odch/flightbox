// FA5: in session mode every request of the app with the session token
// reports a 401 (util/appApi.ts noteRefusal), not only those of
// appApiRequest and appApiText: the modules that send the token with a
// fetch of their own sign the app out too when the server ended the
// session (expired, revoked, its guest or kiosk access token rotated).
// Once, and a 5xx keeps the session (an outage is no sign-out).

import {runSaga} from 'redux-saga';
import {createHarness, settle, holds} from '../../test/sessionClientHarness';
import {respond} from '../../test/fakeSessionApi';

jest.mock('./log');

const harness = createHarness();
let api: any;

const loadTab = (): any => harness.loadIn('session', () => ({
  client: require('./firebase'),
  remoteApi: require('../modules/movements/remoteApi'),
  settingsApi: require('../modules/settings/settingsApi'),
  ppr: require('../modules/ppr/remote'),
  helpText: require('../modules/settings/helpText/remote'),
  readAccess: require('../modules/settings/readAccess/remote'),
  referenceData: require('./referenceDataApi'),
  centralSignIn: require('./centralSignIn'),
  customs: require('../modules/customs/sagas'),
  apiKeys: require('../modules/apiKeys/sagas'),
  apiKeysActions: require('../modules/apiKeys/actions'),
  movementDetections: require('../modules/movementDetections/sagas'),
}));

const runToEnd = (saga: any, ...args: any[]) => runSaga({dispatch: () => undefined, getState: () => ({})}, saga, ...args)
  .toPromise();

// Each request as the app sends it, with the kept token where it takes one
const REQUESTS: Array<[string, (tab: any, token: string) => Promise<unknown>]> = [
  ['saving a movement', tab => tab.remoteApi.saveMovementViaApi('/departures', null, {immatriculation: 'HBKOF'})],
  ['a setting', (tab, token) => tab.settingsApi.loadSettingValue('lock-date', token)],
  ['the PPR requests', (tab, token) => tab.ppr.loadRequests(token)],
  ['a PPR request of a guest', (tab, token) => tab.ppr.submitGuestRequest({}, token)],
  ['the help text', (tab, token) => tab.helpText.loadHelpText(token)],
  ['the read access', (tab, token) => tab.readAccess.loadReadAccess(token)],
  ['the aircraft register', (tab, token) => tab.referenceData.loadAircraftRegister(token)],
  ['the take-over of the pilot app\'s profile', (tab, token) => tab.centralSignIn.takeOverCentralProfile(token, 'link')],
  ['a customs form', tab => tab.customs.postPrepopulatedFormToCustoms({movement: 'k1'})],
  ['the API keys', tab => runToEnd(tab.apiKeys.loadApiKeys)],
  ['the customs availability', tab => runToEnd(tab.customs.checkAvailability)],
  ['an action on a movement detection', tab => runToEnd(tab.movementDetections.postAction, '2027-01-10', {
    action: 'contact',
    detectionIds: ['adsb_icao_4b1a2c_T_29712345'],
  })],
];

async function signedInTab() {
  const tab = loadTab();
  const calls: any[] = [];
  tab.client.watchAuthState((user: any) => {
    calls.push(user);
  });
  const {sessionToken} = api.issue('personal');
  await tab.client.authenticate(sessionToken);
  await settle();
  return {tab, calls, sessionToken};
}

const nulls = (calls: any[]) => calls.filter(user => user === null).length;

describe('requests with fetch of their own in session mode', () => {
  beforeEach(() => {
    api = harness.setUp();
  });

  afterEach(() => {
    harness.tearDown();
  });

  it.each(REQUESTS)('%s answered 401 signs the app out, once', async (_name, request) => {
    const {tab, calls, sessionToken} = await signedInTab();
    const before = nulls(calls);
    api.revoke(sessionToken);

    await request(tab, sessionToken).catch(() => undefined);
    await request(tab, sessionToken).catch(() => undefined);
    await settle();

    expect(nulls(calls) - before).toBe(1);
    expect(holds(localStorage, sessionToken)).toBe(false);
    expect(tab.client.isSignedIn()).toBe(false);
    await expect(tab.client.getIdToken()).rejects.toBeTruthy();
  });

  it.each(REQUESTS)('%s answered 503 keeps the session', async (_name, request) => {
    const {tab, calls, sessionToken} = await signedInTab();
    const before = nulls(calls);
    api.fetch.mockImplementationOnce(() => Promise.resolve(respond(503, {error: {code: 'internal'}})));

    await request(tab, sessionToken).catch(() => undefined);
    await settle();

    expect(nulls(calls) - before).toBe(0);
    expect(holds(localStorage, sessionToken)).toBe(true);
    await expect(tab.client.getIdToken()).resolves.toBe(sessionToken);
  });
});
