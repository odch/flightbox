/**
 * Emulator-based security-rules test: the payment method of an arrival is
 * the server's, and /card-payments is closed for every client.
 *
 * Run via: npm run test:rules  (starts the RTDB emulator, then runs this).
 *
 * Against the *built* rules of lsze (personal access) and lspv (shared
 * access), for every client that may write an arrival today (admin, pilot
 * on their own, a login with read access on its own, guest and kiosk on
 * owner-less ones where access is personal, everyone where it is shared):
 *  - no client sets, changes or removes `paymentMethod` (deep set, deep
 *    update, full rewrite, null, `{}`, a rewrite of the arrival without
 *    it), nor creates an arrival with one;
 *    the stored value stays as it was;
 *  - a client may rewrite the stored value unchanged (the edit form sends
 *    the arrival as loaded) and change other fields next to it;
 *  - the server (Admin SDK, rules disabled) completes the payment.
 * An unverified address owns nothing where access is personal: every write
 * of the payment method is refused there already by the ownership rule.
 *
 * On lspl (whose card payments used to be scoped to their owner): no client
 * reads, pushes or changes /card-payments.
 */
'use strict';

const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} = require('@firebase/rules-unit-testing');
const { isDeepStrictEqual } = require('util');
const { ref, set, update, push, get } = require('firebase/database');

const projects = require('../../projects');
const aircraftCategories = require('../../src/util/aircraftCategoriesData');
const { emulatorRulesFor } = require('./emulatorRules');

function rulesFor(projectName) {
  return emulatorRulesFor(projects.load(projectName));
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

const CHECKOUT_PENDING = { method: 'checkout', status: 'pending' };
const INVOICE = { method: 'invoice', invoiceRecipientName: 'Fluggruppe A' };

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

async function storedValue(env, path) {
  let value;
  await env.withSecurityRulesDisabled(async (ctx) => {
    value = (await get(ref(ctx.database(), path))).val();
  });
  return value;
}

async function expectUnchanged(env, label, path, expected) {
  const actual = await storedValue(env, path);
  if (isDeepStrictEqual(actual, expected)) {
    console.log(`  ✓ ${label}`);
  } else {
    failures++;
    console.error(`  ✗ ${label} — stored ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
  }
}

function withoutPaymentMethod(arrival) {
  const copy = { ...arrival };
  delete copy.paymentMethod;
  return copy;
}

// The writes no client may make on an arrival with a stored payment method
function refusedWrites(db, key, storedMethod, storedArrival) {
  const at = `arrivals/${key}`;
  return [
    ['set the status to completed', () => set(ref(db, `${at}/paymentMethod/status`), 'completed')],
    ['update the status to completed', () => update(ref(db, at), { 'paymentMethod/status': 'completed' })],
    ['rewrite the method as completed', () => set(ref(db, `${at}/paymentMethod`), { ...storedMethod, status: 'completed' })],
    ['remove the status', () => set(ref(db, `${at}/paymentMethod/status`), null)],
    ['remove the payment method', () => set(ref(db, `${at}/paymentMethod`), null)],
    ['remove the payment method by update', () => update(ref(db, at), { paymentMethod: null })],
    ['set another method', () => set(ref(db, `${at}/paymentMethod`), { method: 'cash' })],
    ['update the method', () => update(ref(db, at), { 'paymentMethod/method': 'cash' })],
    ['set the payment method to an empty object', () => set(ref(db, `${at}/paymentMethod`), {})],
    ['rewrite the arrival without the payment method', () => set(ref(db, at), withoutPaymentMethod(storedArrival))],
  ];
}

// Every check of one client on the arrivals it may write today
async function checkClient(env, config, name, db, { withMethod, nomethod, invoice, createdBy, mayWrite = true }) {
  // Each client starts from the seeded arrivals
  await seed(env, config);
  for (const key of withMethod) {
    const storedArrival = await storedValue(env, `arrivals/${key}`);
    for (const [label, write] of refusedWrites(db, key, CHECKOUT_PENDING, storedArrival)) {
      await expect(`${name} cannot ${label} (${key})`, false, write());
      await expectUnchanged(env, `${name}: the payment method of ${key} is unchanged after "${label}"`,
        `arrivals/${key}/paymentMethod`, CHECKOUT_PENDING);
    }
    await expect(`${name} rewrites the stored payment method unchanged (${key})`, mayWrite,
      set(ref(db, `arrivals/${key}/paymentMethod`), CHECKOUT_PENDING));
    await expect(`${name} changes another field next to it (${key})`, mayWrite,
      update(ref(db, `arrivals/${key}`), { remarks: 'x' }));
    await expect(`${name} sends the stored payment method with another field (${key})`, mayWrite,
      update(ref(db, `arrivals/${key}`), { remarks: 'y', paymentMethod: CHECKOUT_PENDING }));
    await expectUnchanged(env, `${name}: the payment method of ${key} is still the stored one`,
      `arrivals/${key}/paymentMethod`, CHECKOUT_PENDING);
  }

  if (nomethod) {
    await expect(`${name} cannot set a payment method on an arrival without one (${nomethod})`, false,
      set(ref(db, `arrivals/${nomethod}/paymentMethod`), { method: 'cash' }));
    await expect(`${name} cannot add a payment method by update (${nomethod})`, false,
      update(ref(db, `arrivals/${nomethod}`), { paymentMethod: { method: 'cash' } }));
    await expectUnchanged(env, `${name}: ${nomethod} still has no payment method`, `arrivals/${nomethod}/paymentMethod`, null);
  }

  if (invoice) {
    await expect(`${name} cannot change the invoice recipient (${invoice})`, false,
      set(ref(db, `arrivals/${invoice}/paymentMethod/invoiceRecipientName`), 'Firma B'));
    await expect(`${name} cannot change the method of an invoice (${invoice})`, false,
      set(ref(db, `arrivals/${invoice}/paymentMethod/method`), 'cash'));
    await expect(`${name} cannot mark an invoice completed (${invoice})`, false,
      set(ref(db, `arrivals/${invoice}/paymentMethod/status`), 'completed'));
    await expect(`${name} cannot remove the invoice (${invoice})`, false,
      update(ref(db, `arrivals/${invoice}`), { paymentMethod: null }));
    await expect(`${name} rewrites the stored invoice unchanged (${invoice})`, mayWrite,
      set(ref(db, `arrivals/${invoice}/paymentMethod`), INVOICE));
    await expectUnchanged(env, `${name}: the invoice of ${invoice} is unchanged`, `arrivals/${invoice}/paymentMethod`, INVOICE);
  }

  const created = `new_${name.replace(/\W+/g, '_')}`;
  await expect(`${name} cannot create an arrival with a payment method`, false,
    set(ref(db, `arrivals/${created}_paid`), { ...validArrival(config, createdBy), paymentMethod: { method: 'cash' } }));
  await expectUnchanged(env, `${name}: no arrival with a payment method was created`, `arrivals/${created}_paid`, null);
  await expect(`${name} creates an arrival without a payment method`, mayWrite,
    set(ref(db, `arrivals/${created}`), validArrival(config, createdBy)));
}

async function seed(env, config) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.database();
    await set(ref(db, 'admins/admin-uid'), true);
    await set(ref(db, 'settings/readAccess/operator@example%2Ecom'), true);
    await set(ref(db, 'arrivals'), {
      own: { ...validArrival(config, 'pilot@example.com'), paymentMethod: CHECKOUT_PENDING },
      nomethod: validArrival(config, 'pilot@example.com'),
      invoice: { ...validArrival(config, 'pilot@example.com'), paymentMethod: INVOICE },
      ownerless: { ...validArrival(config), paymentMethod: CHECKOUT_PENDING },
      ownerless_nomethod: validArrival(config),
      reader_own: { ...validArrival(config, 'operator@example.com'), paymentMethod: CHECKOUT_PENDING },
      server: { ...validArrival(config, 'pilot@example.com'), paymentMethod: CHECKOUT_PENDING },
    });
  });
}

async function checkServer(env) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await expect('the server completes the payment (Admin SDK)', true,
      set(ref(ctx.database(), 'arrivals/server/paymentMethod/status'), 'completed'));
  });
  await expectUnchanged(env, 'the payment of the server\'s arrival is completed', 'arrivals/server/paymentMethod',
    { method: 'checkout', status: 'completed' });
}

function contexts(env) {
  return {
    admin: env.authenticatedContext('admin-uid', { email: 'admin@example.com', email_verified: true }).database(),
    pilot: env.authenticatedContext('pilot-uid', { email: 'pilot@example.com', email_verified: true }).database(),
    reader: env.authenticatedContext('operator-uid', { email: 'operator@example.com', email_verified: true }).database(),
    guest: env.authenticatedContext('guest').database(),
    kiosk: env.authenticatedContext('kiosk').database(),
  };
}

async function testPersonalAccess() {
  console.log('the payment method of arrivals (lsze, personal access)');
  const config = projects.load('lsze');
  const env = await initializeTestEnvironment({
    projectId: 'demo-payment-method-personal',
    database: { rules: rulesFor('lsze') },
  });
  await seed(env, config);
  const { admin, pilot, reader, guest, kiosk } = contexts(env);
  const unverified = env.authenticatedContext('pilot-copy-uid', { email: 'pilot@example.com', email_verified: false }).database();

  await checkClient(env, config, 'admin', admin,
    { withMethod: ['own', 'ownerless'], nomethod: 'nomethod', invoice: 'invoice', createdBy: 'admin@example.com' });
  await checkClient(env, config, 'pilot', pilot,
    { withMethod: ['own'], nomethod: 'nomethod', invoice: 'invoice', createdBy: 'pilot@example.com' });
  await checkClient(env, config, 'reader', reader,
    { withMethod: ['reader_own'], createdBy: 'operator@example.com' });
  await checkClient(env, config, 'guest', guest,
    { withMethod: ['ownerless'], nomethod: 'ownerless_nomethod' });
  await checkClient(env, config, 'kiosk', kiosk,
    { withMethod: ['ownerless'], nomethod: 'ownerless_nomethod' });
  // Owns nothing: even the unchanged rewrite is refused by the ownership rule
  await checkClient(env, config, 'unverified pilot', unverified,
    { withMethod: ['own'], nomethod: 'nomethod', invoice: 'invoice', createdBy: 'pilot@example.com', mayWrite: false });

  await checkServer(env);
  await env.cleanup();
}

async function testSharedAccess() {
  console.log('the payment method of arrivals (lspv, shared access)');
  const config = projects.load('lspv');
  const env = await initializeTestEnvironment({
    projectId: 'demo-payment-method-shared',
    database: { rules: rulesFor('lspv') },
  });
  await seed(env, config);
  const { admin, pilot, reader, guest, kiosk } = contexts(env);

  await checkClient(env, config, 'admin', admin,
    { withMethod: ['own', 'ownerless'], nomethod: 'nomethod', invoice: 'invoice', createdBy: 'admin@example.com' });
  await checkClient(env, config, 'pilot', pilot,
    { withMethod: ['own', 'ownerless'], nomethod: 'nomethod', invoice: 'invoice', createdBy: 'pilot@example.com' });
  await checkClient(env, config, 'reader', reader,
    { withMethod: ['reader_own', 'own'], createdBy: 'operator@example.com' });
  await checkClient(env, config, 'guest', guest,
    { withMethod: ['own', 'ownerless'], nomethod: 'ownerless_nomethod', invoice: 'invoice' });
  await checkClient(env, config, 'kiosk', kiosk,
    { withMethod: ['own', 'ownerless'], nomethod: 'nomethod', invoice: 'invoice' });

  await checkServer(env);
  await env.cleanup();
}

// A card payment as the server writes it
const ENTRY = {
  amount: 3000, currency: 'CHF', method: 'checkout', arrivalReference: 'own', refNr: '0001',
  status: 'pending', timestamp: 1765000000000, owner: 'pilot-uid',
};

async function testCardPaymentsLocked() {
  console.log('/card-payments closed for clients (lspl, formerly scoped to the owner)');
  const env = await initializeTestEnvironment({
    projectId: 'demo-card-payments-locked',
    database: { rules: rulesFor('lspl') },
  });
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.database();
    await set(ref(db, 'admins/admin-uid'), true);
    await set(ref(db, 'settings/readAccess/operator@example%2Ecom'), true);
    await set(ref(db, 'card-payments/-P1'), ENTRY);
  });
  const clients = contexts(env);
  const uids = { admin: 'admin-uid', pilot: 'pilot-uid', reader: 'operator-uid', guest: 'guest', kiosk: 'kiosk' };

  for (const [name, db] of Object.entries(clients)) {
    await expect(`${name} cannot read /card-payments`, false, get(ref(db, 'card-payments')));
    await expect(`${name} cannot read a card payment`, false, get(ref(db, 'card-payments/-P1')));
    await expect(`${name} cannot push a card payment of its own`, false,
      push(ref(db, 'card-payments'), { ...ENTRY, owner: uids[name] }));
    await expect(`${name} cannot cancel a card payment`, false,
      update(ref(db, 'card-payments/-P1'), { status: 'cancelled' }));
    await expect(`${name} cannot overwrite a card payment`, false,
      set(ref(db, 'card-payments/-P1'), { ...ENTRY, owner: uids[name], status: 'success' }));
    await expect(`${name} cannot remove a card payment`, false, set(ref(db, 'card-payments/-P1'), null));
    await expect(`${name} cannot write a card payment under an id of its choice`, false,
      set(ref(db, `card-payments/-P_${name}`), { ...ENTRY, owner: uids[name] }));
  }
  const anon = env.unauthenticatedContext().database();
  await expect('unauthenticated cannot read /card-payments', false, get(ref(anon, 'card-payments')));
  await expect('unauthenticated cannot read a card payment', false, get(ref(anon, 'card-payments/-P1')));
  await expect('unauthenticated cannot push a card payment', false, push(ref(anon, 'card-payments'), ENTRY));
  await expectUnchanged(env, 'the card payment is unchanged', 'card-payments/-P1', ENTRY);

  await env.cleanup();
}

(async () => {
  await testPersonalAccess();
  await testSharedAccess();
  await testCardPaymentsLocked();
  if (failures > 0) {
    console.error(`\n${failures} payment method rule assertion(s) failed`);
    process.exit(1);
  }
  console.log('\nAll payment method and card payment rule assertions passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
