'use strict';

// Test fixture (specs and test/rules only) of the migration to the e-mail
// keys of session mode (tasks/migrateToSessionKeys, FA7): a Firebase Auth
// export (`firebase auth:export users.json --format=json`) and the
// database of an instance in Firebase mode, with every class of entry the
// migration decides on. Plain data and Node's own modules only: the root
// jest run (no functions/node_modules) and the emulator scripts load it.
//
//   uid                        export                      data
//   uPilot...                  pilot@example.com, verified /profiles, /logins, card payment, passkey
//   uAdmin...                  Admin.Person@Example.COM,   /admins true, /logins, /profiles
//                              verified (normalized)
//   uMerge...                  merge@example.com, verified /admins true next to /admins/<key> false
//                                                          (a conflict: a true under the uid
//                                                          never overrides the key's false);
//                                                          /profiles equal to the one under
//                                                          its key (unchanged)
//   uConflict...               conflict@example.com,       /profiles differs from the one under
//                              verified                    its key (conflict); /admins true
//   uUnverified...             unverified, not verified    /profiles
//   uDisabled...               disabled@example.com,       /admins true, /profiles (blocked in
//                              verified, disabled          Firebase mode: never mapped)
//   uNoEmail...                no address                  /logins
//   uInvalid...                'not an address', verified  /profiles
//   uTwinA..., uTwinB...       twin@example.com (twice,    /profiles each (shared address)
//                              case differs), verified
//   uNoData...                 nodata@example.com          nothing
//   guest                      an address its sessions     /logins/guest, card payment owner
//                              set, not verified
//   kiosk                      no address                  /logins/kiosk, /admins/kiosk false
//   (static login) admin       not in the export           /admins/admin, /logins/admin
//   (gone) uGone...            not in the export           card payment owner
//   login:pilot-sub            central login caller        card payment owner
//   known@example%2Ecom        an e-mail key already       /profiles

const crypto = require('crypto');

const UIDS = Object.freeze({
  pilot: 'uPilot5x9QZk2mB7rT4wLc1HdE3a',
  admin: 'uAdmin8f2KpW6nYq3sVb0RtJx5Le',
  merge: 'uMerge1a7GhT4cXz9QwE2rUi6oPl',
  conflict: 'uConflict3Kd8Vm1Bn5Hq7Wt0Ys2',
  unverified: 'uUnverified6Rf2Tg9Yh4Uj7Ik1',
  disabled: 'uDisabled2Xc5Vb8Nm1Qw4Er7Ty0',
  noEmail: 'uNoEmail4Ws7Ed1Rf8Tg3Yh6Uj0Ik',
  invalid: 'uInvalid2Qa5Zx8Cv1Bn4Mm7Lk0Jh',
  twinA: 'uTwinA9Pl2Ok5Ij8Uh1Yg4Tf7Rd0Es',
  twinB: 'uTwinB3Wa6Qs9Ed2Rf5Tg8Yh1Uj4Ik',
  noData: 'uNoData7Mn0Bv3Cx6Za9Sd2Fg5Hj8K',
  gone: 'uGone5Lk8Jh1Gf4Ds7Aa0Qw3Er6Ty9',
});

const STATIC_LOGIN = 'admin';
const CENTRAL_LOGIN_UID = 'login:pilot-sub';

const ADDRESSES = Object.freeze({
  pilot: 'pilot@example.com',
  admin: 'admin.person@example.com',
  merge: 'merge@example.com',
  conflict: 'conflict@example.com',
  unverified: 'unverified@example.com',
  disabled: 'disabled@example.com',
  twin: 'twin@example.com',
  noData: 'nodata@example.com',
  guest: 'someone-at-the-counter@example.com',
  known: 'known@example.com',
});

// emailKey of each address (functions/settings/domain/emailKey.js),
// written out so the specs pin it
const KEYS = Object.freeze({
  pilot: 'pilot@example%2Ecom',
  admin: 'admin%2Eperson@example%2Ecom',
  merge: 'merge@example%2Ecom',
  conflict: 'conflict@example%2Ecom',
  disabled: 'disabled@example%2Ecom',
  twin: 'twin@example%2Ecom',
  known: 'known@example%2Ecom',
});

// A secret of the export the migration must never copy anywhere
const PASSWORD_HASH = 'cGFzc3dvcmQtaGFzaC1vZi10aGUtZXhwb3J0LW5ldmVyLWNvcGllZA==';

const exported = (localId, fields = {}) => ({
  localId,
  disabled: false,
  createdAt: '1700000000000',
  lastSignedInAt: '1700000100000',
  providerUserInfo: [],
  ...fields,
});

const USERS_EXPORT = Object.freeze({
  users: [
    exported(UIDS.pilot, { email: ADDRESSES.pilot, emailVerified: true }),
    exported(UIDS.admin, { email: 'Admin.Person@Example.COM', emailVerified: true }),
    exported(UIDS.merge, { email: ADDRESSES.merge, emailVerified: true }),
    exported(UIDS.conflict, { email: ADDRESSES.conflict, emailVerified: true }),
    exported(UIDS.unverified, {
      email: ADDRESSES.unverified, emailVerified: false, passwordHash: PASSWORD_HASH, salt: 'c2FsdA==',
    }),
    exported(UIDS.disabled, { email: ADDRESSES.disabled, emailVerified: true, disabled: true }),
    exported(UIDS.noEmail),
    exported(UIDS.invalid, { email: 'not an address', emailVerified: true }),
    exported(UIDS.twinA, { email: ADDRESSES.twin, emailVerified: true }),
    exported(UIDS.twinB, { email: 'TWIN@example.com', emailVerified: true }),
    exported(UIDS.noData, { email: ADDRESSES.noData, emailVerified: true }),
    exported('guest', { email: ADDRESSES.guest, emailVerified: false }),
    exported('kiosk'),
  ],
});

const hash = text => crypto.createHash('sha256').update(text).digest('hex');

const PILOT_PROFILE = Object.freeze({
  firstname: 'Pia', lastname: 'Pilot', phone: '+41790000001', aircrafts: { 'HB-KOF': true },
});
const ADMIN_PROFILE = Object.freeze({ firstname: 'Ada', lastname: 'Admin', phone: '+41790000002' });
const MERGE_PROFILE = Object.freeze({ firstname: 'Max', lastname: 'Merge' });

/** The database of the instance before the migration (fresh copy). */
function databaseBefore() {
  return JSON.parse(JSON.stringify({
    admins: {
      [UIDS.admin]: true,
      [UIDS.merge]: true,
      [KEYS.merge]: false,
      [UIDS.conflict]: true,
      [STATIC_LOGIN]: true,
      kiosk: false,
      [UIDS.disabled]: true,
    },
    logins: {
      [UIDS.pilot]: { hintsDismissable: true },
      [UIDS.admin]: { admin: true, links: true, movementDetectionVisible: true },
      [UIDS.noEmail]: { links: true },
      [STATIC_LOGIN]: { admin: true },
      guest: { links: false },
      kiosk: { links: true },
    },
    profiles: {
      [UIDS.pilot]: PILOT_PROFILE,
      [UIDS.admin]: ADMIN_PROFILE,
      [UIDS.merge]: MERGE_PROFILE,
      [KEYS.merge]: MERGE_PROFILE,
      [UIDS.conflict]: { firstname: 'Old', lastname: 'Conflict' },
      [KEYS.conflict]: { firstname: 'New', lastname: 'Conflict' },
      [UIDS.unverified]: { firstname: 'Ulla' },
      [UIDS.invalid]: { firstname: 'Ines' },
      [UIDS.twinA]: { firstname: 'Tom' },
      [UIDS.twinB]: { firstname: 'Tim' },
      [KEYS.known]: { firstname: 'Kurt' },
      [UIDS.disabled]: { firstname: 'Dora' },
    },
    'card-payments': {
      '-PayPilot0000000001': {
        owner: UIDS.pilot, status: 'success', method: 'checkout', amount: 2000, arrivalReference: '-ArrPilot00000000001',
      },
      '-PayKiosk0000000002': {
        owner: 'kiosk', status: 'success', method: 'card', amount: 1600, arrivalReference: '-ArrKiosk00000000002',
      },
      '-PayGuest0000000003': {
        owner: 'guest', status: 'cancelled', method: 'checkout', amount: 1600, arrivalReference: '-ArrGuest00000000003',
      },
      '-PayLogin0000000004': {
        owner: CENTRAL_LOGIN_UID, status: 'success', method: 'checkout', amount: 2000,
        arrivalReference: '-ArrLogin00000000004',
      },
      '-PayGone00000000005': {
        owner: UIDS.gone, status: 'failure', method: 'checkout', amount: 2000, arrivalReference: '-ArrGone000000000005',
      },
      '-PayAdmin0000000006': {
        owner: UIDS.admin, status: 'pending', method: 'checkout', amount: 5000, arrivalReference: '-ArrAdmin00000000006',
      },
    },
    webauthnCredentials: {
      [UIDS.pilot]: { credPilot1: { publicKey: 'cHVibGlj', counter: 3, transports: ['internal'] } },
    },
    webauthnCredentialOwners: { credPilot1: { uid: UIDS.pilot } },
    webauthnChallenges: {
      challengeKey1: { type: 'registration', challenge: 'Y2g', expiry: 1700000000000, uid: UIDS.pilot, attempts: 0 },
    },
    signInCodes: { '-Code0000000000001': { email: ADDRESSES.pilot, codeHash: hash('123456'), expiry: 1700000000000 } },
    signInRateLimits: { [hash(ADDRESSES.pilot)]: { windowStart: 1700000000000, count: 1 } },
    staticAuthRateLimits: { [hash('203.0.113.7')]: { windowStart: 1700000000000, count: 2 } },
    // Kept as they are
    pprRateLimits: { [UIDS.pilot]: { windowStart: 1700000000000, count: 1 } },
    movementCounterpartRateLimits: { [hash(UIDS.pilot)]: { windowStart: 1700000000000, count: 1 } },
    centralSignInTokens: { 'jti-0001': { expiry: 1700000000000 } },
    departures: {
      '-Dep0000000000000001': {
        immatriculation: 'HBKOF', createdBy: ADDRESSES.pilot, createdBy_orderKey: `${ADDRESSES.pilot}_-1700000000000`,
      },
    },
    status: { '-Status000000000001': { status: 'open', by: UIDS.admin, uid: UIDS.admin, email: ADDRESSES.admin } },
    settings: {
      guestAccessToken: 'fixture-guest-token',
      kioskAccessToken: 'fixture-kiosk-token',
      readAccess: { [KEYS.pilot]: true },
    },
  }));
}

// The instance sessions of session mode (functions/sessions) under their
// keys: the database holds such records once the switch is live (only the
// functions of session mode write them). A personal one is a central
// sign-in, as the verification after the switch makes.
const SESSION_KEYS = Object.freeze({ personal: hash('fixture personal session'), kiosk: hash('fixture kiosk session') });
const SESSION_TIMES = Object.freeze({ createdAt: 1700000000000, lastUsedAt: 1700000000000, expiresAt: 1700604800000 });
const personalSessions = () => ({
  [SESSION_KEYS.personal]: { kind: 'personal', email: ADDRESSES.pilot, sub: 'pilot-sub', ...SESSION_TIMES },
});
const kioskSessions = () => ({ [SESSION_KEYS.kiosk]: { kind: 'kiosk', grant: hash('grant'), ...SESSION_TIMES } });

module.exports = {
  SESSION_KEYS,
  personalSessions,
  kioskSessions,
  UIDS,
  STATIC_LOGIN,
  CENTRAL_LOGIN_UID,
  ADDRESSES,
  KEYS,
  PASSWORD_HASH,
  USERS_EXPORT,
  PILOT_PROFILE,
  ADMIN_PROFILE,
  MERGE_PROFILE,
  databaseBefore,
};
