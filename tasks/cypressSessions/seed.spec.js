/** @jest-environment node */
// FA6: the database of the session run of Cypress (the database emulator
// of projects/cypress-sessions.json) starts from a fixed seed
// (tasks/cypressSessions/seed.js, written by a small script against the
// emulator before the specs run). seedData() is the whole tree, the same
// at every call; what the specs need of it is documented in
// cypress/CYPRESS_TESTING_SETUP.md, as for cypress-testing:
//
// - the admin test address (cypress-admin@example.com, signed in through
//   createTestEmailToken) is admin: /admins/<emailKey> for the rights of
//   the API and the rules, /logins/<emailKey>/admin for the flag of the
//   user interface (GET /users/me/session). In session mode the uid of a
//   personal session is the emailKey of its address
//   (functions/api/sessionIdentity.js). The test pilot is no admin;
// - the guest and kiosk access tokens (/settings/guestAccessToken,
//   /settings/kioskAccessToken), so the guest specs run instead of being
//   skipped;
// - the club aircraft HBKOF, the aerodrome LSZB of the enrich triggers
//   and nothing else under /aerodromes (LSZR and LSXX stay unknown);
// - no movements, and nothing that makes a function call a service off
//   this machine: no customs app (/settings/customsDeclarationApp), no
//   webhook (/settings/webhookUrl), no scheduled syncs;
// - no real data: test addresses of example.com only, no credential of a
//   real project.
const { seedData, TEST_USERS } = require('./seed');
const { emailKey } = require('../../functions/settings/domain/emailKey');

const ADMIN_EMAIL = 'cypress-admin@example.com';
const PILOT_EMAIL = 'cypress-pilot@example.com';

const at = (tree, path) => path.split('/').filter(Boolean)
  .reduce((node, key) => (node === undefined || node === null ? undefined : node[key]), tree);

// Every key of the tree, as paths
const pathsOf = (node, prefix = '') => {
  if (node === null || typeof node !== 'object') {
    return [];
  }
  return Object.keys(node).flatMap(key => [`${prefix}/${key}`, ...pathsOf(node[key], `${prefix}/${key}`)]);
};

// Every string of the tree
const stringsOf = node => {
  if (typeof node === 'string') {
    return [node];
  }
  if (node === null || typeof node !== 'object') {
    return [];
  }
  return Object.values(node).flatMap(stringsOf);
};

describe('tasks/cypressSessions/seed (FA6)', () => {
  const seed = seedData();

  it('names the test addresses the specs sign in with', () => {
    expect(TEST_USERS).toEqual({ pilot: PILOT_EMAIL, admin: ADMIN_EMAIL });
  });

  it('is the same tree at every call', () => {
    expect(seedData()).toEqual(seed);
    expect(JSON.stringify(seedData())).toBe(JSON.stringify(seed));
  });

  it('makes the admin test address admin, keyed by its emailKey', () => {
    const uid = emailKey(ADMIN_EMAIL);

    expect(uid).toBe('cypress-admin@example%2Ecom');
    expect(at(seed, `admins/${uid}`)).toBe(true);
    expect(at(seed, `logins/${uid}/admin`)).toBe(true);
  });

  it('makes nobody else admin', () => {
    expect(Object.keys(at(seed, 'admins'))).toEqual([emailKey(ADMIN_EMAIL)]);
    expect(at(seed, `admins/${emailKey(PILOT_EMAIL)}`)).toBeUndefined();
    Object.entries(at(seed, 'logins') || {}).forEach(([uid, login]) => {
      expect([uid, login.admin === true]).toEqual([uid, uid === emailKey(ADMIN_EMAIL)]);
    });
  });

  it('sets the guest and kiosk access tokens, different ones', () => {
    const guest = at(seed, 'settings/guestAccessToken');
    const kiosk = at(seed, 'settings/kioskAccessToken');

    expect(typeof guest).toBe('string');
    expect(typeof kiosk).toBe('string');
    expect(guest.length).toBeGreaterThanOrEqual(20);
    expect(kiosk.length).toBeGreaterThanOrEqual(20);
    expect(guest).not.toBe(kiosk);
  });

  it('has the club aircraft HBKOF, and DEXYZ nowhere', () => {
    expect(at(seed, 'settings/aircrafts/club/HBKOF')).toBe(true);
    expect(JSON.stringify(seed)).not.toContain('DEXYZ');
    expect(JSON.stringify(seed)).not.toContain('HBENR');
  });

  it('has the aerodrome LSZB of the enrich triggers and no other', () => {
    expect(at(seed, 'aerodromes')).toEqual({
      LSZB: { name: 'BERN-BELP', country: 'CH', timezone: 'Europe/Zurich' },
    });
  });

  it('holds no movements and nothing derived from them', () => {
    ['departures', 'arrivals', 'movementAssociations', 'movementChanges', 'card-payments', 'sessions']
      .forEach(node => expect([node, at(seed, node)]).toEqual([node, undefined]));
    expect(at(seed, 'settings/lockDate')).toBeUndefined();
  });

  it('makes no function call a service off this machine', () => {
    [
      'settings/customsDeclarationApp',
      'settings/webhookUrl',
      'settings/updateAerodromesCronJobEnabled',
      'settings/updateAircraftListCronJobEnabled',
    ].forEach(node => expect([node, at(seed, node)]).toEqual([node, undefined]));
  });

  it('holds only test addresses and no credential of a real project', () => {
    const text = JSON.stringify(seed);
    const addresses = stringsOf(seed).concat(pathsOf(seed))
      .flatMap(text => text.replace(/%2E/g, '.').match(/[^\s/"@]+@[^\s/"]+/g) || []);

    addresses.forEach(address => expect(address).toMatch(/@example\.com$/));
    expect(text).not.toMatch(/AIza[0-9A-Za-z_-]{20,}/);
    expect(text).not.toMatch(/cloudfunctions\.net|firebasedatabase\.app|firebaseio\.com|flightbox\.aero/);
  });

  it('has only keys the database accepts', () => {
    pathsOf(seed).forEach(path => {
      const key = path.split('/').pop();
      expect([path, /[.#$[\]]/.test(key) || key === '']).toEqual([path, false]);
    });
  });
});
