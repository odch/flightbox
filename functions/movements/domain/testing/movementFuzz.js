'use strict';

// Test helper: seeded fuzz inputs for movement writes. Pure: the same seed
// and policy give the same cases. No Math.random. Since PR I3c the domain
// is the only gate before the Admin SDK writes a movement; the cases run
// through the domain (movementFuzz.spec.js) and through the API with the
// real adapter on the emulator (test/rules/movementApiWriteCases.rules.js).
//
// From a valid movement of each type, each case mutates one to three fields
// (or, for an update, writes a patch of one to three fields) with values a
// careless or hostile client could send: wrong types, empty, blank, long,
// unicode and control-character strings, numbers as strings, floats,
// negatives, zero, huge numbers, null for required fields, unknown and
// prototype-like keys, and fields of the other movement type. Creates and
// updates, by the owner and by an admin (fuzzCases).
//
// accessFuzzCases varies who writes and what is stored instead: every
// actor of the case table, the impostors and generated ones (empty, long,
// case-variant or unverified addresses, guest and kiosk with an address,
// signed out), creates, updates and deletes, lock settings around the
// lock threshold (also malformed ones), and stored movements with
// different owners (the actor's, another, none, empty, numeric) and a
// negativeTimestamp that may not match their dateTime.

const {
  ACTORS,
  IMPOSTORS,
  DATE_TIME,
  LOCK_DATE,
  LOCK_DATE_ISO,
  AT_THRESHOLD,
  BEFORE_LOCK,
  CUSTOMS_BASE_URL,
  departureInput,
  arrivalInput,
  stored,
} = require('./movementCases');
const { movementFieldNames } = require('../validateMovement');
const { toOrderKey } = require('../orderKey');

// mulberry32: a small 32-bit PRNG, enough to spread the choices.
function createRandom(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: max => Math.floor(next() * max),
    pick: list => list[Math.floor(next() * list.length)],
  };
}

// A seed from a text (the variant name), so each variant gets its own cases.
function seedOf(text, base) {
  let hash = base >>> 0;
  for (const char of text) {
    hash = Math.imul(hash ^ char.codePointAt(0), 16777619) >>> 0;
  }
  return hash;
}

const LENGTHS = [19, 20, 21, 29, 30, 31, 49, 50, 51, 99, 100, 101, 199, 200, 201, 253, 254, 255, 319, 320, 321,
  499, 500, 501, 511, 512, 513, 1999, 2000, 2001, 5000];

const STRINGS = [
  '', ' ', '   ', '\t', '\n', 'x', 'X Y', '0', '1', '-1', '1e3', '0x10', 'NaN', 'true', 'null', 'undefined',
  'ä', 'Zürich', '\u{1F6E9}', '\u{1F6E9}'.repeat(10), '\u{1F6E9}'.repeat(11), 'a\u0301', '\u200b', '\u202eabc',
  '\u0000', 'a\u0000b', '\u0007', 'a\nb', '\r\n', '\u2028', '\uFEFF', '<script>alert(1)</script>',
  "'; DROP TABLE x; --", '../../etc', '${x}', '{{x}}', 'circuits', 'CIRCUITS', 'manual', 'registry', 'yes', 'no',
  '2026-06-16T10:00:00.000Z', '2026-06-16T10:00:00Z', '2026-02-30T10:00:00.000Z', '9999-12-31T23:59:59.999Z',
  '0000-01-01T00:00:00.000Z', '2026-06-16T24:00:00.000Z', '2026-06-16T10:00:00.000Z\n', ' 2026-06-16T10:00:00.000Z',
  '01:30', '1:30', '99:99', '00:00', '٠١:٣٠', '01:30\n',
  'pilot@example.com', 'PILOT@EXAMPLE.COM', 'pilot@example', 'pilot@example.swiss', 'a@b.co', '@example.com',
  'pilot@exa mple.com', 'pilot@example.com\n', 'other@example.com',
  'https://customs.example.com/forms/1', 'javascript:alert(1)',
];

const NUMBERS = [0, -0.0001, 0.0001, 0.5, -0.5, 1, -1, 2, 3, 7.25, 10, 100, 1000, 5700, 1e6, 1e15, 2 ** 53, 2 ** 53 + 2,
  1e21, 1e308, -1e308, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER, 5e-324, -1781604000000, 1781604000000];

const OTHERS = [true, false, {}, [], ['x'], [1, 2], { a: 1 }, { value: 'x' }, { method: 'cash' }, { '': 1 },
  { nested: { deep: { deeper: 'x' } } }];

const PROTO_KEYS = ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'isPrototypeOf',
  '__defineGetter__', 'toJSON'];

const UNKNOWN_KEYS = ['foo', 'Remarks', 'mtow ', 'createdby', 'paymentStatus', 'status', 'fee', 'x'.repeat(100),
  'ä', '\u{1F6E9}', '0', '-1'];

// Keys the database does not take (paths, reserved characters, control
// characters, empty, over 768 UTF-8 bytes).
const INVALID_KEYS = ['a/b', 'paymentMethod/status', '$x', '.priority', '.value', 'a.b', '#', '[0]', '', 'a\u0007b',
  'x'.repeat(769)];

function stringValue(random) {
  const choice = random.int(3);
  if (choice === 0) {
    return random.pick(['x', 'ä', '\u{1F6E9}', ' ', 'a@b.ch']).repeat(random.pick(LENGTHS));
  }
  if (choice === 1) {
    return 'x'.repeat(random.pick(LENGTHS) - 12) + '@example.com';
  }
  return random.pick(STRINGS);
}

function anyValue(random, policy) {
  switch (random.int(6)) {
    case 0:
    case 1:
      return stringValue(random);
    case 2:
      return random.pick(NUMBERS);
    case 3:
      return random.pick(OTHERS);
    case 4:
      return null;
    default:
      // A value another field of this project accepts.
      return random.pick([
        ...policy.runways, ...policy.departureRoutes, ...policy.arrivalRoutes, ...policy.flightTypes,
        ...policy.aircraftCategories, policy.icao, policy.icao.toLowerCase(),
      ]);
  }
}

const OTHER_TYPE = { departure: 'arrival', arrival: 'departure' };

function fieldToMutate(random, type) {
  const roll = random.int(20);
  if (roll === 0) {
    return random.pick(PROTO_KEYS);
  }
  if (roll === 1) {
    return random.pick(random.int(2) === 0 ? UNKNOWN_KEYS : INVALID_KEYS);
  }
  if (roll === 2) {
    return random.pick(movementFieldNames(OTHER_TYPE[type]));
  }
  if (roll === 3) {
    return random.pick(['negativeTimestamp', 'createdBy', 'createdBy_orderKey']);
  }
  return random.pick(movementFieldNames(type));
}

function paymentMethodValue(random) {
  return random.pick([
    { method: 'cash' }, { method: 'invoice', invoiceRecipientName: stringValue(random) },
    { method: random.pick(['card', 'checkout', 'bitcoin', '', 1, null]) },
    { method: 'checkout', status: random.pick(['pending', 'completed', 'failed', 1]) },
    { invoiceRecipientName: 'x' }, {}, 'cash', 5, ['cash'],
  ]);
}

// Sets `key` as an own data property, also "__proto__" (as JSON.parse does).
function setOwn(object, key, value) {
  Object.defineProperty(object, key, { value, writable: true, enumerable: true, configurable: true });
}

function mutations(random, type, policy) {
  const count = 1 + random.int(3);
  const result = [];
  for (let i = 0; i < count; i++) {
    const field = fieldToMutate(random, type);
    const value = field === 'paymentMethod' && random.int(2) === 0
      ? paymentMethodValue(random)
      : anyValue(random, policy);
    result.push([field, value]);
  }
  return result;
}

const inputFor = (type, policy) => (type === 'departure' ? departureInput(policy) : arrivalInput(policy));

const ACTOR_NAMES = ['pilot', 'admin'];

/**
 * `count` cases per movement type for a policy, deterministic for `seed`:
 * creates and updates by the owner (pilot) and an admin, in turn.
 * Case shape as in movementCases.js, without `expected`.
 */
function fuzzCases(policy, { seed, count }) {
  const random = createRandom(seed);
  const cases = [];
  ['departure', 'arrival'].forEach(type => {
    for (let i = 0; i < count; i++) {
      const op = i % 2 === 0 ? 'create' : 'update';
      const actorName = ACTOR_NAMES[Math.floor(i / 2) % 2];
      const changes = mutations(random, type, policy);
      const input = op === 'create' ? inputFor(type, policy) : {};
      changes.forEach(([field, value]) => setOwn(input, field, value));
      const existing = op === 'update'
        ? stored(type, policy, { createdBy: ACTORS.pilot.email, ...(random.int(4) === 0
          ? { paymentMethod: type === 'arrival' ? { method: 'cash' } : undefined }
          : {}) })
        : null;
      cases.push({
        name: `${type}: fuzz ${i} ${op} by ${actorName}: ${changes.map(([field, value]) =>
          `${field}=${describe(value)}`).join(', ')}`,
        type,
        op,
        actor: ACTORS[actorName],
        existing,
        input,
        settings: {},
        customsBaseUrl: random.int(4) === 0 ? 'https://customs.example.com/' : undefined,
      });
    }
  });
  return cases;
}

// Actors beyond the case table's. None is an admin (/admins holds only the
// table's ADMIN_SEED), so isAdmin is false for all.
const GENERATED_ACTORS = Object.freeze([
  { uid: 'fuzz-empty-uid', email: '', emailVerified: true, isAdmin: false },
  { uid: 'fuzz-empty-unverified-uid', email: '', emailVerified: false, isAdmin: false },
  { uid: 'fuzz-long-uid', email: `${'b'.repeat(242)}@example.com`, emailVerified: true, isAdmin: false },
  { uid: 'fuzz-too-long-uid', email: `${'b'.repeat(250)}@example.com`, emailVerified: true, isAdmin: false },
  { uid: 'fuzz-case-uid', email: 'PILOT@example.com', emailVerified: true, isAdmin: false },
  { uid: 'fuzz-unverified-uid', email: 'other@example.com', emailVerified: false, isAdmin: false },
  { uid: 'fuzz-unflagged-uid', email: 'pilot@example.com', isAdmin: false },
  { uid: 'guest', email: 'pilot@example.com', emailVerified: true, isAdmin: false },
  { uid: 'guest', email: '', emailVerified: true, isAdmin: false },
  { uid: 'kiosk', email: 'kiosk@example.com', emailVerified: true, isAdmin: false },
  { uid: 'kiosk', email: 'pilot@example.com', emailVerified: false, isAdmin: false },
]);

const ACCESS_ACTORS = Object.freeze([...Object.values(ACTORS), ...Object.values(IMPOSTORS), ...GENERATED_ACTORS, null]);

// Stored owners besides the actor's own address (undefined: none).
const OWNERS = Object.freeze([ACTORS.pilot.email, ACTORS.otherPilot.email, undefined, '', 5, 'PILOT@example.com']);

const JUST_AFTER = new Date(Date.parse(AT_THRESHOLD) + 1).toISOString();
const JUST_BEFORE = new Date(Date.parse(AT_THRESHOLD) - 1).toISOString();
const VALID_TIMES = Object.freeze([DATE_TIME, BEFORE_LOCK, AT_THRESHOLD, JUST_AFTER, JUST_BEFORE,
  new Date(LOCK_DATE).toISOString()]);
const TIMES = Object.freeze([...VALID_TIMES, 'garbage']);

// /settings as a case gives it: none, the numeric lock, the ISO lock (alone,
// with the numeric one, later than it) and malformed ones.
const LOCK_SETTINGS = Object.freeze([
  {}, { lockDate: LOCK_DATE }, { lockDate: LOCK_DATE, lockDateIso: LOCK_DATE_ISO }, { lockDateIso: LOCK_DATE_ISO },
  { lockDate: '2026-05-31' }, { lockDate: LOCK_DATE, lockDateIso: 5 },
  { lockDate: LOCK_DATE, lockDateIso: '2027-01-01T00:00:00.000Z' },
]);

// A movement as the database holds it: owned by `owner`, at `dateTime`,
// with a negativeTimestamp that matches it or (one in four) another time.
function storedForAccess(random, type, policy, owner) {
  const movement = stored(type, policy, typeof owner === 'string' ? { createdBy: owner } : {});
  if (typeof owner === 'number') {
    movement.createdBy = owner;
  }
  const dateTime = random.pick(TIMES);
  const instant = Date.parse(dateTime);
  movement.dateTime = dateTime;
  movement.negativeTimestamp = Number.isFinite(instant) && random.int(4) > 0
    ? -instant
    : -Date.parse(random.pick(VALID_TIMES));
  if (typeof owner === 'string') {
    movement.createdBy_orderKey = toOrderKey(owner, movement.negativeTimestamp);
  }
  return movement;
}

function accessChange(random, type, policy) {
  switch (random.int(5)) {
    case 0:
      return [['dateTime', random.pick(TIMES)]];
    case 1:
      return [['createdBy', random.pick([...OWNERS.filter(owner => owner !== undefined), null])]];
    case 2:
      return mutations(random, type, policy);
    default:
      return [['remarks', 'edited']];
  }
}

const actorLabel = actor => (actor === null ? 'signed out'
  : `${actor.uid} <${actor.email === undefined ? '-' : describe(actor.email)}>`
    + `${actor.emailVerified === true ? ' verified' : ''}`);

/**
 * `count` cases for a policy, deterministic for `seed`, of either movement
 * type: a create (one in four), an update (two) or a delete (one) by any
 * actor of ACCESS_ACTORS, under a lock setting of LOCK_SETTINGS, of a
 * stored movement owned by the actor's own address or one of OWNERS.
 * Case shape as in movementCases.js, without `expected`.
 */
function accessFuzzCases(policy, { seed, count }) {
  const random = createRandom(seed);
  const cases = [];
  for (let i = 0; i < count; i++) {
    const type = random.pick(['departure', 'arrival']);
    const op = random.pick(['create', 'update', 'update', 'delete']);
    const actor = random.pick(ACCESS_ACTORS);
    const ownAddress = actor !== null && typeof actor.email === 'string' ? [actor.email] : [];
    const owner = random.pick([...ownAddress, ...ownAddress, ...OWNERS]);
    const existing = op === 'create' ? null : storedForAccess(random, type, policy, owner);
    let input;
    if (op !== 'delete') {
      input = op === 'create' ? inputFor(type, policy) : {};
      const changes = op === 'create' && random.int(2) === 0 ? [] : accessChange(random, type, policy);
      if (op === 'create' && random.int(2) === 0) {
        changes.push(['dateTime', random.pick(TIMES)]);
      }
      changes.forEach(([field, value]) => setOwn(input, field, value));
    }
    const settings = random.pick(LOCK_SETTINGS);
    cases.push({
      name: `${type}: access fuzz ${i} ${op} by ${actorLabel(actor)}`
        + `${existing ? ` of ${describe(existing.createdBy)} at ${existing.dateTime}` : ''}`
        + ` with ${JSON.stringify(settings)}${input ? `: ${Object.entries(input).filter(([field]) =>
          op !== 'create' || field === 'dateTime').map(([field, value]) => `${field}=${describe(value)}`).join(', ')}`
          : ''}`,
      type,
      op,
      actor,
      existing,
      input,
      settings,
      customsBaseUrl: random.int(4) === 0 ? CUSTOMS_BASE_URL : undefined,
    });
  }
  return cases;
}

// A short, printable description of a value for case names.
function describe(value) {
  const text = JSON.stringify(value);
  if (text === undefined) {
    return String(value);
  }
  const escaped = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b\u202e\ufeff]/g,
    char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return escaped.length > 40 ? `${escaped.slice(0, 30)}…(${text.length})` : escaped;
}

/** The case as JSON that can be pasted into a case table. */
function caseSource(testCase) {
  return JSON.stringify({
    type: testCase.type,
    op: testCase.op,
    actor: testCase.actor && testCase.actor.uid,
    existing: testCase.existing,
    input: testCase.input,
    settings: testCase.settings,
    customsBaseUrl: testCase.customsBaseUrl,
  });
}

module.exports = {
  createRandom, seedOf, fuzzCases, accessFuzzCases, GENERATED_ACTORS, PROTO_KEYS, describe, caseSource,
};
