const through = require('gulp-through');
const aircraftCategoriesData = require('../src/util/aircraftCategoriesData');
const { EMAIL_KEY_REPLACEMENTS } = require('../functions/settings/domain/emailKey');

const processors = {
  "runway": processRunway,
  "departureRoute": processDepartureRoute,
  "arrivalRoute": processArrivalRoute,
  "flightType": processFlightType,
  "aircraftCategory": processAircraftCategory
};

// Personal-access projects (email/passkey + guest/kiosk login,
// `loginForm === 'email'`) scope movement writes to their owner. Shared-access
// projects (e.g. lspv) keep the permissive lockDate-only rule. The
// `{movementOwnership}` token in the movement `.write` rule is replaced with
// this suffix so the lockDate expression itself stays verbatim in the template.
const IS_ADMIN = "root.child('admins/' + auth.uid).val() === true";

const IS_GUEST_OR_KIOSK = "(auth.uid === 'guest' || auth.uid === 'kiosk')";

// A pilot (email/passkey) may only create/edit/delete movements they own
// (createdBy === their verified email). Guest/kiosk sessions have no email;
// they may create ownerless movements and edit those ownerless movements
// (e.g. to set a payment method right after creating), but never touch an
// owned movement.
//
// Where logins are personal, only a verified address owns movements, for
// reads and writes: any account can carry an address it never proved (one
// registered with a password through the public API key, or the shared guest
// account after its session set one), and such an address may be another
// pilot's. Must mirror the movement API (functions/movements/domain
// checkWriteAccess.js, listScope.js and fullView.js).
const IS_VERIFIED_OWNER = "auth.token.email_verified === true";

const MOVEMENT_OWNERSHIP = [
  "(" + IS_VERIFIED_OWNER + " && !data.exists() && newData.child('createdBy').exists() && newData.child('createdBy').val() === auth.token.email)",
  "(!data.exists() && " + IS_GUEST_OR_KIOSK + " && !newData.child('createdBy').exists())",
  "(" + IS_VERIFIED_OWNER + " && data.exists() && newData.exists() && data.child('createdBy').exists() && data.child('createdBy').val() === auth.token.email && newData.child('createdBy').val() === auth.token.email)",
  "(data.exists() && newData.exists() && " + IS_GUEST_OR_KIOSK + " && !data.child('createdBy').exists() && !newData.child('createdBy').exists())",
  "(" + IS_VERIFIED_OWNER + " && data.exists() && !newData.exists() && data.child('createdBy').exists() && data.child('createdBy').val() === auth.token.email)"
].join(" || ");

function processMovementOwnership(config) {
  if (config.loginForm !== 'email') {
    return "";
  }
  return " && (" + IS_ADMIN + " || " + MOVEMENT_OWNERSHIP + ")";
}

// Movement lock. A movement is locked when its instant is on/before
// `settings/lockDate` (plus the existing one-day grace). The default rule tests
// the client-supplied numeric `negativeTimestamp`, which nothing ties to the ISO
// `dateTime` reports display — so a direct DB writer can pass the lock with a
// recent negativeTimestamp while backdating `dateTime` into a frozen period. On
// projects that opt in (`lockOnDateTime`) the test moves onto `dateTime` itself,
// compared against a server-derived `settings/lockDateIso` threshold (see
// functions/deriveLockDateIso.js). Fixed-width ISO-UTC strings sort
// chronologically, so the comparison is exact. While the derived mirror is
// briefly absent (the derive is a fast trigger), the rule falls back to the
// numeric test — never weaker than today, and it can't block writes.
const LOCK_GRACE = "root.child('settings/lockDate').val() + 1000 * 60 * 60 * 24";

function numericOutsideLock(side) {
  return side + ".child('negativeTimestamp').val() * -1 > " + LOCK_GRACE;
}

function isoOutsideLock(side) {
  return "(root.child('settings/lockDateIso').exists() ? " +
    side + ".child('dateTime').val() > root.child('settings/lockDateIso').val() : " +
    numericOutsideLock(side) + ")";
}

function processMovementLock(config) {
  const outside = config.lockOnDateTime ? isoOutsideLock : numericOutsideLock;
  return [
    "!root.child('settings/lockDate').exists()",
    "(!data.exists() && newData.exists() && " + outside('newData') + ")",
    "(data.exists() && !newData.exists() && " + outside('data') + ")",
    "(data.exists() && newData.exists() && " + outside('data') + " && " + outside('newData') + ")",
  ].join(" || ");
}

// Read scoping for movements. On personal-access projects a list/query read is
// only allowed when bounded to the caller's own createdBy_orderKey prefix
// (their verified email), and a single-record read only for the record's
// owner (a verified email, see IS_VERIFIED_OWNER); admins read everything.
// Guest/kiosk (no email) read nothing. Shared-access projects keep the
// permissive rule.
//
// The owner comparison must first require a non-null `auth.token.email`:
// guest/kiosk tokens carry no email claim, and ownerless (guest-created)
// movements carry no `createdBy`, so without this guard both sides evaluate to
// null and `null === null` would let any guest/kiosk read every ownerless
// movement by key.
const readProcessors = {
  movementListRead: processMovementListRead,
  movementItemRead: processMovementItemRead,
  cardPaymentRead: processCardPaymentRead,
};

const writeProcessors = {
  cardPaymentWrite: processCardPaymentWrite,
};

// Card-payment access. On projects that opt in (`scopeCardPaymentsToOwner`) a
// card-payment record is readable and cancellable only by the authenticated
// user who created it (its `owner`) or an admin, and a new payment must be
// stamped with the creator's own uid. Projects that do not opt in keep the
// permissive auth-only rule so their existing client flow is byte-for-byte
// unchanged. The payment webhook (sibling Go project) writes via the Admin SDK
// and bypasses these rules either way.
const CARD_PAYMENT_UNSCOPED_WRITE =
  "auth !== null && newData.exists() && (" + IS_ADMIN +
  " || (!data.exists() && newData.child('status').val() === 'pending')" +
  " || (data.exists() && data.child('status').val() === 'pending' && newData.child('status').val() === 'cancelled'))";

function processCardPaymentRead(config) {
  if (!config.scopeCardPaymentsToOwner) {
    return "auth !== null";
  }
  return "auth !== null && (" + IS_ADMIN + " || data.child('owner').val() === auth.uid)";
}

function processCardPaymentWrite(config) {
  if (!config.scopeCardPaymentsToOwner) {
    return CARD_PAYMENT_UNSCOPED_WRITE;
  }
  return "auth !== null && newData.exists() && (" + IS_ADMIN +
    " || (!data.exists() && newData.child('status').val() === 'pending' && newData.child('owner').val() === auth.uid)" +
    " || (data.exists() && data.child('owner').val() === auth.uid && data.child('status').val() === 'pending' && newData.child('status').val() === 'cancelled'))";
}

// The key of the caller's e-mail in /settings/readAccess, as
// functions/settings/domain/emailKey.js builds it: lower-cased, with the
// characters keys cannot hold percent-encoded ('%' first). replace() in the
// rules replaces every occurrence of the text.
const EMAIL_KEY_OF_TOKEN = EMAIL_KEY_REPLACEMENTS.reduce(
  (key, [from, to]) => key + ".replace('" + from + "', '" + to + "')",
  "auth.token.email.toLowerCase()"
);

// A login whose address may count for the read access list: a verified one
// (a sign-in with an e-mail code proves it; an address set otherwise, e.g.
// on an account registered with a password through the public API key, may
// be anybody's), never the shared guest and kiosk sessions. Checked before
// the key is built, which needs the e-mail.
const IS_VERIFIED_PERSONAL_LOGIN = "auth.token.email_verified === true && auth.token.email !== null" +
  " && auth.uid !== 'guest' && auth.uid !== 'kiosk'";

// A login with read access: its verified address is on the list the admins
// keep under /settings/readAccess (written by the functions only).
const HAS_READ_ACCESS = "(" + IS_VERIFIED_PERSONAL_LOGIN +
  " && root.child('settings/readAccess/' + " + EMAIL_KEY_OF_TOKEN + ").val() === true)";

// Who may read every movement — must mirror the client's canSeeAllMovements
// (admin || readAccess) and the movement API
// (functions/movements/domain/readAccess.js).
const CAN_SEE_ALL_MOVEMENTS = IS_ADMIN + " || " + HAS_READ_ACCESS;

function processMovementListRead(config) {
  if (config.loginForm !== 'email') {
    return "auth !== null";
  }
  return "auth !== null && (" + CAN_SEE_ALL_MOVEMENTS + " || (" + IS_VERIFIED_OWNER + " && query.orderByChild === 'createdBy_orderKey' && query.startAt.beginsWith(auth.token.email + '_') && query.endAt.beginsWith(auth.token.email + '_')))";
}

function processMovementItemRead(config) {
  if (config.loginForm !== 'email') {
    return "auth !== null";
  }
  return "auth !== null && (" + CAN_SEE_ALL_MOVEMENTS + " || (" + IS_VERIFIED_OWNER + " && auth.token.email !== null && data.child('createdBy').val() === auth.token.email))";
}

function newValEquals(val) {
  return "newData.val() === '" + val + "'";
}

function processRunway(config) {
  return config.aerodrome.runways.map(runway => newValEquals(runway.name)).join(" || ");
}

function processDepartureRoute(config) {
  return processRoute(config.aerodrome.departureRoutes, config.aerodrome.ICAO);
}

function processArrivalRoute(config) {
  return processRoute(config.aerodrome.arrivalRoutes, config.aerodrome.ICAO);
}

function processRoute(routes, aerodrome) {
  const conditions = routes.map(route => newValEquals(route.name));
  conditions.push(newValEquals("circuits") + " && newData.parent().child('location').val().toUpperCase() === '" + aerodrome + "'");
  return conditions.join(" || ");
}

function processFlightType(config) {
  return config.enabledFlightTypes.map(type => newValEquals(type)).join(" || ");
}

function processAircraftCategory() {
  return aircraftCategoriesData.map(category => newValEquals(category.name)).join(" || ");
}

function processValidationString(rules, config, key, value) {
  const match = typeof value === 'string' && value.match(/\{([a-zA-Z]+)}/);
  if (match) {
    const processorName = match[1];
    const processor = processors[processorName];
    if (processor) {
      rules[key] = processor(config);
    }
  }
}

function process(rules, config) {
  Object.keys(rules).forEach(function(key) {
    const value = rules[key];

    if (key === '.validate') {
      processValidationString(rules, config, key, value);
    } else if (key === '.write' && typeof value === 'string' && (value.indexOf('{movementLock}') !== -1 || value.indexOf('{movementOwnership}') !== -1)) {
      let write = value;
      if (write.indexOf('{movementLock}') !== -1) {
        write = write.replace('{movementLock}', processMovementLock(config));
      }
      if (write.indexOf('{movementOwnership}') !== -1) {
        write = write.replace('{movementOwnership}', processMovementOwnership(config));
      }
      rules[key] = write;
    } else if (key === '.write' && typeof value === 'string' && /^\{([a-zA-Z]+)}$/.test(value)) {
      const token = value.slice(1, -1);
      if (writeProcessors[token]) {
        rules[key] = writeProcessors[token](config);
      }
    } else if (key === '.read' && typeof value === 'string' && /^\{([a-zA-Z]+)}$/.test(value)) {
      const token = value.slice(1, -1);
      if (readProcessors[token]) {
        rules[key] = readProcessors[token](config);
      }
    } else if (typeof value === 'object') {
      process(value, config);
    }
  });
}

// Movement detection (projects/<name>.json `movementDetectionEnabled`): the
// node is only added when the flag is on for the env being built, so every
// other project/env renders byte-identical rules. Detections are written by
// the Cloud Functions only (admin SDK); admins read a day.
// Only admins whose login has movementDetectionVisible (set by hand in the
// database console) read the operator check; the other admins don't see it.
const CAN_SEE_MOVEMENT_DETECTIONS = "root.child('logins/' + auth.uid + '/movementDetectionVisible').val() === true";

const MOVEMENT_DETECTION_RULES = {
  ".read": false,
  ".write": false,
  "days": {
    "$date": {
      ".read": "auth !== null && " + IS_ADMIN + " && " + CAN_SEE_MOVEMENT_DETECTIONS,
      "detections": { ".indexOn": ["source"] }
    }
  },
  "aircraftAddresses": { ".indexOn": ["at"] }
};

// This module declares a function named `process`, so Node's process object
// is reached through globalThis. Read at call time: `prodEnv` in gulpfile.js
// sets ENV only after this module is loaded.
const nodeEnv = () => globalThis.process.env;

function resolveEnv(opts) {
  return opts.env || (nodeEnv().ENV === 'production' ? 'production' : 'test');
}

// `conf` is the unmerged project config (projects.load), as the gulp build
// passes it; the flag is read from the env-merged config like webpack does.
function injectMovementDetectionRules(obj, conf, env, opts = {}) {
  const project = opts.project || nodeEnv().npm_config_project || 'lszt';
  const environments = conf && conf.environments;
  if (!environments || typeof environments !== 'object' || !environments[env]
    || typeof environments[env] !== 'object') {
    return obj;
  }
  const { mergeEnvironment } = require('./generateServerConfig');
  if (mergeEnvironment(project, conf, env).movementDetectionEnabled === true) {
    obj.rules.movementDetections = JSON.parse(JSON.stringify(MOVEMENT_DETECTION_RULES));
  }
  return obj;
}

const stream = through('processFirebaseRules', function(file, config, opts = {}) {
  const obj = JSON.parse(String(file.contents));
  process(obj, config);
  injectMovementDetectionRules(obj, config, resolveEnv(opts), opts);
  const result = JSON.stringify(obj);
  file.contents = new Buffer(result);
});

// Build the processed rules object for a given project config, reading the
// template from disk. Exposed so the rules can be unit-tested in-memory for any
// config without running the gulp build. `opts.env` ('test'|'production')
// defaults to the build's ENV, `opts.project` to npm_config_project.
function buildRules(config, opts = {}) {
  const path = require('path');
  const fs = require('fs');
  const template = fs.readFileSync(
    path.join(__dirname, '..', 'firebase-rules-template.json'),
    'utf8'
  );
  const obj = JSON.parse(template);
  process(obj, config);
  injectMovementDetectionRules(obj, config, resolveEnv(opts), opts);
  return obj;
}

module.exports = stream;
module.exports.process = process;
module.exports.buildRules = buildRules;
module.exports.injectMovementDetectionRules = injectMovementDetectionRules;
module.exports.MOVEMENT_DETECTION_RULES = MOVEMENT_DETECTION_RULES;
