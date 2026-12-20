'use strict';

// Test helper (specs and test/rules only, never required by deployed code):
// the readers and the stored movements of the central login's movement API
// reads (GET /app/movements, application/listMovements.js; GET
// /app/movements/<type>/<key> for tokens of the central login,
// application/getMovement.js), for the use case specs and the emulator
// run of test/rules/movementApiReadCases.rules.js (the real adapter).
//
// The expectations are written out (from the access matrix of the
// database rules as the API applied them while it read as the caller,
// until PR I3b-2), not computed by the domain; since PR I3c the rules lock
// every client out and this table is the definition:
//   ALL      every movement of the period (others without personal data)
//   OWN      the movements whose createdBy is exactly the caller's address
//   NONE     nothing, without a list read
//   REFUSED  403 shared-session, without any read
// Each reader has [scope without mine, scope with mine=true] per access
// ('personal': loginForm 'email', 'shared': any other).

const { ACTORS, factsFor, consistentAt, anonymizedMovement } = require('../../domain/testing/readCases');
const { toOrderKey } = require('../../domain/orderKey');

const ALL = 'all';
const OWN = 'own';
const NONE = 'none';
const REFUSED = 'refused';

const FROM_ISO = '2026-11-20T00:00:00.000Z';
const TO_ISO = '2026-11-20T23:59:59.999Z';
const FROM = Date.parse(FROM_ISO);
const TO = Date.parse(TO_ISO);

const ORDER_KEY_BASE = 9999999999999;

const PILOT = ACTORS.pilot.email;
const PILOT_UPPER = ACTORS.pilotOtherCase.email;
const OTHER = ACTORS.otherPilot.email;
const READER = ACTORS.reader.email;
const ADMIN = ACTORS.admin.email;
const STALE = ACTORS.staleAdmin.email;
const UNVERIFIED = ACTORS.unverifiedReader.email;
const LONG = ACTORS.longEmail.email;

// An address that begins with the pilot's address and '_' and digits: its
// order keys sort into the range of the pilot's own query for the period
// (the first ten digits of the period's middle, then '_'), so the owner
// query of the pilot returns its movements too.
const PREFIX = `${PILOT}_${String(ORDER_KEY_BASE - Math.round((FROM + TO) / 2)).slice(0, 10)}`;

// [type, key, dateTime, createdBy]; createdBy null: none stored (a guest's
// or a static login's), 'anonymized': anonymized by the server.
const ROWS = Object.freeze([
  ['departure', 'pDep', '2026-11-20T10:00:00.000Z', PILOT],
  ['arrival', 'pArr', '2026-11-20T11:00:00.000Z', PILOT],
  ['arrival', 'pArr2', '2026-11-20T11:30:00.000Z', PILOT],
  ['departure', 'upperDep', '2026-11-20T12:00:00.000Z', PILOT_UPPER],
  ['arrival', 'prefixArr', '2026-11-20T12:30:00.000Z', PREFIX],
  ['departure', 'oDep', '2026-11-20T13:00:00.000Z', OTHER],
  ['arrival', 'rArr', '2026-11-20T13:30:00.000Z', READER],
  ['departure', 'aDep', '2026-11-20T14:00:00.000Z', ADMIN],
  ['arrival', 'sArr', '2026-11-20T14:30:00.000Z', STALE],
  ['departure', 'uDep', '2026-11-20T15:00:00.000Z', UNVERIFIED],
  ['arrival', 'longArr', '2026-11-20T15:30:00.000Z', LONG],
  ['departure', 'nDep', '2026-11-20T16:00:00.000Z', null],
  ['arrival', 'anonArr', '2026-11-20T16:30:00.000Z', 'anonymized'],
  // Outside the period
  ['departure', 'pOld', '2026-11-19T09:00:00.000Z', PILOT],
  ['arrival', 'oNext', '2026-11-21T09:00:00.000Z', OTHER],
]);

// As functions/associatedMovements stores them (by node and key): own ->
// prefix-sharing, own -> case variant, own -> own outside the period,
// case variant -> own, prefix-sharing -> own, foreign -> own, own ->
// foreign outside the period, ... -> a movement that is gone, none.
const ASSOCIATIONS = Object.freeze({
  departures: {
    pDep: { type: 'arrival', key: 'prefixArr' },
    upperDep: { type: 'arrival', key: 'pArr' },
    oDep: { type: 'arrival', key: 'pArr' },
    aDep: { type: 'arrival', key: 'gone' },
    uDep: { type: 'departure', key: 'oDep' },
    nDep: { type: 'arrival', key: 'pArr2' },
  },
  arrivals: {
    pArr: { type: 'departure', key: 'upperDep' },
    pArr2: { type: 'departure', key: 'pOld' },
    prefixArr: { type: 'departure', key: 'pDep' },
    rArr: { type: 'arrival', key: 'oNext' },
    sArr: { type: 'none' },
    longArr: { type: 'departure', key: 'pDep' },
  },
});

const PATHS = Object.freeze({ departure: 'departures', arrival: 'arrivals' });

const ACCEPTED_AT = '2026-01-05T08:00:00.000Z';

function storedRow(type, policy, dateTime, createdBy) {
  if (createdBy === 'anonymized') {
    return { ...anonymizedMovement(type, policy), dateTime, negativeTimestamp: -Date.parse(dateTime) };
  }
  return consistentAt(type, policy, dateTime, createdBy || undefined, {
    privacyPolicyAcceptedAt: ACCEPTED_AT, remarks: 'Notiz-7Q3',
  });
}

/** {departures: {key: movement}, arrivals: {...}} as stored. */
function storedMovements(policy) {
  const stored = { departures: {}, arrivals: {} };
  ROWS.forEach(([type, key, dateTime, createdBy]) => {
    stored[PATHS[type]][key] = storedRow(type, policy, dateTime, createdBy);
  });
  return stored;
}

const inPeriod = dateTime => Date.parse(dateTime) >= FROM && Date.parse(dateTime) <= TO;

// The scopes of the Firebase readers of readCases.js (their facts:
// readCases.factsFor), [without mine, with mine].
const API_SCOPES = Object.freeze({
  personal: {
    pilot: [OWN, OWN],
    otherPilot: [OWN, OWN],
    guest: [REFUSED, REFUSED],
    kiosk: [REFUSED, REFUSED],
    admin: [ALL, OWN],
    adminWithoutEmail: [ALL, NONE],
    staleAdmin: [OWN, OWN],
    userWithoutEmail: [NONE, NONE],
    longEmail: [OWN, OWN],
    // Nothing of it can be stored (createdBy holds at most 254 characters).
    tooLongEmail: [OWN, OWN],
    reader: [ALL, OWN],
    // An unverified address owns nothing where logins are personal.
    unverifiedReader: [NONE, NONE],
    pilotOtherCase: [OWN, OWN],
    unverifiedPilot: [NONE, NONE],
  },
  shared: {
    pilot: [ALL, OWN],
    otherPilot: [ALL, OWN],
    guest: [REFUSED, REFUSED],
    kiosk: [REFUSED, REFUSED],
    admin: [ALL, OWN],
    adminWithoutEmail: [ALL, NONE],
    staleAdmin: [ALL, OWN],
    userWithoutEmail: [ALL, NONE],
    longEmail: [ALL, OWN],
    tooLongEmail: [ALL, OWN],
    reader: [ALL, OWN],
    unverifiedReader: [ALL, OWN],
    pilotOtherCase: [ALL, OWN],
    unverifiedPilot: [ALL, OWN],
  },
});

// The app's Firebase users by e-mail, as Firebase Auth finds them (the
// lookup of the central login's callers, api/appUser.js): the address
// compares without letter case.
const APP_USERS = Object.freeze({
  [PILOT]: { uid: ACTORS.pilot.uid, emailVerified: true },
  [OTHER]: { uid: ACTORS.otherPilot.uid, emailVerified: true },
  [ADMIN]: { uid: ACTORS.admin.uid, emailVerified: true },
  [STALE]: { uid: ACTORS.staleAdmin.uid, emailVerified: true },
  [READER]: { uid: ACTORS.reader.uid, emailVerified: true },
  // Listed, but its app user never proved the address
  [UNVERIFIED]: { uid: ACTORS.unverifiedReader.uid, emailVerified: false },
  // The admin's app user under an address it never proved
  'unverified-admin@example.com': { uid: ACTORS.adminWithoutEmail.uid, emailVerified: false },
});

const loginActor = (sub, email) => Object.freeze({
  uid: `login:${sub}`,
  email,
  emailVerified: true,
  isAdmin: false,
  isGuest: false,
  isKiosk: false,
  scopes: Object.freeze(['movements:read']),
});

// Callers of the central login (appAuth.loginActor: the address is always
// proven). facts: what loadReaderFacts gives with the seeds of readCases.js
// (ADMIN_SEED, READ_ACCESS_SEED) and APP_USERS.
const CENTRAL_READERS = Object.freeze([
  {
    name: 'central pilot',
    actor: loginActor('sub-pilot', PILOT),
    facts: { appUid: ACTORS.pilot.uid, admin: false, onReadAccessList: false },
    scopes: { personal: [OWN, OWN], shared: [ALL, OWN] },
  },
  {
    name: 'central admin (app user in /admins)',
    actor: loginActor('sub-admin', ADMIN),
    facts: { appUid: ACTORS.admin.uid, admin: true, onReadAccessList: false },
    scopes: { personal: [ALL, OWN], shared: [ALL, OWN] },
  },
  {
    name: 'central stale admin',
    actor: loginActor('sub-stale', STALE),
    facts: { appUid: ACTORS.staleAdmin.uid, admin: false, onReadAccessList: false },
    scopes: { personal: [OWN, OWN], shared: [ALL, OWN] },
  },
  {
    name: 'central caller whose admin app user is unverified',
    actor: loginActor('sub-unverified-admin', 'unverified-admin@example.com'),
    facts: { appUid: null, admin: false, onReadAccessList: false },
    scopes: { personal: [OWN, OWN], shared: [ALL, OWN] },
  },
  {
    name: 'central caller with read access',
    actor: loginActor('sub-reader', READER),
    facts: { appUid: ACTORS.reader.uid, admin: false, onReadAccessList: true },
    scopes: { personal: [ALL, OWN], shared: [ALL, OWN] },
  },
  {
    // The central login proves the listed address its app user never did.
    name: 'central caller with read access, app user unverified',
    actor: loginActor('sub-listed', UNVERIFIED),
    facts: { appUid: null, admin: false, onReadAccessList: true },
    scopes: { personal: [ALL, OWN], shared: [ALL, OWN] },
  },
  {
    name: 'central caller with the pilot\'s address in capitals',
    actor: loginActor('sub-upper', PILOT_UPPER),
    facts: { appUid: ACTORS.pilot.uid, admin: false, onReadAccessList: false },
    scopes: { personal: [OWN, OWN], shared: [ALL, OWN] },
  },
  {
    name: 'central caller with the prefix-sharing address',
    actor: loginActor('sub-prefix', PREFIX),
    facts: { appUid: null, admin: false, onReadAccessList: false },
    scopes: { personal: [OWN, OWN], shared: [ALL, OWN] },
  },
  {
    name: 'central caller without an app user',
    actor: loginActor('sub-nobody', 'nobody@example.com'),
    facts: { appUid: null, admin: false, onReadAccessList: false },
    scopes: { personal: [OWN, OWN], shared: [ALL, OWN] },
  },
]);

const accessOf = policy => (policy.personalAccess ? 'personal' : 'shared');

const refIdOf = (type, key) => `${type}/${key}`;

/**
 * A repository of the use cases' read port that answers every read with
 * everything stored, as the Admin SDK does: listMovements gives every row
 * of the type, whatever the owner and the period (newest first, at most
 * `limit`), readMovement any movement, findMovementOwners the createdBy of
 * every movement asked for. `calls` logs [method, ...args] of each call.
 */
function everythingRepository(policy, facts, { based = [] } = {}) {
  const stored = storedMovements(policy);
  const calls = [];
  const log = (method, args) => calls.push([method, ...args]);
  const associations = new Map();
  Object.entries(PATHS).forEach(([type, node]) => {
    Object.entries(ASSOCIATIONS[node]).forEach(([key, value]) => associations.set(refIdOf(type, key), value));
  });
  const movementOf = ref => (typeof ref.type === 'string' && Object.prototype.hasOwnProperty.call(PATHS, ref.type)
    ? stored[PATHS[ref.type]][ref.key] : undefined);
  const repository = {
    async loadReaderFacts(...args) {
      log('loadReaderFacts', args);
      return facts;
    },
    async listMovements(...args) {
      log('listMovements', args);
      const [type, { limit }] = args;
      return Object.entries(stored[PATHS[type]])
        .sort(([, a], [, b]) => a.negativeTimestamp - b.negativeTimestamp)
        .slice(0, limit);
    },
    async readMovement(...args) {
      log('readMovement', args);
      const [type, key] = args;
      return movementOf({ type, key }) || null;
    },
    async loadMovementAssociations(...args) {
      log('loadMovementAssociations', args);
      const found = new Map();
      args[0].forEach(ref => {
        if (associations.has(refIdOf(ref.type, ref.key))) {
          found.set(refIdOf(ref.type, ref.key), associations.get(refIdOf(ref.type, ref.key)));
        }
      });
      return found;
    },
    async findMovementOwners(...args) {
      log('findMovementOwners', args);
      const owners = new Map();
      args[0].forEach(ref => {
        const movement = movementOf(ref);
        if (movement && typeof movement.createdBy === 'string' && movement.createdBy !== '') {
          owners.set(refIdOf(ref.type, ref.key), movement.createdBy);
        }
      });
      return owners;
    },
    async findMovementTimes(...args) {
      log('findMovementTimes', args);
      const times = new Map();
      args[0].forEach(ref => {
        const movement = movementOf(ref);
        if (movement) {
          times.set(refIdOf(ref.type, ref.key), -movement.negativeTimestamp);
        }
      });
      return times;
    },
    async loadBasedAircraft(...args) {
      log('loadBasedAircraft', args);
      return new Set(based);
    },
  };
  return { repository, calls, stored };
}

/**
 * Every reader: the Firebase readers of readCases.js (facts by factsFor)
 * and the central login's, as {name, actor, facts, scope: [without mine,
 * with mine]} for the policy.
 */
function apiReaders(policy) {
  const access = accessOf(policy);
  return [
    ...Object.entries(ACTORS).map(([name, actor]) => ({
      name, actor, facts: factsFor(actor), scope: API_SCOPES[access][name], central: false,
    })),
    ...CENTRAL_READERS.map(({ name, actor, facts, scopes }) => ({
      name, actor, facts, scope: scopes[access], central: true,
    })),
  ];
}

/**
 * The keys ('type/key') of the rows of the period a reader with `scope`
 * gets, sorted: ALL every row, OWN those created by exactly `email`.
 */
function expectedListKeys(scope, email) {
  return ROWS
    .filter(([, , dateTime, createdBy]) => inPeriod(dateTime)
      && (scope === ALL || (scope === OWN && createdBy === email)))
    .map(([type, key]) => `${type}/${key}`)
    .sort();
}

/** Who created the stored row 'type/key' (undefined: none or no row). */
function createdByOf(type, key) {
  const row = ROWS.find(([rowType, rowKey]) => rowType === type && rowKey === key);
  return row && row[3] !== 'anonymized' && row[3] !== null ? row[3] : undefined;
}

module.exports = {
  ALL,
  OWN,
  NONE,
  REFUSED,
  FROM_ISO,
  TO_ISO,
  FROM,
  TO,
  PATHS,
  PILOT,
  PILOT_UPPER,
  PREFIX,
  ROWS,
  ASSOCIATIONS,
  API_SCOPES,
  APP_USERS,
  CENTRAL_READERS,
  storedMovements,
  apiReaders,
  expectedListKeys,
  createdByOf,
  accessOf,
  everythingRepository,
};
