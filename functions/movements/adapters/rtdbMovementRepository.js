'use strict';

const { getDatabase } = require('firebase-admin/database');
const { toOrderKey } = require('../domain/orderKey');
const { refId } = require('../domain/associatedMovementView');
const { setOwn } = require('../domain/normalize');
const fetchUserInvoiceRecipients = require('../../api/fetchUserInvoiceRecipients');
const { hasReadAccess } = require('../../settings/adapters/rtdbReadAccessStore');
const { isSharedUid } = require('../../auth/sharedSessions');
const { expectedFeeTotalGross, isFeeStrategy } = require('../../fees/serverFees');

// Realtime Database implementation of the movement repository port (see
// functions/movements/application/saveMovement.js).
//
// Every read uses the Admin SDK, as the server: the database rules lock
// every client out and bind none of these. Reads for the server's own checks never reach the caller
// (of the counterpart check's read only a yes or no does, of
// findMovementTimes only whether a movement lies before or after
// another). For the reads whose data does reach the caller the domain and
// the use cases decide what the caller gets: the web app's read of one
// movement (findMovement; domain/fullView.js), the central login's
// movement lists, single movements and the owners of associated movements
// (listMovements, readMovement, findMovementOwners;
// application/listMovements.js, application/getMovement.js), the
// associations of listed movements (loadMovementAssociations;
// domain/associatedMovementView.js). Deletes (deleteMovementIf)
// and the payment method an arrival's payer chooses
// (recordPaymentMethodIf) use the Admin SDK as well (domain/decideDelete.js,
// domain/arrivalPayment.js). Paths are fixed (PATHS), keys re-validated.
// So do the writes of movements (application/saveMovement.js): a new
// movement is pushed exactly as the domain prepared it (createMovement),
// an edit is a transaction on the movement node whose update function
// lets the use case decide again on the value the transaction sees and
// writes exactly the patch decided for it (updateMovementIf). The domain
// is the gate for all of them.

const PATHS = Object.freeze({ departure: 'departures', arrival: 'arrivals' });

function pathOf(type) {
  if (!Object.prototype.hasOwnProperty.call(PATHS, type)) {
    throw new TypeError(`Unknown movement type: ${JSON.stringify(type)}`);
  }
  return PATHS[type];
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

// Whether `ref` ({type, key}) names a movement a path may be built from: a
// known type and a key of push key characters.
const isMovementRef = ref => typeof ref.key === 'string' && MOVEMENT_KEY.test(ref.key)
  && Object.prototype.hasOwnProperty.call(PATHS, ref.type);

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

// `error` without the address `owner` in its message and stack (also
// URL-encoded), as '<owner>'; its other own properties (code) are kept
// unless they name the owner. The bounds of an owner query are the
// owner's order keys, and a failing read ends in the generic error log
// (api/http/errors.js): no address may reach it. An error that does not
// name the owner is passed on as it is.
function withoutOwner(error, owner) {
  const forms = [...new Set([owner, encodeURIComponent(owner)])];
  const scrub = text => forms.reduce((result, form) => result.split(form).join('<owner>'), String(text));
  const named = text => forms.some(form => String(text).includes(form));
  if (typeof error === 'string') {
    return scrub(error);
  }
  if (!(error instanceof Error)) {
    return error;
  }
  if (!named(error.message) && !named(error.stack)) {
    return error;
  }
  const scrubbed = new Error(scrub(error.message));
  Object.keys(error).forEach((field) => {
    const value = error[field];
    if (typeof value !== 'string' || !named(value)) {
      scrubbed[field] = value;
    }
  });
  scrubbed.name = error.name;
  scrubbed.stack = scrub(error.stack);
  return scrubbed;
}

// RTDB returns a query result as an object; entries ordered by negative
// timestamp (newest first), the order of the queries below.
const byNewest = (a, b) => (a[1].negativeTimestamp ?? 0) - (b[1].negativeTimestamp ?? 0);

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// Field names a movement write may hold: RTDB keys (not empty, at most 768
// UTF-8 bytes, none of . # $ / [ ] and no ASCII control characters), as
// domain/validateMovement.js checks them.
const INVALID_FIELD_CHARS = /[.#$[\]/\u0000-\u001f\u007f]/;
const MAX_FIELD_BYTES = 768;
const isFieldName = field => field !== '' && !INVALID_FIELD_CHARS.test(field)
  && Buffer.byteLength(field, 'utf8') <= MAX_FIELD_BYTES;

// Whether `value` may be written as it is: strings, booleans, finite
// numbers, null and objects (arrays) of them whose every key is a field
// name (isFieldName). So nothing is written outside
// the movement node and nothing is taken for a priority (.priority), a
// value (.value) or a server value (.sv). Throws a TypeError naming no
// value.
function assertWritable(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return;
  }
  if (typeof value !== 'object') {
    throw new TypeError('A movement holds a value the database does not store');
  }
  Object.keys(value).forEach(field => {
    if (!isFieldName(field)) {
      throw new TypeError('A movement holds an invalid field name');
    }
    assertWritable(value[field]);
  });
}

// RTDB update() of the top-level fields of `patch` over `stored`.
function mergePatch(stored, patch) {
  const merged = { ...stored };
  Object.keys(patch).forEach(field => {
    if (patch[field] === null) {
      delete merged[field];
    } else {
      setOwn(merged, field, patch[field]);
    }
  });
  return merged;
}

// One run of updateMovementIf's update function on `current`: the decision
// on it, the transaction's result (null on nothing: a no-op the server
// checks, the update runs again with the stored value if there is one;
// undefined aborts; else the merged movement), whether that result is a
// write and the error that aborted it. Never throws.
function updateAttempt(current, decide) {
  const abort = (decision, failure) => ({ decision, result: undefined, written: false, failure });
  let decision;
  try {
    decision = decide(current);
  } catch (error) {
    return abort(null, error);
  }
  if (decision === null || typeof decision !== 'object') {
    return abort(null, new TypeError('A movement update decision is an object'));
  }
  if (current === null) {
    return { decision, result: null, written: false, failure: null };
  }
  if (decision.ok !== true) {
    return abort(decision, null);
  }
  try {
    if (!isPlainObject(current) || !isPlainObject(decision.patch)) {
      throw new TypeError('A movement update needs a stored movement and a patch object');
    }
    assertWritable(decision.patch);
    const merged = mergePatch(current, decision.patch);
    if (Object.keys(merged).length === 0) {
      throw new TypeError('A movement update never removes the movement');
    }
    return { decision, result: merged, written: true, failure: null };
  } catch (error) {
    return abort(decision, error);
  }
}

// Without appUsers: refuses to resolve a caller of the central login
// rather than guessing how (the mode is the composition's to decide).
const NO_APP_USERS = Object.freeze({
  uidOf: async () => {
    throw new Error('createRtdbMovementRepository needs appUsers for a caller of the central login');
  },
});

/**
 * db:   () => Admin SDK database (every read and write);
 * appUsers: {uidOf(email)}, the app user of a central login caller's
 *       e-mail (api/appUser.js createAppUsers, made by the route modules
 *       for the composition's authMode); needed for such callers, without
 *       it their reads fail.
 */
function createRtdbMovementRepository({ db = getDatabase, appUsers = NO_APP_USERS } = {}) {
  return {
    /**
     * What decides how the actor may pay an arrival (domain/paymentOptions.js):
     * {invoiceRecipientNames, isHomeBase, serverComputesFees}: the invoice
     * recipients the actor's proven e-mail is listed for, whether the
     * aircraft is a club or home-base aircraft (/settings/aircrafts), and
     * whether a function computes the fees of written arrivals (a strategy
     * in /settings/landingFeesStrategy, as functions/fees reads it). An
     * address the actor never proved may be anybody's (an account
     * registered with a password through the public API key, the shared
     * guest account after a session set one), so it bills no recipient.
     * Nor does any address of the shared guest and kiosk sessions: a
     * session can set one and prove it with the shared account's own
     * token, and every later session of that account would then bill it.
     */
    async loadPaymentFacts(actor, arrival) {
      const database = db();
      const shared = actor.isGuest === true || actor.isKiosk === true || isSharedUid(actor.uid);
      const provenEmail = actor.emailVerified === true && !shared ? actor.email : null;
      const [invoiceRecipientNames, based, strategy] = await Promise.all([
        fetchUserInvoiceRecipients(database, provenEmail),
        readBasedAircraft(database),
        readValue(database, '/settings/landingFeesStrategy'),
      ]);
      const registration = arrival.immatriculation;
      const isHomeBase = typeof registration === 'string' && based.has(registration);
      const serverComputesFees = isFeeStrategy(strategy);
      return { invoiceRecipientNames, isHomeBase, serverComputesFees };
    },

    /**
     * The gross fee the server computes for `arrival` (functions/fees, as
     * the fee function and the completion of a card payment compute it,
     * read with the Admin SDK): undefined where no strategy is set, null
     * where it computes none, else francs. Rejects where the strategy
     * cannot be computed.
     */
    async expectedFeeTotalGross(arrival) {
      return expectedFeeTotalGross(arrival, db());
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

    /**
     * What decides which movements the actor may list (domain/readAccess.js):
     * {appUid, admin, onReadAccessList}. appUid: the actor's uid (Firebase,
     * or the e-mail key of an instance session); for a caller of the
     * central login the app user with the same verified e-mail
     * (appUsers), or null. admin: that user's /admins/<uid> entry.
     * onReadAccessList: whether the actor's e-mail is on the list of the
     * logins with read access (/settings/readAccess); whether it counts is
     * the domain's decision (domain/readAccess.js).
     */
    async loadReaderFacts(actor) {
      const database = db();
      const [appUid, onReadAccessList] = await Promise.all([
        actor.uid.startsWith(LOGIN_UID_PREFIX) ? appUsers.uidOf(actor.email) : actor.uid,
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
     * Movements of `type` with their negativeTimestamp in the period
     * [fromMs, toMs], newest first, at most `limit`, read with the Admin
     * SDK whoever created them: with `owner` null by the negativeTimestamp
     * index; else by the createdBy_orderKey index in the owner's range for
     * the period (domain/orderKey.js), which also holds the rows of other
     * addresses that begin with the owner's and '_': the caller
     * (application/listMovements.js) checks each row's createdBy. Resolves
     * with [[key, movement]]; a failing query rejects (an owner query's
     * error without the owner's address, withoutOwner).
     */
    async listMovements(type, { fromMs, toMs, owner, limit }) {
      const path = pathOf(type);
      const ref = db().ref(path);
      let answer;
      try {
        const query = owner
          ? ref.orderByChild('createdBy_orderKey').startAt(toOrderKey(owner, -toMs)).endAt(toOrderKey(owner, -fromMs))
          : ref.orderByChild('negativeTimestamp').startAt(-toMs).endAt(-fromMs);
        answer = (await query.limitToFirst(limit).once('value')).val();
      } catch (error) {
        throw owner ? withoutOwner(error, owner) : error;
      }
      const entries = answer && typeof answer === 'object' ? Object.entries(answer) : [];
      return entries.filter(([, movement]) => movement && typeof movement === 'object').sort(byNewest);
    },

    /**
     * The movement `type`/`key`, read with the Admin SDK whoever created
     * it (application/getMovement.js decides whether the caller gets it),
     * or null when there is none or what is stored is no movement; a
     * failing read rejects. Throws a TypeError for an invalid key or an
     * unknown type, before any read.
     */
    async readMovement(type, key) {
      assertMovementKey(key);
      const path = `${pathOf(type)}/${key}`;
      const movement = await readValue(db(), path);
      return movement !== null && typeof movement === 'object' ? movement : null;
    },

    /**
     * What functions/associatedMovements stored for each of the movements
     * `refs` ([{type, key}]) in /movementAssociations, read with the Admin
     * SDK (the node is locked for clients; the domain decides what of it
     * reaches the caller, domain/associatedMovementView.js). Per type one
     * query of the key range of the refs (at most ASSOCIATION_RANGE_LIMIT
     * entries); refs it did not return are read one by one, at most
     * READ_CONCURRENCY at once (as a rule only movements the trigger has
     * not handled yet). Resolves with a Map of refId -> stored value; a ref
     * with none stored, or whose read fails, is left out.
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
     * Who created each of the movements `refs` ([{type, key}]): reads only
     * their createdBy, with the Admin SDK whoever created them, at most
     * READ_CONCURRENCY at once (application/listMovements.js gives the
     * caller the key of an associated movement only where it is exactly
     * the caller's own). Resolves with a Map of refId
     * (domain/associatedMovementView.js) -> createdBy; a movement that does
     * not exist, has no address as createdBy or whose read fails is left
     * out (the API then reports it as not readable). Refs of an unknown
     * type or with a key that is no push key are never read.
     */
    async findMovementOwners(refs) {
      const owners = new Map();
      const database = db();
      await forEachBounded(refs.filter(isMovementRef), READ_CONCURRENCY, async (ref) => {
        const createdBy = await readValueOrUndefined(database, `${pathOf(ref.type)}/${ref.key}/createdBy`);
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

    // Records the payment method of an arrival in a transaction iff
    // decide(stored) allows it, with the Admin SDK (the domain is the gate;
    // no client writes the database). Only paymentMethod
    // changes, every other field stays as the attempt found it. Resolves with
    // the decision on the last value the transaction saw, and when it was
    // recorded also with the committed arrival. Null first and applyLocally
    // false as in deleteMovementIf.
    async recordPaymentMethodIf(key, decide) {
      assertMovementKey(key);
      let decision = null;
      const { committed, snapshot } = await db().ref(`arrivals/${key}`).transaction(current => {
        decision = decide(current);
        if (current === null) {
          return null;
        }
        // undefined aborts the transaction.
        return decision.ok ? { ...current, paymentMethod: decision.paymentMethod } : undefined;
      }, undefined, false);
      if (decision.ok && !committed) {
        throw new Error('Payment method was not committed');
      }
      return decision.ok ? { ...decision, arrival: snapshot.val() } : decision;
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

    /**
     * Pushes exactly `movement` (what the domain prepared) under a new key
     * of `type`'s node with the Admin SDK and resolves with the key. Throws
     * a TypeError, before any reference, for an unknown type and for a
     * movement that is no non-empty object or holds a value the database
     * would not store as given (assertWritable).
     */
    async createMovement(type, movement) {
      const path = pathOf(type);
      if (!isPlainObject(movement) || Object.keys(movement).length === 0) {
        throw new TypeError('A movement is a non-empty object');
      }
      assertWritable(movement);
      const ref = db().ref(path).push();
      await ref.set(movement);
      return ref.key;
    },

    /**
     * Updates the movement `type`/`key` in a transaction iff decide(stored)
     * allows it, with the Admin SDK (the domain is the gate). decide gets
     * every value the transaction sees and returns {ok: true, patch} or a
     * refusal; on {ok: true} the transaction writes the value it saw merged
     * with the patch as RTDB update() would (a field of the patch replaces
     * the stored one, null removes it; no other field changes), on a
     * refusal it aborts. Never creates a movement: on nothing (null) it
     * writes nothing, whatever the decision says. Resolves with the
     * decision on the last value the transaction saw; rejects when an
     * allowed update was not written ('Movement update was not committed',
     * without data), and with the error of decide or of the patch check,
     * which abort the attempt (the SDK does not catch an exception of an
     * update run again on a server answer). Null first and applyLocally
     * false as in deleteMovementIf. Throws a TypeError for an invalid key
     * or an unknown type, before any reference.
     */
    async updateMovementIf(type, key, decide) {
      assertMovementKey(key);
      const path = `${pathOf(type)}/${key}`;
      let attempt = null;
      const { committed } = await db().ref(path).transaction(current => {
        attempt = updateAttempt(current, decide);
        return attempt.result;
      }, undefined, false);
      if (attempt.failure) {
        throw attempt.failure;
      }
      if (attempt.decision.ok === true && !(attempt.written && committed)) {
        throw new Error('Movement update was not committed');
      }
      return attempt.decision;
    },
  };
}

module.exports = { createRtdbMovementRepository };
