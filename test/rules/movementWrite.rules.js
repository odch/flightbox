/**
 * Emulator-based security-rules test for movement read/write scoping.
 *
 * Run via: npm run test:rules  (starts the RTDB emulator, then runs this).
 *
 * Verifies, against the *built* rules:
 *  - personal-access projects (loginForm === 'email'): pilots read/write only
 *    their own movements (reads via email-bounded queries or owner key reads),
 *    guest/kiosk create/edit ownerless ones and read none — including the one
 *    they just created themselves — admins read/write all;
 *  - shared-access projects (e.g. lspv): any authenticated user reads/writes all.
 *
 * Also covers the settings the app reads and changes through the API
 * (functions/settings): their nodes are locked for every client, admins
 * included.
 */
'use strict';

const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} = require('@firebase/rules-unit-testing');
const {
  ref, set, update, remove, push,
  query, orderByChild, startAt, endAt, limitToFirst, get,
} = require('firebase/database');

const SENTINEL = '\uf8ff'; // Firebase high-codepoint upper bound

// A pilot's own movements: createdBy_orderKey values all start with `${email}_`.
function ownQuery(db, path, email) {
  return query(ref(db, path), orderByChild('createdBy_orderKey'), startAt(email + '_'), endAt(email + '_' + SENTINEL), limitToFirst(20));
}
function unboundedQuery(db, path) {
  return query(ref(db, path), orderByChild('negativeTimestamp'), startAt(-9999999999999), limitToFirst(20));
}

const projects = require('../../projects');
const aircraftCategories = require('../../src/util/aircraftCategoriesData');
const { emulatorRulesFor } = require('./emulatorRules');

function rulesFor(projectName) {
  return emulatorRulesFor(projects.load(projectName));
}

function validDeparture(config, createdBy) {
  const d = {
    aircraftType: 'C172',
    dateTime: '2026-06-16T10:00:00.000Z',
    departureRoute: config.aerodrome.departureRoutes[0].name,
    duration: '01:30',
    email: 'pilot@example.com',
    firstname: 'Test',
    flightType: config.enabledFlightTypes[0],
    immatriculation: 'HBABC',
    lastname: 'Pilot',
    location: config.aerodrome.ICAO,
    mtow: 1000,
    aircraftCategory: aircraftCategories[0].name,
    negativeTimestamp: -1700000000000,
  };
  if (createdBy) d.createdBy = createdBy;
  return d;
}

function validArrival(config, createdBy) {
  const a = {
    aircraftType: 'C172',
    arrivalRoute: config.aerodrome.arrivalRoutes[0].name,
    dateTime: '2026-06-16T12:00:00.000Z',
    email: 'pilot@example.com',
    firstname: 'Test',
    flightType: config.enabledFlightTypes[0],
    immatriculation: 'HBABC',
    landingCount: 1,
    lastname: 'Pilot',
    // The home ICAO keeps the route rule satisfied even when the first
    // configured arrival route is a circuits-style one.
    location: config.aerodrome.ICAO,
    mtow: 1000,
    aircraftCategory: aircraftCategories[0].name,
    negativeTimestamp: -1700000000000,
  };
  if (createdBy) a.createdBy = createdBy;
  return a;
}

let failures = 0;
async function expect(label, shouldPass, promise) {
  try {
    await (shouldPass ? assertSucceeds(promise) : assertFails(promise));
    console.log(`  ✓ ${label}`);
  } catch (e) {
    failures++;
    console.error(`  ✗ ${label} — ${e.message}`);
  }
}

async function testPersonalAccess() {
  console.log('personal-access (lszm, loginForm=email)');
  const config = projects.load('lszm');
  const env = await initializeTestEnvironment({
    projectId: 'demo-personal',
    database: { rules: rulesFor('lszm') },
  });

  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.database();
    await set(ref(db, 'admins/admin-uid'), true);
    // The logins with read access, keyed as functions/settings/domain/emailKey.js
    // does (written by the functions only).
    await set(ref(db, 'settings/readAccess/operator@example%2Ecom'), true);
    await set(ref(db, 'settings/readAccess/flug%2Eleiter@example%2Ecom'), true);
    await set(ref(db, 'settings/readAccess/unverified@example%2Ecom'), true);
    await set(ref(db, 'settings/readAccess/shared@example%2Ecom'), true);
    // The operator flag of before grants nothing any more.
    await set(ref(db, 'logins/flagged-uid/allMovements'), true);
    await set(ref(db, 'departures/alice_edit'), validDeparture(config, 'alice@example.com'));
    await set(ref(db, 'departures/alice_delete'), validDeparture(config, 'alice@example.com'));
    await set(ref(db, 'departures/alice_kept'), validDeparture(config, 'alice@example.com'));
    await set(ref(db, 'departures/ownerless_edit'), validDeparture(config));
    await set(ref(db, 'departures/owned_for_guest'), validDeparture(config, 'alice@example.com'));
    await set(ref(db, 'departures/alice_read'), validDeparture(config, 'alice@example.com'));
    await set(ref(db, 'departures/bob_read'), validDeparture(config, 'bob@example.com'));
    // A disabled admin recorded as `false` (rather than deleted) must not be
    // treated as an admin: the admin predicate requires the value === true.
    await set(ref(db, 'admins/stale-admin-uid'), false);
    await set(ref(db, 'settings/invoiceRecipients/r1'), { name: 'Acme' });
  });

  // Pilots signed in with an e-mail code: their address is verified.
  const alice = env.authenticatedContext('alice-uid', { email: 'alice@example.com', email_verified: true }).database();
  const bob = env.authenticatedContext('bob-uid', { email: 'bob@example.com', email_verified: true }).database();
  // Another account carrying alice's address unverified (e.g. registered
  // with a password through the public API key).
  const aliceUnverified = env.authenticatedContext('alice-copy-uid', {
    email: 'alice@example.com', email_verified: false,
  }).database();
  const guest = env.authenticatedContext('guest').database();
  const kiosk = env.authenticatedContext('kiosk').database();
  const admin = env.authenticatedContext('admin-uid').database();
  const operator = env.authenticatedContext('operator-uid', { email: 'operator@example.com', email_verified: true }).database();
  // As the token may carry it; the key is built lower-cased
  const flugleiter = env.authenticatedContext('flugleiter-uid', { email: 'Flug.Leiter@Example.com', email_verified: true }).database();
  const unverified = env.authenticatedContext('unverified-uid', { email: 'unverified@example.com', email_verified: false }).database();
  const flagged = env.authenticatedContext('flagged-uid', { email: 'flagged@example.com', email_verified: true }).database();
  const carol = env.authenticatedContext('carol-uid', { email: 'carol@example.com', email_verified: true }).database();
  // The shared sessions never count, whatever address their account has
  const listedGuest = env.authenticatedContext('guest', { email: 'shared@example.com', email_verified: true }).database();
  const listedKiosk = env.authenticatedContext('kiosk', { email: 'shared@example.com', email_verified: true }).database();
  const staleAdmin = env.authenticatedContext('stale-admin-uid').database();
  const anon = env.unauthenticatedContext().database();

  // pilot
  await expect('pilot creates own', true, set(ref(alice, 'departures/new_alice'), validDeparture(config, 'alice@example.com')));
  await expect('pilot cannot create as someone else', false, set(ref(bob, 'departures/new_spoof'), validDeparture(config, 'alice@example.com')));
  await expect('pilot edits own', true, update(ref(alice, 'departures/alice_edit'), { remarks: 'mine' }));
  await expect('pilot cannot edit another pilot movement', false, update(ref(bob, 'departures/alice_edit'), { remarks: 'hacked' }));
  await expect('pilot cannot delete another pilot movement', false, remove(ref(bob, 'departures/alice_delete')));
  await expect('pilot deletes own', true, remove(ref(alice, 'departures/alice_delete')));

  // The order key of the owner-scoped list belongs to the creator: a key
  // under another pilot's prefix would count in that pilot's list pages
  // (and could crowd out their own rows) although it is never shown there.
  const keyOf = (email) => `${email}_${9999999999999 - 1700000000000}`;
  const withOrderKey = (movement, orderKey) => ({ ...movement, createdBy_orderKey: orderKey });
  await expect('pilot creates own departure with own order key', true,
    set(ref(alice, 'departures/new_alice_keyed'), withOrderKey(validDeparture(config, 'alice@example.com'), keyOf('alice@example.com'))));
  await expect('pilot creates own arrival with own order key', true,
    set(ref(alice, 'arrivals/new_alice_keyed'), withOrderKey(validArrival(config, 'alice@example.com'), keyOf('alice@example.com'))));
  await expect('pilot cannot create a departure under another pilot order key', false,
    set(ref(alice, 'departures/new_alice_forged'), withOrderKey(validDeparture(config, 'alice@example.com'), keyOf('bob@example.com'))));
  await expect('pilot cannot create an arrival under another pilot order key', false,
    set(ref(alice, 'arrivals/new_alice_forged'), withOrderKey(validArrival(config, 'alice@example.com'), keyOf('bob@example.com'))));
  await expect('pilot cannot create an order key that only starts with the own address', false,
    set(ref(alice, 'departures/new_alice_unprefixed'), withOrderKey(validDeparture(config, 'alice@example.com'), 'alice@example.com')));
  await expect('pilot cannot move the order key of an own movement to another prefix', false,
    update(ref(alice, 'departures/alice_edit'), { createdBy_orderKey: keyOf('bob@example.com') }));
  await expect('pilot sets the order key of an own movement to its own prefix', true,
    update(ref(alice, 'departures/alice_edit'), { createdBy_orderKey: keyOf('alice@example.com') }));
  await expect('guest cannot create an ownerless movement with an order key', false,
    set(ref(guest, 'departures/new_guest_keyed'), withOrderKey(validDeparture(config), keyOf('alice@example.com'))));
  await expect('admin creates for someone with that someone order key', true,
    set(ref(admin, 'departures/new_admin_keyed'), withOrderKey(validDeparture(config, 'someone@example.com'), keyOf('someone@example.com'))));
  await expect('admin cannot create an order key that does not match the creator', false,
    set(ref(admin, 'departures/new_admin_forged'), withOrderKey(validDeparture(config, 'someone@example.com'), keyOf('bob@example.com'))));

  // An address that is not proven owns nothing: neither another account
  // with alice's address unverified nor the shared guest session after its
  // account was given her address may write in her name.
  const guestWithEmail = env.authenticatedContext('guest', { email: 'alice@example.com', email_verified: false }).database();
  const kioskWithEmail = env.authenticatedContext('kiosk', { email: 'alice@example.com', email_verified: false }).database();
  const aliceUnflagged = env.authenticatedContext('alice-copy2-uid', { email: 'alice@example.com' }).database();
  for (const [label, db] of [['an unverified token with the pilot address', aliceUnverified],
    ['a token with the pilot address and no verified flag', aliceUnflagged],
    ['guest with the pilot address', guestWithEmail], ['kiosk with the pilot address', kioskWithEmail]]) {
    await expect(`${label} cannot create in the pilot name`, false,
      set(ref(db, 'departures/new_impostor'), validDeparture(config, 'alice@example.com')));
    await expect(`${label} cannot edit the pilot movement`, false,
      update(ref(db, 'departures/alice_kept'), { remarks: 'hacked' }));
    await expect(`${label} cannot delete the pilot movement`, false, remove(ref(db, 'departures/alice_kept')));
  }
  await expect('guest with an address still creates ownerless', true,
    set(ref(guestWithEmail, 'departures/new_guest_with_email'), validDeparture(config)));

  // guest / kiosk
  await expect('guest creates ownerless', true, set(ref(guest, 'departures/new_guest'), validDeparture(config)));
  await expect('guest cannot create with a createdBy', false, set(ref(guest, 'departures/new_guest_spoof'), validDeparture(config, 'alice@example.com')));
  await expect('guest edits ownerless (e.g. payment)', true, update(ref(guest, 'departures/ownerless_edit'), { remarks: 'paid' }));
  await expect('guest cannot edit an owned movement', false, update(ref(guest, 'departures/owned_for_guest'), { remarks: 'nope' }));
  await expect('kiosk creates an ownerless arrival', true, set(ref(kiosk, 'arrivals/kiosk_arrival'), validArrival(config)));

  // admin / anon
  await expect('admin creates as anyone', true, set(ref(admin, 'departures/new_admin'), validDeparture(config, 'someone@example.com')));
  await expect('admin deletes any movement', true, remove(ref(admin, 'departures/owned_for_guest')));
  await expect('unauthenticated cannot write', false, set(ref(anon, 'departures/new_anon'), validDeparture(config, 'x@example.com')));

  // reads
  await expect('pilot reads own movements (bounded query)', true, get(ownQuery(alice, 'departures', 'alice@example.com')));
  await expect('pilot cannot read all movements (unbounded query)', false, get(unboundedQuery(alice, 'departures')));
  await expect('pilot cannot query another pilot prefix', false, get(ownQuery(alice, 'departures', 'bob@example.com')));
  await expect('pilot reads own movement by key', true, get(ref(alice, 'departures/alice_read')));
  await expect('pilot cannot read another movement by key', false, get(ref(alice, 'departures/bob_read')));
  await expect('an unverified token with the pilot address cannot query the pilot prefix', false,
    get(ownQuery(aliceUnverified, 'departures', 'alice@example.com')));
  await expect('an unverified token with the pilot address cannot read the pilot movement by key', false,
    get(ref(aliceUnverified, 'departures/alice_read')));
  await expect('guest cannot read movements', false, get(ownQuery(guest, 'departures', 'alice@example.com')));
  await expect('guest cannot read an ownerless movement by key', false, get(ref(guest, 'departures/ownerless_edit')));
  await expect('guest cannot read an owned movement by key', false, get(ref(guest, 'departures/alice_read')));
  // Pins the assumption behind the client's in-memory prefill: a kiosk cannot
  // read back the arrival it just recorded, so "record departure" has to prefill
  // from the last-saved movement held in memory and fall back to plain defaults.
  // If this ever starts succeeding, that cache is no longer load-bearing.
  await expect('kiosk cannot read back the ownerless arrival it just created', false, get(ref(kiosk, 'arrivals/kiosk_arrival')));
  await expect('admin reads all movements (unbounded query)', true, get(unboundedQuery(admin, 'departures')));
  await expect('admin reads any movement by key', true, get(ref(admin, 'departures/bob_read')));
  // Admin predicate must require value === true, matching the API layer. A
  // `false` record (e.g. an admin disabled by setting the value instead of
  // deleting the key) must grant nothing via the generated see-all rule. The
  // nodes only admins read (messages, status, settings) are locked and go
  // through the API, which checks the same (functions/api/http/appAuth.js).
  await expect('disabled (false) admin cannot read all movements', false, get(unboundedQuery(staleAdmin, 'departures')));
  await expect('disabled (false) admin cannot read a movement by key', false, get(ref(staleAdmin, 'departures/bob_read')));
  await expect('login with read access reads all (unbounded query)', true, get(unboundedQuery(operator, 'departures')));
  await expect('login with read access reads any movement by key', true, get(ref(operator, 'departures/bob_read')));
  await expect('login with read access, address written otherwise, reads all', true, get(unboundedQuery(flugleiter, 'departures')));
  await expect('login with read access still reads its own movements (bounded query)', true, get(ownQuery(operator, 'departures', 'operator@example.com')));
  await expect('listed address that is not verified cannot read all', false, get(unboundedQuery(unverified, 'departures')));
  await expect('listed address that is not verified cannot read another movement by key', false, get(ref(unverified, 'departures/bob_read')));
  await expect('the former allMovements flag grants nothing', false, get(unboundedQuery(flagged, 'departures')));
  await expect('verified login that is not listed cannot read all', false, get(unboundedQuery(carol, 'departures')));
  await expect('guest session with a listed address cannot read all', false, get(unboundedQuery(listedGuest, 'departures')));
  await expect('kiosk session with a listed address cannot read a movement by key', false, get(ref(listedKiosk, 'departures/bob_read')));
  // Read access is read access only
  await expect('login with read access cannot edit another pilot movement', false, update(ref(operator, 'departures/alice_edit'), { remarks: 'nope' }));
  await expect('login with read access cannot delete another pilot movement', false, remove(ref(operator, 'departures/alice_edit')));
  await expect('login with read access cannot create as someone else', false, set(ref(operator, 'departures/new_operator'), validDeparture(config, 'alice@example.com')));

  // the list of the logins with read access
  // The node is locked; the app learns read access from
  // GET /users/me/session (functions/account)
  await expect('login cannot read the entry of its verified address (API only)', false, get(ref(operator, 'settings/readAccess/operator@example%2Ecom')));
  await expect('login cannot read the entry of its address written otherwise (API only)', false, get(ref(flugleiter, 'settings/readAccess/flug%2Eleiter@example%2Ecom')));
  await expect('login cannot read the missing entry of its address (API only)', false, get(ref(carol, 'settings/readAccess/carol@example%2Ecom')));
  await expect('login cannot read the entry of another address', false, get(ref(carol, 'settings/readAccess/operator@example%2Ecom')));
  await expect('login cannot read the list', false, get(ref(operator, 'settings/readAccess')));
  await expect('admin cannot read the list (only through the functions)', false, get(ref(admin, 'settings/readAccess')));
  await expect('unverified login cannot read the entry of its address', false, get(ref(unverified, 'settings/readAccess/unverified@example%2Ecom')));
  await expect('guest session cannot read the entry of its address', false, get(ref(listedGuest, 'settings/readAccess/shared@example%2Ecom')));
  await expect('login cannot put itself on the list', false, set(ref(carol, 'settings/readAccess/carol@example%2Ecom'), true));
  await expect('admin cannot write the list (only through the functions)', false, set(ref(admin, 'settings/readAccess/carol@example%2Ecom'), true));
  await expect('unauthenticated cannot read movements', false, get(ownQuery(anon, 'departures', 'alice@example.com')));

  await env.cleanup();
}

async function testSharedAccess() {
  console.log('shared-access (lspv, permissive)');
  const config = projects.load('lspv');
  const env = await initializeTestEnvironment({
    projectId: 'demo-shared',
    database: { rules: rulesFor('lspv') },
  });

  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.database();
    await set(ref(db, 'departures/someone'), validDeparture(config, 'alice@example.com'));
    await set(ref(db, 'departures/shared_read'), validDeparture(config, 'alice@example.com'));
  });

  const bob = env.authenticatedContext('bob-uid', { email: 'bob@example.com' }).database();
  const anon = env.unauthenticatedContext().database();

  await expect('any authed user creates with any createdBy', true, set(ref(bob, 'departures/new_shared'), validDeparture(config, 'alice@example.com')));
  await expect('any authed user edits another movement', true, update(ref(bob, 'departures/someone'), { remarks: 'shared' }));
  await expect('any authed user deletes another movement', true, remove(ref(bob, 'departures/someone')));
  await expect('unauthenticated cannot write', false, set(ref(anon, 'departures/new_anon'), validDeparture(config, 'x@example.com')));
  const unverifiedBob = env.authenticatedContext('bob2-uid', { email: 'bob@example.com', email_verified: false }).database();
  await expect('an unverified address writes as anyone where access is shared', true,
    set(ref(unverifiedBob, 'departures/new_unverified'), validDeparture(config, 'alice@example.com')));
  await expect('an order key that does not match the creator is refused where access is shared too', false,
    set(ref(bob, 'departures/new_shared_forged'), { ...validDeparture(config, 'bob@example.com'), createdBy_orderKey: 'alice@example.com_8299999999999' }));
  await expect('a matching order key is accepted where access is shared', true,
    set(ref(bob, 'departures/new_shared_keyed'), { ...validDeparture(config, 'bob@example.com'), createdBy_orderKey: 'bob@example.com_8299999999999' }));
  await expect('any authed user reads all movements (unbounded query)', true, get(unboundedQuery(bob, 'departures')));
  await expect('any authed user reads any movement by key', true, get(ref(bob, 'departures/shared_read')));
  await expect('unauthenticated cannot read movements', false, get(unboundedQuery(anon, 'departures')));
  const verifiedBob = env.authenticatedContext('bob-uid', { email: 'bob@example.com', email_verified: true }).database();
  await expect('no read access entry to read where everyone sees all', false, get(ref(verifiedBob, 'settings/readAccess/bob@example%2Ecom')));

  await env.cleanup();
}

// A card payment as the server writes it
const CARD_PAYMENT = {
  amount: 3000, currency: 'CHF', method: 'card', arrivalReference: '-A1', refNr: '0001',
  status: 'pending', timestamp: 1765000000000, owner: 'alice-uid',
};

// The settings of functions/settings, the registers of
// functions/referenceData, the messages of functions/messages and the
// aerodrome status of functions/aerodromeStatus, and the card payments of
// functions/movements (arrivalPaymentRoutes): the app reads and changes
// them through the API, never in the database.
const LOCKED_NODES = [
  ['settings/lockDate', 1767225600000],
  ['settings/guestAccessToken', 'guest-secret'],
  ['settings/kioskAccessToken', 'kiosk-secret'],
  ['settings/invoiceRecipients', [{ name: 'Acme', emails: ['pilot@example.com'] }]],
  ['settings/customsSelfDeclarationEmails', ['pilot@example.com']],
  ['settings/customsSyncStatus', { selfDeclarationEmails: { status: 'ok', timestamp: '2026-10-05T12:00:00.000Z' } }],
  ['settings/privacyPolicyUrl', 'https://example.ch/datenschutz'],
  ['settings/movementRetentionDays', 365],
  ['settings/messageRetentionDays', 30],
  ['settings/aerodromeStatusBannerEnabled', true],
  ['settings/helpText', 'Hilfe'],
  ['settings/aircrafts/club', { HBKOF: true }],
  ['settings/aircrafts/homeBase', { HBABC: true }],
  ['settings/aircrafts/custom', { HBXYZ: true }],
  ['settings/aircrafts', { club: { HBKOF: true } }],
  ['aircrafts/HBKOF', { type: 'DR40', category: 'Flugzeug', mtow: 1000 }],
  ['aircrafts', { HBKOF: { type: 'DR40' } }],
  ['aerodromes/LSZT', { name: 'LOMMIS', country: 'CH', timezone: 'Europe/Zurich' }],
  ['aerodromes', { LSZT: { name: 'LOMMIS' } }],
  ['messages/-M1', { name: 'Max', email: 'max@example.com', message: 'Hallo', timestamp: 1765000000000, negativeTimestamp: -1765000000000 }],
  ['messages', { '-M1': { name: 'Max', email: 'max@example.com', message: 'Hallo', timestamp: 1, negativeTimestamp: -1 } }],
  ['status/-S1', { status: 'closed', details: 'Schnee', timestamp: 1765000000000, by: 'admin-uid' }],
  ['status', { '-S1': { status: 'open', details: '', timestamp: 1, by: 'admin-uid' } }],
  ['card-payments/-P1', CARD_PAYMENT],
  ['card-payments', { '-P1': CARD_PAYMENT }],
];

async function testLockedSettings() {
  console.log('settings, registers, messages, status and card payments through the API (lszm)');
  const env = await initializeTestEnvironment({
    projectId: 'demo-locked-settings',
    database: { rules: rulesFor('lszm') },
  });

  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.database();
    await set(ref(db, 'admins/admin-uid'), true);
    await set(ref(db, 'settings/readAccess/operator@example%2Ecom'), true);
    for (const [path, value] of LOCKED_NODES) {
      await set(ref(db, path), value);
    }
  });

  const admin = env.authenticatedContext('admin-uid', { email: 'admin@example.com', email_verified: true }).database();
  const alice = env.authenticatedContext('alice-uid', { email: 'alice@example.com', email_verified: true }).database();
  const guest = env.authenticatedContext('guest').database();
  const kiosk = env.authenticatedContext('kiosk').database();
  // A login with read access to all movements
  const reader = env.authenticatedContext('operator-uid', { email: 'operator@example.com', email_verified: true }).database();
  const anon = env.unauthenticatedContext().database();

  for (const [path, value] of LOCKED_NODES) {
    await expect(`admin cannot read ${path}`, false, get(ref(admin, path)));
    await expect(`admin cannot write ${path}`, false, set(ref(admin, path), value));
    await expect(`admin cannot remove ${path}`, false, set(ref(admin, path), null));
    await expect(`pilot cannot read ${path}`, false, get(ref(alice, path)));
    await expect(`pilot cannot write ${path}`, false, set(ref(alice, path), value));
    await expect(`guest cannot read ${path}`, false, get(ref(guest, path)));
    await expect(`guest cannot write ${path}`, false, set(ref(guest, path), value));
    await expect(`kiosk cannot read ${path}`, false, get(ref(kiosk, path)));
    await expect(`kiosk cannot write ${path}`, false, set(ref(kiosk, path), value));
    await expect(`reader cannot read ${path}`, false, get(ref(reader, path)));
    await expect(`reader cannot write ${path}`, false, set(ref(reader, path), value));
    await expect(`unauthenticated cannot read ${path}`, false, get(ref(anon, path)));
  }

  // The owner of a card payment can neither cancel it nor start one: both
  // go through the payment routes of the API.
  await expect('alice cannot cancel her card payment', false,
    update(ref(alice, 'card-payments/-P1'), { status: 'cancelled' }));
  await expect('kiosk cannot push a card payment', false,
    push(ref(kiosk, 'card-payments'), { ...CARD_PAYMENT, owner: 'kiosk' }));

  await env.cleanup();
}

(async () => {
  await testPersonalAccess();
  await testSharedAccess();
  await testLockedSettings();
  if (failures > 0) {
    console.error(`\n${failures} rule assertion(s) failed`);
    process.exit(1);
  }
  console.log('\nAll movement read/write, settings, register, message and status rule assertions passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
