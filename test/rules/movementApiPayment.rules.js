/**
 * Emulator test: paying a landing fee through the app API
 * (application/payArrival.js, application/cardPaymentStatus.js) with the
 * real adapters on the Admin SDK, against the built database rules.
 *
 * Run via: npm run test:rules  (starts the RTDB emulator, then runs this).
 *
 * On lsze, as a pilot with a token of the central login:
 *  - the pilot is offered online payment and invoice to their recipient;
 *  - an online payment records the method (pending) on the arrival and
 *    writes the /card-payments entry complete in its first write (the
 *    payment service starts on that event); a stand-in for the service
 *    answers with the checkout URL;
 *  - another pilot's arrival is refused and nothing is written.
 * On lszt, as the kiosk (terminal payments for kiosk sessions):
 *  - a terminal payment of an owner-less arrival, its status for the kiosk
 *    and for nobody else, the cancellation (pending only) and a failure
 *    that leaves the arrival open for another choice.
 * On both: no client reads or writes /card-payments, admins included; the
 * server (Admin SDK) does.
 */
'use strict';

const assert = require('assert');
const path = require('path');

const fromFunctions = name => require(require.resolve(name, { paths: [path.join(__dirname, '../../functions')] }));
const { initializeApp, deleteApp } = fromFunctions('firebase-admin/app');
const { getDatabase } = fromFunctions('firebase-admin/database');

const { emulatorRulesFor } = require('./emulatorRules');
const { loadVariant } = require('../../functions/movements/domain/testing/projectPolicies');
const { stored } = require('../../functions/movements/domain/testing/movementCases');
const { cardPaymentEntry } = require('../../functions/movements/domain/paymentOptions');
const { expectedFeeTotalGross } = require('../../functions/fees/serverFees');
const { payArrival, getArrivalPayment } = require('../../functions/movements/application/payArrival');
const { getCardPaymentStatus, cancelCardPayment } = require('../../functions/movements/application/cardPaymentStatus');
const { loginActor } = require('../../functions/api/http/appAuth');
const { createRtdbMovementRepository } = require('../../functions/movements/adapters/rtdbMovementRepository');
const { createRtdbCardPaymentStore } = require('../../functions/movements/adapters/rtdbCardPaymentStore');
// The rules' verdict for a client: REST as the caller (callerRest.js).
const { RulesRejectedError, createCallerRestClient } = require('./callerRest');

const NAMESPACE = 'demo-movement-api';
const KIOSK_NAMESPACE = 'demo-movement-api-kiosk';
const EMULATOR_HOST = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
const PAYMENT_ID = /^[-0-9A-Za-z_]{20}$/;

const KIOSK = { uid: 'kiosk', email: null, isKiosk: true, isGuest: false, isAdmin: false };
const FIREBASE_PILOT = { uid: 'pilot-uid', email: 'pilot@example.com', emailVerified: true, isAdmin: false, isGuest: false, isKiosk: false };

// A card payment as a client might try to write it
const ENTRY = {
  amount: 3000, currency: 'CHF', method: 'card', arrivalReference: 'own1', refNr: '0001',
  status: 'pending', timestamp: 1765000000000,
};

// The callers of the database REST API (auth overrides as the rules see
// them): no client may touch /card-payments.
const CLIENTS = [
  ['admin', { uid: 'admin-uid', token: { email: 'admin@example.com', email_verified: true } }],
  ['pilot', { uid: 'pilot-uid', token: { email: 'pilot@example.com', email_verified: true } }],
  ['kiosk', { uid: 'kiosk', token: {} }],
  ['guest', { uid: 'guest', token: {} }],
];

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

let failures = 0;
async function check(label, test) {
  try {
    await test();
    console.log(`  ✓ ${label}`);
  } catch (e) {
    failures++;
    console.error(`  ✗ ${label} — ${e.stack}`);
  }
}

async function rejected(promise) {
  const error = await promise.then(() => null, e => e);
  assert.ok(error instanceof RulesRejectedError, `expected a rules rejection, got ${error}`);
}

// An Admin app on its own namespace with the built rules of the variant
async function adminAppOn(namespace, variant) {
  const credential = { getAccessToken: async () => ({ access_token: 'owner', expires_in: 3600 }) };
  const app = initializeApp({ projectId: namespace, databaseURL: `https://${namespace}.firebaseio.com`, credential }, namespace);
  const { rulesConfig, policy } = loadVariant(variant);
  const rules = await fetch(`http://${EMULATOR_HOST}/.settings/rules.json?ns=${namespace}`, {
    method: 'PUT', headers: { Authorization: 'Bearer owner' }, body: emulatorRulesFor(rulesConfig),
  });
  assert.strictEqual(rules.status, 200, await rules.text());
  const db = getDatabase(app);
  await db.ref().set(null);
  await db.ref('admins/admin-uid').set(true);
  const rest = createCallerRestClient({ namespace });
  const repository = createRtdbMovementRepository({ db: () => db });
  const cardPayments = createRtdbCardPaymentStore({ db: () => db, sleep: ms => wait(Math.min(ms, 100)) });
  return { app, db, rest, policy, repository, cardPayments };
}

// Records the first snapshot of each new card payment: the payment service
// acts on that event, so the entry must be complete in its first write.
function recordFirstSnapshots(db) {
  const first = new Map();
  const listener = db.ref('card-payments').on('child_added', snapshot => {
    if (!first.has(snapshot.key)) {
      first.set(snapshot.key, snapshot.val());
    }
  });
  return { first, stop: () => db.ref('card-payments').off('child_added', listener) };
}

const priced = (policy, fields) => ({
  ...stored('arrival', policy, fields),
  landingFeeSingle: 27.75, landingFeeTotal: 27.75, feeTotalNet: 27.75, feeVat: 2.25, feeRoundingDifference: 0, feeTotalGross: 30,
});

const valueOf = async (db, at) => (await db.ref(at).once('value')).val();
const countOf = async (db, at) => Object.keys((await valueOf(db, at)) || {}).length;

async function centralPilotOnLsze() {
  console.log('landing fee payment through the API (lsze, central login)');
  const ctx = await adminAppOn(NAMESPACE, 'lsze');
  const { app, db, rest, policy, repository, cardPayments } = ctx;

  await db.ref('settings/invoiceRecipients').set([{ name: 'Fluggruppe A', emails: ['pilot@example.com'] }]);
  const arrivals = {
    own1: priced(policy, { createdBy: 'pilot@example.com' }),
    own2: priced(policy, { createdBy: 'pilot@example.com' }),
    other1: priced(policy, { createdBy: 'other@example.com' }),
  };
  await db.ref('arrivals').set(arrivals);

  const pilot = loginActor({ sub: 'sub-1', email: 'pilot@example.com', scopes: ['movements:write'] });
  const run = (useCase, key, choice) => useCase({ repository, cardPayments, policy, actor: pilot, key, choice });

  const snapshots = recordFirstSnapshots(db);
  // Stand-in for the payment service: answers each new online payment with a checkout URL.
  const service = db.ref('card-payments').on('child_added', snapshot => {
    if (!snapshot.val().data) snapshot.ref.update({ data: `https://pay.example.com/c/${snapshot.key}` });
  });

  await check('the pilot (central login) is offered online payment and invoice to the own recipient', async () => {
    const result = await run(getArrivalPayment, 'own1');
    assert.deepStrictEqual(result.options, [{ method: 'checkout' }, { method: 'invoice', invoiceRecipientName: 'Fluggruppe A' }]);
  });

  await check('an online payment: method pending, the entry complete in its first write, the checkout URL', async () => {
    const result = await run(payArrival, 'own1', { method: 'checkout' });
    assert.strictEqual(result.ok, true, JSON.stringify(result));
    assert.match(result.checkoutUrl, /^https:\/\/pay\.example\.com\/c\//);
    assert.deepStrictEqual(await valueOf(db, 'arrivals/own1/paymentMethod'), { method: 'checkout', status: 'pending' });

    const keys = [...snapshots.first.keys()];
    assert.strictEqual(keys.length, 1);
    // The use case answers the id of the entry it created; the HTTP route
    // drops it for the central login, which cannot use the status route.
    assert.strictEqual(result.paymentId, keys[0]);
    const first = snapshots.first.get(keys[0]);
    assert.strictEqual(typeof first.timestamp, 'number');
    assert.deepStrictEqual(first, cardPaymentEntry('own1', arrivals.own1, {
      method: 'checkout', owner: 'login:sub-1', now: first.timestamp, returnTo: 'app',
    }));
    assert.deepStrictEqual(first, {
      amount: 3000, currency: 'CHF', method: 'checkout', email: arrivals.own1.email,
      immatriculation: arrivals.own1.immatriculation, landings: arrivals.own1.landingCount,
      landingFeeSingle: 27.75, landingFeeTotal: 27.75, refNr: first.refNr, arrivalReference: 'own1',
      status: 'pending', timestamp: first.timestamp, owner: 'login:sub-1', returnTo: 'app',
    });
    assert.ok(!('data' in first));
  });

  await check('an invoice to the pilot\'s recipient is recorded', async () => {
    const result = await run(payArrival, 'own2', { method: 'invoice', invoiceRecipientName: 'Fluggruppe A' });
    assert.strictEqual(result.ok, true, JSON.stringify(result));
    assert.deepStrictEqual(await valueOf(db, 'arrivals/own2/paymentMethod'), { method: 'invoice', invoiceRecipientName: 'Fluggruppe A' });
  });

  await check('another pilot\'s arrival: refused, nothing written', async () => {
    const before = await countOf(db, 'card-payments');
    assert.strictEqual((await run(payArrival, 'other1', { method: 'checkout' })).reason, 'not-owner');
    assert.strictEqual(await countOf(db, 'card-payments'), before);
    assert.deepStrictEqual(await valueOf(db, 'arrivals/other1'), arrivals.other1);
  });

  await check('where the server computes the fees, only its fee is charged', async () => {
    await db.ref('settings/landingFeesStrategy').set('lsze');
    try {
      const computed = await expectedFeeTotalGross(arrivals.own1, db);
      assert.strictEqual(typeof computed, 'number');
      // The payer lowered the stored fee: refused, nothing written.
      await db.ref('arrivals/own3').set({ ...priced(policy, { createdBy: 'pilot@example.com' }), feeTotalGross: 0.5 });
      const before = await countOf(db, 'card-payments');
      const lowered = await run(payArrival, 'own3', { method: 'checkout' });
      assert.strictEqual(lowered.reason, 'fee-pending', JSON.stringify(lowered));
      assert.strictEqual(await valueOf(db, 'arrivals/own3/paymentMethod'), null);
      assert.strictEqual(await countOf(db, 'card-payments'), before);
      // The stored fee is the computed one: charged as such.
      await db.ref('arrivals/own4').set({ ...priced(policy, { createdBy: 'pilot@example.com' }), feeTotalGross: computed });
      const paid = await run(payArrival, 'own4', { method: 'checkout' });
      assert.strictEqual(paid.ok, true, JSON.stringify(paid));
      assert.strictEqual((await valueOf(db, `card-payments/${paid.paymentId}`)).amount, Math.round(computed * 100));
    } finally {
      await db.ref('settings/landingFeesStrategy').set(null);
    }
  });

  await check('clients cannot read or write /card-payments, the server can (lsze)', async () => {
    for (const [, auth] of CLIENTS) {
      await rejected(rest.read('card-payments', {}, auth));
      await rejected(rest.write('POST', 'card-payments', { ...ENTRY, owner: auth.uid }, auth));
    }
    assert.ok(await countOf(db, 'card-payments') >= 1);
  });

  db.ref('card-payments').off('child_added', service);
  snapshots.stop();
  await deleteApp(app);
}

async function kioskOnLszt() {
  console.log('terminal payments through the API (lszt, kiosk)');
  const ctx = await adminAppOn(KIOSK_NAMESPACE, 'lszt');
  const { app, db, rest, policy, repository, cardPayments } = ctx;

  const arrivals = {
    k1: priced(policy, {}),
    k2: priced(policy, {}),
    k3: priced(policy, {}),
  };
  await db.ref('arrivals').set(arrivals);
  const snapshots = recordFirstSnapshots(db);
  const run = (useCase, props) => useCase({ repository, cardPayments, policy, actor: KIOSK, ...props });

  let paymentId = null;

  await check('the kiosk starts a terminal payment of an owner-less arrival', async () => {
    const offered = await run(getArrivalPayment, { key: 'k1' });
    assert.deepStrictEqual(offered.options, [{ method: 'card' }, { method: 'cash' }]);

    const result = await run(payArrival, { key: 'k1', choice: { method: 'card' } });
    assert.strictEqual(result.ok, true, JSON.stringify(result));
    assert.strictEqual(result.method, 'card');
    assert.match(result.paymentId, PAYMENT_ID);
    paymentId = result.paymentId;

    const first = snapshots.first.get(paymentId);
    assert.ok(first, 'the entry is stored under the answered id');
    assert.strictEqual(first.method, 'card');
    assert.strictEqual(first.owner, 'kiosk');
    assert.strictEqual(first.amount, 3000);
    assert.strictEqual(first.arrivalReference, 'k1');
    assert.strictEqual(first.status, 'pending');
    assert.ok(!('returnTo' in first));
    assert.deepStrictEqual(await valueOf(db, 'arrivals/k1/paymentMethod'), { method: 'card', status: 'pending' });
  });

  await check('the kiosk reads the status, another caller gets nothing', async () => {
    assert.deepStrictEqual(await run(getCardPaymentStatus, { key: 'k1', paymentId }),
      { ok: true, view: { status: 'pending', method: 'card' } });
    const notFound = { ok: false, code: 'not-found', reason: 'not-found' };
    assert.deepStrictEqual(await run(getCardPaymentStatus, { key: 'k1', paymentId, actor: FIREBASE_PILOT }), notFound);
    assert.deepStrictEqual(await run(getCardPaymentStatus, { key: 'k2', paymentId }), notFound);
    assert.deepStrictEqual(await run(cancelCardPayment, { key: 'k1', paymentId, actor: FIREBASE_PILOT }), notFound);
    assert.strictEqual(await valueOf(db, `card-payments/${paymentId}/status`), 'pending');
  });

  await check('cancel turns pending into cancelled only', async () => {
    assert.deepStrictEqual(await run(cancelCardPayment, { key: 'k1', paymentId }),
      { ok: true, view: { status: 'cancelled', method: 'card' } });
    assert.strictEqual(await valueOf(db, `card-payments/${paymentId}/status`), 'cancelled');

    const second = await run(payArrival, { key: 'k2', choice: { method: 'card' } });
    assert.strictEqual(second.ok, true, JSON.stringify(second));
    await db.ref(`card-payments/${second.paymentId}/status`).set('success');
    assert.deepStrictEqual(await run(cancelCardPayment, { key: 'k2', paymentId: second.paymentId }),
      { ok: true, view: { status: 'success', method: 'card' } });
    assert.strictEqual(await valueOf(db, `card-payments/${second.paymentId}/status`), 'success');
  });

  await check('a terminal failure leaves the arrival open for another choice', async () => {
    const started = await run(payArrival, { key: 'k3', choice: { method: 'card' } });
    assert.strictEqual(started.ok, true, JSON.stringify(started));
    await db.ref(`card-payments/${started.paymentId}/status`).set('failure');

    assert.strictEqual((await run(getArrivalPayment, { key: 'k3' })).state, 'open');
    const cash = await run(payArrival, { key: 'k3', choice: { method: 'cash' } });
    assert.strictEqual(cash.ok, true, JSON.stringify(cash));
    assert.deepStrictEqual(await valueOf(db, 'arrivals/k3/paymentMethod'), { method: 'cash' });
  });

  await check('clients cannot read or write /card-payments, the server can (lszt)', async () => {
    for (const [, auth] of CLIENTS) {
      await rejected(rest.read('card-payments', {}, auth));
      await rejected(rest.read(`card-payments/${paymentId}`, {}, auth));
      await rejected(rest.write('POST', 'card-payments', { ...ENTRY, arrivalReference: 'k1', owner: auth.uid }, auth));
      await rejected(rest.write('PATCH', `card-payments/${paymentId}`, { status: 'cancelled' }, auth));
    }
    assert.strictEqual(await countOf(db, 'card-payments'), 3);
  });

  snapshots.stop();
  await deleteApp(app);
}

async function main() {
  assert.ok(EMULATOR_HOST, 'FIREBASE_DATABASE_EMULATOR_HOST is not set; run via npm run test:rules');
  await centralPilotOnLsze();
  await kioskOnLszt();
}

main().then(() => {
  if (failures > 0) {
    console.error(`\n${failures} payment assertion(s) failed`);
    process.exit(1);
  }
  console.log('\nAll payment assertions passed');
  process.exit(0);
}).catch(e => {
  console.error(e);
  process.exit(1);
});
