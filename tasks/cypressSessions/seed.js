'use strict';

// The database of the session run of Cypress (projects/cypress-sessions.json
// on the database emulator) starts from this fixed tree, written by
// seedEmulator.js before the specs run. What the specs need of it is in
// cypress/CYPRESS_TESTING_SETUP.md («The session run»):
//
// - the admin test address is admin: /admins/<emailKey> (the rights of the
//   API and the rules) and /logins/<emailKey>/admin (the flag of the user
//   interface, GET /users/me/session). In session mode the uid of a
//   personal session is the emailKey of its address
//   (functions/api/sessionIdentity.js). The test pilot is no admin;
// - the guest and kiosk access tokens, so the guest specs run;
// - the club aircraft HBKOF and the aerodrome LSZB of the enrich triggers;
// - no movements, and nothing that makes a function call a service off
//   this machine: no customs app, no webhook, no scheduled syncs.
//
// The access tokens are fixed test values of a database that exists only
// on the emulator of one run; they open nothing anywhere else.
const { emailKey } = require('../../functions/settings/domain/emailKey');

// The addresses createTestEmailToken signs in ({user: 'pilot'|'admin'})
const TEST_USERS = Object.freeze({
  pilot: 'cypress-pilot@example.com',
  admin: 'cypress-admin@example.com',
});

const GUEST_ACCESS_TOKEN = 'cypress-sessions-guest-access-token';
const KIOSK_ACCESS_TOKEN = 'cypress-sessions-kiosk-access-token';

function seedData() {
  const adminUid = emailKey(TEST_USERS.admin);
  return {
    admins: { [adminUid]: true },
    logins: { [adminUid]: { admin: true } },
    settings: {
      guestAccessToken: GUEST_ACCESS_TOKEN,
      kioskAccessToken: KIOSK_ACCESS_TOKEN,
      aircrafts: { club: { HBKOF: true } },
    },
    aerodromes: {
      LSZB: { name: 'BERN-BELP', country: 'CH', timezone: 'Europe/Zurich' },
    },
  };
}

module.exports = { seedData, TEST_USERS };
