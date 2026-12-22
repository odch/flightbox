'use strict';

// The flags the web app needs at sign-in (GET /users/me/session), from the
// login record /logins/<uid>, which is set by hand in the console, from
// the read-access list /settings/readAccess, and where the instance takes
// the pilot app's profile over, from the own profile /profiles/<uid>
// (domain/profile.js wantsCentralProfile).
//
// `admin` is the flag the app shows its admin UI by (/logins/<uid>/admin).
// The rights of the functions come from /admins/<uid> instead
// (appAuth.isAdmin). Both are
// kept as they are: the flag only decides what the app shows, every admin
// route checks /admins.

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Pure. Whether the project has personal logins (loginForm 'email'), the
 * only kind for which the read-access list counts. A missing config (the
 * functions without a generated one) has none: fail closed.
 */
function personalLoginsOf(config) {
  return isObject(config) && config.loginForm === 'email';
}

/**
 * Pure. Whether the actor (of appAuth) is one person: a verified address,
 * never the shared guest or kiosk session, whatever address its user
 * carries.
 */
function isVerifiedPerson(actor) {
  return actor.emailVerified === true
    && actor.isGuest !== true
    && actor.isKiosk !== true
    && typeof actor.email === 'string'
    && actor.email !== '';
}

/**
 * Pure. Whether the read-access list is to be checked for the actor: a
 * personal login with a verified address.
 */
function mayHaveReadAccess(actor, personalLogins) {
  return personalLogins === true && isVerifiedPerson(actor);
}

/**
 * Pure. The five session flags, always booleans, from the stored login
 * record (anything that is no object counts as none) and whether the
 * login's address is on the read-access list:
 *   admin, movementDetectionVisible  only when set to true;
 *   links, hintsDismissable          unless set to false;
 *   readAccess                       only when `listed` is true.
 */
function sessionFlagsOf(storedLogin, listed) {
  const login = isObject(storedLogin) ? storedLogin : {};
  return {
    admin: login.admin === true,
    readAccess: listed === true,
    links: login.links !== false,
    hintsDismissable: login.hintsDismissable !== false,
    movementDetectionVisible: login.movementDetectionVisible === true,
  };
}

module.exports = { personalLoginsOf, isVerifiedPerson, mayHaveReadAccess, sessionFlagsOf };
