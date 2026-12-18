'use strict';

const { getDatabase } = require('firebase-admin/database');
const { createDatabaseRestClient, RulesRejectedError } = require('./databaseRest');
const { toOrderKey } = require('../domain/orderKey');
const { refId } = require('../domain/associatedMovementView');
const fetchUserInvoiceRecipients = require('../../api/fetchUserInvoiceRecipients');
const { hasReadAccess } = require('../../settings/adapters/rtdbReadAccessStore');
// The app's Firebase user of a verified e-mail, or null
const { appUserUid } = require('../../api/appUser');

// Realtime Database implementation of the movement repository port (see
// functions/movements/application/saveMovement.js).
//
// Reads for the server's own checks use the Admin SDK; they never reach the
// caller (of the counterpart check's read only a yes or no does, of
// findMovementTimes only whether a movement lies before or after another). Writes,
// and the movement lists returned to the caller of the central login
// (listMovements), go through the REST API as the caller
// (auth_variable_override), so the database rules apply to them exactly as
// they apply to the web client's requests. The web app's read of one
// movement (findMovement), deletes (deleteMovementIf) and the associations
// of listed movements (loadMovementAssociations, so that
// /movementAssociations can be locked for clients) use the Admin SDK as
// well; the domain decides what the caller gets (domain/fullView.js,
// domain/decideDelete.js, domain/associatedMovementView.js).

const PATHS = Object.freeze({ departure: 'departures', arrival: 'arrivals' });

function pathOf(type) {
  if (!Object.prototype.hasOwnProperty.call(PATHS, type)) {
    throw new TypeError(`Unknown movement type: ${JSON.stringify(type)}`);
  }
  return PATHS[type];
}

/**
 * The `auth` the database rules see for the caller, as the client SDK would
 * present it: the uid (admins are recognised by /admins/<uid>, guest and
 * kiosk by their fixed uids) and the token's e-mail, if any, with whether
 * it is verified (the read access list counts only verified addresses).
 */
function authOverrideFor(actor) {
  const token = typeof actor.email === 'string' && actor.email !== ''
    ? { email: actor.email, email_verified: actor.emailVerified === true }
    : {};
  return { uid: actor.uid, token };
}

async function readValue(db, path) {
  const snapshot = await db.ref(path).once('value');
  return snapshot.val();
}

// The registrations of the aerodrome's club and home-base aircraft
// (/settings/aircrafts/club, /homeBase: registration -> true).
async function readBasedAircraft(db) {
  const [club, homeBase] = await Promise.all([
    readValue(db, 'settings/aircrafts/club'),
    readValue(db, 'settings/aircrafts/homeBase'),
  ]);
  const registrations = list => Object.entries(list && typeof list === 'object' ? list : {})
    .filter(([, value]) => value === true)
    .map(([registration]) => registration);
  return new Set([...registrations(club), ...registrations(homeBase)]);
}

const LOGIN_UID_PREFIX = 'login:';
// How many single reads (associations, owners) run at once.
const READ_CONCURRENCY = 10;
// At most this many /movementAssociations entries per type in one range
// query; listed movements beyond it are read one by one.
const ASSOCIATION_RANGE_LIMIT = 1000;
const MOVEMENT_KEY = /^[-0-9A-Za-z_]{1,128}$/;

// The routes validate the key already; checked again here, as no path is
// built from a value that was not (defence in depth).
function assertMovementKey(key) {
  if (typeof key !== 'string' || !MOVEMENT_KEY.test(key)) {
    throw new TypeError('Invalid movement key');
  }
}

// Runs `task` for each item, at most `concurrency` at once.
async function forEachBounded(items, concurrency, task) {
  const queue = [...items];
  const worker = async () => {
    while (queue.length > 0) {
      await task(queue.shift());
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
}

// The value at `path` read as the caller, or undefined when the rules deny
// it or the read fails.
async function readOrUndefined(rest, path, query, override) {
  try {
    return await rest.read(path, query, override);
  } catch (error) {
    return undefined;
  }
}
// The value at `path` read with the Admin SDK, or undefined when the read
// fails.
async function readValueOrUndefined(database, path) {
  try {
    return await readValue(database, path);
  } catch (error) {
    return undefined;
  }
}

// The stored associations of the sorted `keys` in one key range query
// (Admin SDK), as an object by key; {} when the query fails (the keys are
// then read one by one).
async function readAssociationRange(database, path, keys) {
  try {
    const snapshot = await database.ref(path).orderByKey()
      .startAt(keys[0]).endAt(keys[keys.length - 1]).limitToFirst(ASSOCIATION_RANGE_LIMIT)
      .once('value');
    const value = snapshot.val();
    return value !== null && typeof value === 'object' ? value : {};
  } catch (error) {
    return {};
  }
}

const INVALID_KEY_CHARS = /[.#$[\]/]/;

// RTDB returns a query result as an object; entries ordered by negative
// timestamp (newest first), the order of the queries below.
const byNewest = (a, b) => (a[1].negativeTimestamp ?? 0) - (b[1].negativeTimestamp ?? 0);

/**
 * db:   () => Admin SDK database (reads);
 * rest: client of databaseRest.js (writes as the caller).
 */
// Loaded on first use: firebase-admin/auth is only needed to list movements
// for callers of the central login.
const defaultAuth = () => require('firebase-admin/auth').getAuth();

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function createRtdbMovementRepository({
  db = getDatabase, auth = defaultAuth, rest = createDatabaseRestClient(), sleep = defaultSleep,
} = {}) {
  return {
    /**
     * What decides how the actor may pay an arrival (domain/paymentOptions.js):
     * {invoiceRecipientNames, isHomeBase}: the invoice recipients the actor's
     * e-mail is listed for (as the app's /users/me/invoice-recipients) and
     * whether the aircraft is a club or home-base aircraft (/settings/aircrafts).
     */
    async loadPaymentFacts(actor, arrival) {
      const database = db();
      const [invoiceRecipientNames, based] = await Promise.all([
        fetchUserInvoiceRecipients(database, actor.email),
        readBasedAircraft(database),
      ]);
      const registration = arrival.immatriculation;
      const isHomeBase = typeof registration === 'string' && based.has(registration);
      return { invoiceRecipientNames, isHomeBase };
    },

    /**
     * The registrations of the aerodrome's club and home-base aircraft, a
     * Set, read with the Admin SDK (any signed-in user may read them in the
     * web app too): the movement list says of each movement whether its
     * aircraft is based here.
     */
    async loadBasedAircraft() {
      return readBasedAircraft(db());
    },

    // push() of an online payment to /card-payments as the actor; the key.
    async createCardPayment(payment, actor) {
      const answer = await rest.write('POST', 'card-payments', payment, authOverrideFor(actor));
      if (!answer || typeof answer.name !== 'string') {
        throw new Error('Database answered a push without the new key');
      }
      return answer.name;
    },

    /**
     * Waits for the payment service's answer to an online payment:
     * {url} (the checkout page), {failed: true}, or {pending: true} after
     * `timeoutMs`.
     */
    async waitForCheckout(paymentId, { timeoutMs = 10000, intervalMs = 500 } = {}) {
      const database = db();
      for (let waited = 0; waited <= timeoutMs; waited += intervalMs) {
        const payment = await readValue(database, `card-payments/${paymentId}`);
        if (payment && typeof payment.data === 'string' && payment.data !== '') {
          return { url: payment.data };
        }
        if (payment && payment.status === 'failure') {
          return { failed: true };
        }
        await sleep(intervalMs);
      }
      return { pending: true };
    },

    /**
     * What decides which movements the actor may list (domain/readAccess.js):
     * {appUid, admin, onReadAccessList}. appUid: the actor's Firebase uid;
     * for a caller of the central login the app user with the same verified
     * e-mail, or null. admin: that user's /admins/<uid> entry.
     * onReadAccessList: whether the actor's e-mail is on the list of the
     * logins with read access (/settings/readAccess); whether it counts is
     * the domain's decision. Both as the rules' CAN_SEE_ALL_MOVEMENTS.
     */
    async loadReaderFacts(actor) {
      const database = db();
      const [appUid, onReadAccessList] = await Promise.all([
        actor.uid.startsWith(LOGIN_UID_PREFIX) ? appUserUid(auth(), actor.email) : actor.uid,
        hasReadAccess(database, actor.email),
      ]);
      if (!appUid || INVALID_KEY_CHARS.test(appUid)) {
        return { appUid: null, admin: false, onReadAccessList };
      }
      const admin = await readValue(database, `admins/${appUid}`);
      return { appUid, admin: admin === true, onReadAccessList };
    },

    /**
     * Whether the Firebase actor's login record marks it as an admin of the
     * app's UI (/logins/<uid>/admin === true, as the session flags of
     * functions/account read it). Not the /admins entry of the server's
     * checks; false for a caller of the central login or an unusable uid,
     * without a read.
     */
    async loadLoginAdmin(actor) {
      const { uid } = actor;
      if (typeof uid !== 'string' || uid === '' || uid.startsWith(LOGIN_UID_PREFIX) || INVALID_KEY_CHARS.test(uid)) {
        return false;
      }
      return (await readValue(db(), `logins/${uid}/admin`)) === true;
    },

    /**
     * Movements of `type` with dateTime in [fromMs, toMs], newest first, at
     * most `limit`; only those created by `owner` unless owner is null.
     * Read as `caller` ({uid, email, emailVerified}, as authOverrideFor
     * presents it to the rules); resolves with [[key, movement]].
     */
    async listMovements(type, { fromMs, toMs, owner, limit }, caller) {
      const query = owner
        ? {
          orderBy: 'createdBy_orderKey',
          startAt: toOrderKey(owner, -toMs),
          endAt: toOrderKey(owner, -fromMs),
          limitToFirst: limit,
        }
        : { orderBy: 'negativeTimestamp', startAt: -toMs, endAt: -fromMs, limitToFirst: limit };
      const answer = await rest.read(pathOf(type), query, authOverrideFor(caller));
      const entries = answer && typeof answer === 'object' ? Object.entries(answer) : [];
      return entries.filter(([, movement]) => movement && typeof movement === 'object').sort(byNewest);
    },

    /**
     * The movement `type`/`key`, read as `caller` (so the item read rules
     * decide, as for a list), or null when there is none or the rules deny
     * it; other failures are passed on. `key` must already be a valid key.
     */
    async readMovement(type, key, caller) {
      let movement;
      try {
        movement = await rest.read(`${pathOf(type)}/${key}`, null, authOverrideFor(caller));
      } catch (error) {
        if (error instanceof RulesRejectedError) {
          return null;
        }
        throw error;
      }
      return movement && typeof movement === 'object' ? movement : null;
    },

    /**
     * What functions/associatedMovements stored for each of the movements
     * `refs` ([{type, key}]) in /movementAssociations, read with the Admin
     * SDK, so that the node can be locked for clients (the domain decides
     * what of it reaches the caller, domain/associatedMovementView.js). Per
     * type one query of the key range of the refs (at most
     * ASSOCIATION_RANGE_LIMIT entries); refs it did not return are read one
     * by one, at most READ_CONCURRENCY at once (as a rule only movements
     * the trigger has not handled yet). Resolves with a Map of refId ->
     * stored value; a ref with none stored, or whose read fails, is left
     * out.
     */
    async loadMovementAssociations(refs) {
      const associations = new Map();
      const wanted = refs.filter(ref => typeof ref.key === 'string' && MOVEMENT_KEY.test(ref.key));
      await Promise.all(Object.keys(PATHS).map(async (type) => {
        const keys = wanted.filter(ref => ref.type === type).map(ref => ref.key).sort();
        if (keys.length === 0) {
          return;
        }
        const database = db();
        const path = `movementAssociations/${pathOf(type)}`;
        const found = await readAssociationRange(database, path, keys);
        const missing = [];
        keys.forEach(key => {
          if (Object.prototype.hasOwnProperty.call(found, key) && found[key] !== null) {
            associations.set(refId({ type, key }), found[key]);
          } else {
            missing.push(key);
          }
        });
        await forEachBounded(missing, READ_CONCURRENCY, async (key) => {
          const stored = await readValueOrUndefined(database, `${path}/${key}`);
          if (stored !== undefined && stored !== null) {
            associations.set(refId({ type, key }), stored);
          }
        });
      }));
      return associations;
    },

    /**
     * Who created each of the movements `refs` ([{type, key}]), as far as
     * `caller` may read them: reads only their createdBy, as the caller (so
     * the item read rules decide), at most READ_CONCURRENCY at once.
     * Resolves with a Map of refId (domain/associatedMovementView.js) ->
     * createdBy; a movement the rules deny, that does not exist or whose
     * read fails is left out (the API then reports it as not readable).
     */
    async findMovementOwners(refs, caller) {
      const owners = new Map();
      const override = authOverrideFor(caller);
      const valid = refs.filter(ref => MOVEMENT_KEY.test(ref.key) && Object.prototype.hasOwnProperty.call(PATHS, ref.type));
      await forEachBounded(valid, READ_CONCURRENCY, async (ref) => {
        const createdBy = await readOrUndefined(rest, `${pathOf(ref.type)}/${ref.key}/createdBy`, null, override);
        if (typeof createdBy === 'string' && createdBy !== '') {
          owners.set(refId(ref), createdBy);
        }
      });
      return owners;
    },

    /**
     * When each of the movements `refs` ([{type, key}]) was (ms since the
     * epoch, from its negativeTimestamp), read with the Admin SDK, at most
     * READ_CONCURRENCY at once, whoever created them: the movement list
     * gives the caller only whether an associated movement lies before or
     * after the listed one. Resolves with a Map of refId -> time; a
     * movement that does not exist, has no time or whose read fails is
     * left out.
     */
    async findMovementTimes(refs) {
      const times = new Map();
      const database = db();
      const valid = refs.filter(ref => MOVEMENT_KEY.test(ref.key) && Object.prototype.hasOwnProperty.call(PATHS, ref.type));
      await forEachBounded(valid, READ_CONCURRENCY, async (ref) => {
        let negativeTimestamp;
        try {
          negativeTimestamp = await readValue(database, `${pathOf(ref.type)}/${ref.key}/negativeTimestamp`);
        } catch (error) {
          return;
        }
        if (typeof negativeTimestamp === 'number' && Number.isFinite(negativeTimestamp)) {
          times.set(refId(ref), -negativeTimestamp);
        }
      });
      return times;
    },

    /**
     * All movements of `type` with dateTime in [fromMs, toMs], whoever
     * created them, read with the Admin SDK through the dateTime index
     * (the stored ISO strings sort by time). For the counterpart check
     * (application/checkCounterpart.js), whose caller learns only whether
     * one matches; nothing of them reaches the caller. The caller keeps the
     * period short (at most a day). Resolves with [[key, movement]].
     */
    async loadMovementsOfPeriod(type, { fromMs, toMs }) {
      const snapshot = await db().ref(pathOf(type))
        .orderByChild('dateTime')
        .startAt(new Date(fromMs).toISOString())
        .endAt(new Date(toMs).toISOString())
        .once('value');
      const value = snapshot.val();
      const entries = value && typeof value === 'object' ? Object.entries(value) : [];
      return entries.filter(([, movement]) => movement && typeof movement === 'object');
    },

    // The stored movement, or null. Throws a TypeError for an invalid key.
    async findMovement(type, key) {
      assertMovementKey(key);
      return readValue(db(), `${pathOf(type)}/${key}`);
    },

    // Removes the movement in a transaction iff decide(stored) allows it, with
    // the Admin SDK (the domain is the gate). Resolves with the decision on the
    // last value the transaction saw. The SDK may call the update first with
    // null (nothing cached): returning null then commits a no-op that the server
    // checks, and the update runs again with the stored value if there is one.
    // applyLocally false: by default the SDK puts each attempt's result into
    // its cache at once, so until the server answers every other read of the
    // movement in this instance (GET, PATCH, payment, customs form) would get
    // the null-first guess or a removal not committed, also for a refused
    // delete, which anyone who knows the key could repeat.
    async deleteMovementIf(type, key, decide) {
      assertMovementKey(key);
      const path = `${pathOf(type)}/${key}`;
      let decision = null;
      const { committed } = await db().ref(path).transaction(current => {
        decision = decide(current);
        if (current === null) {
          return null;
        }
        // null removes the movement, undefined aborts the transaction.
        return decision.ok ? null : undefined;
      }, undefined, false);
      if (decision.ok && !committed) {
        throw new Error('Movement delete was not committed');
      }
      return decision;
    },

    // What the domain needs from /settings for a movement write.
    async loadWriteSettings() {
      const database = db();
      const [lockDate, lockDateIso, customsBaseUrl] = await Promise.all([
        readValue(database, 'settings/lockDate'),
        readValue(database, 'settings/lockDateIso'),
        readValue(database, 'settings/customsDeclarationApp/baseUrl'),
      ]);
      return { lockDate, lockDateIso, customsBaseUrl };
    },

    // push() of the movement as the actor; resolves with the new key.
    async createMovement(type, movement, actor) {
      const answer = await rest.write('POST', pathOf(type), movement, authOverrideFor(actor));
      if (!answer || typeof answer.name !== 'string') {
        throw new Error('Database answered a push without the new key');
      }
      return answer.name;
    },

    // update() of the patch (null removes a field) as the actor.
    async updateMovement(type, key, patch, actor) {
      await rest.write('PATCH', `${pathOf(type)}/${key}`, patch, authOverrideFor(actor));
    },
  };
}

module.exports = { createRtdbMovementRepository, authOverrideFor };
